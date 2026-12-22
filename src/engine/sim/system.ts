/**
 * SimulationSystem: owns every stateful simulation of the scene (creatures, flocks, GPU
 * particles), steps them on the fixed clock, and exposes their GPU outputs to the renderer:
 *   - capsule textures (creatures) → SDF solids or surface/skeleton points
 *   - position/velocity textures (flocks, particles) → points / glyphs / streaks
 * Simulations live in world space; the object's transform is their home/spawn frame.
 */
import { DEG, mat4UniformScale, type Vec3 } from '../core/math';
import type { Gpu, Texture } from '../gpu/context';
import { P } from '../scene/params';
import type { SceneDocument, SceneObject } from '../scene/document';
import type { ObjectRuntime } from '../scene/runtime';
import { CapsuleBuffer, ForceField, SILENCE, type AudioLevels, type PointerInfo, type SimStepContext } from './types';
import { CpuWorld } from './world';
import { createCreature, creatureSeed, type CreatureHome, type CreatureSim } from './creatures';
import { Flock } from './flock';
import { GpuParticles } from './particles-gpu';
import { GpuAutomaton } from './automaton';
import { GpuNBody } from './nbody';
import { mat4RigidInverse } from '../core/math';
import type { CapsuleSetGpu } from '../render/sdf-uniforms';

export const SIM_TYPES = new Set(['creature', 'flock', 'particles', 'automaton', 'nbody']);
const MAX_SEGMENTS = 512;
const FLOCK_TEX_W = 256;

interface CreatureEntry {
  kind: 'creature';
  key: string;
  sim: CreatureSim;
  buf: CapsuleBuffer;
  data: Float32Array;
  cur: Texture;
  prev: Texture;
  dirty: boolean;
  moved: boolean;
  bound: [number, number, number, number];
}
interface FlockEntry {
  kind: 'flock';
  key: string;
  sim: Flock;
  pos: Texture;
  vel: Texture;
  posData: Float32Array;
  velData: Float32Array;
  count: number;
  dirty: boolean;
}
interface ParticleEntry {
  kind: 'particles';
  key: string;
  sim: GpuParticles;
}
interface AutomatonEntry {
  kind: 'automaton';
  key: string;
  sim: GpuAutomaton;
}
interface NBodyEntry {
  kind: 'nbody';
  key: string;
  sim: GpuNBody;
}
type Entry = CreatureEntry | FlockEntry | ParticleEntry | AutomatonEntry | NBodyEntry;

export interface PointSource {
  source: 1 | 2 | 3;
  // source 3 (grid)
  grid?: WebGLTexture;
  gridRes?: number;
  hex?: boolean;
  count: number;
  // source 1
  pos?: WebGLTexture;
  vel?: WebGLTexture;
  width?: number;
  // source 2
  cap?: WebGLTexture;
  capPrev?: WebGLTexture;
  segments?: number;
}

export class SimulationSystem {
  readonly world = new CpuWorld();
  readonly forces = new ForceField();
  private readonly entries = new Map<string, Entry>();
  private ctx: SimStepContext | null = null;
  private doc: SceneDocument | null = null;
  private seedV: Vec3 = [0, 0, 0];
  readonly floatOk: boolean;
  /** CPU time of the last frame's simulation steps (ms). */
  cpuMs = 0;
  private stepAccum = 0;

  constructor(
    private readonly gpu: Gpu,
    private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void,
  ) {
    this.floatOk = gpu.caps.floatRenderTarget;
  }

  private home(o: ObjectRuntime): CreatureHome {
    const m = o.world;
    return { position: [m[12], m[13], m[14]], yaw: P.vec3(o.obj.params, 'rotation')[1] * DEG, scale: mat4UniformScale(m) || 1 };
  }

  private structuralKey(obj: SceneObject, seed: number): string {
    const p = obj.params;
    if (obj.type === 'creature') {
      const keys = ['species', 'c.tentacles', 'c.tentacleSegments', 'c.oralArms', 'c.segments', 'c.limbs', 'c.branching', 'c.limbSegments', 'c.variant', 'c.limbLength',
        'c.trees', 'c.iterations', 'c.branchAngle', 'c.height', 'c.layers', 'c.width', 'c.density', 'c.angle1', 'c.angle2'];
      return `${seed}|${keys.map((k) => String(p[k])).join('|')}`;
    }
    if (obj.type === 'flock') return `${seed}|${p.count}|${p.species}`;
    if (obj.type === 'automaton') return `${seed}|${p.rule}|${p.resolution}|${p.agents}|${p.density}|${p.beta}`;
    if (obj.type === 'nbody') return `${seed}|${p.setup}|${p.count}|${p.radius}|${p.mass}|${p.velocityScale}`;
    return `${p.count}`;
  }

  /** Create/destroy simulations to match the document and build the step context. */
  prepare(
    doc: SceneDocument,
    runtime: ObjectRuntime[],
    pointer: PointerInfo,
    keys: ReadonlySet<string>,
    audio: AudioLevels,
    seedV: Vec3,
  ): void {
    this.doc = doc;
    this.seedV = seedV;
    this.world.rebuild(runtime);
    this.forces.fromParams(doc.forces, seedV);
    const live = new Set<string>();
    for (const o of runtime) {
      if (!SIM_TYPES.has(o.obj.type)) continue;
      live.add(o.obj.id);
      const key = this.structuralKey(o.obj, doc.seed);
      const e = this.entries.get(o.obj.id);
      if (e && e.key === key) continue;
      if (e) this.release(e);
      const created = this.create(o, key, doc.seed);
      if (created) this.entries.set(o.obj.id, created);
      else this.entries.delete(o.obj.id);
    }
    for (const [id, e] of this.entries) {
      if (!live.has(id)) {
        this.release(e);
        this.entries.delete(id);
      }
    }
    this.ctx = { dt: 0, t: 0, step: 0, world: this.world, forces: this.forces, pointer, keys, audio, runtime, seed: doc.seed };
  }

  private create(o: ObjectRuntime, key: string, seed: number): Entry | null {
    const g = this.gpu;
    const p = o.obj.params;
    if (o.obj.type === 'creature') {
      const home = this.home(o);
      const sim = createCreature(P.str(p, 'species', 'jellyfish'), p, home, creatureSeed(o.obj.id, seed, P.num(p, 'c.variant')), this.world);
      const buf = new CapsuleBuffer(MAX_SEGMENTS, 96);
      const data = new Float32Array(buf.texWidth * 2 * 4);
      sim.emit(buf, p, home, 0);
      buf.pack(data);
      const cur = g.createTexture({ width: buf.texWidth, height: 2, format: 'rgba32f', data });
      const prev = g.createTexture({ width: buf.texWidth, height: 2, format: 'rgba32f', data });
      return { kind: 'creature', key, sim, buf, data, cur, prev, dirty: false, moved: false, bound: buf.bound() };
    }
    if (o.obj.type === 'flock') {
      const sim = new Flock(p, this.home(o).position, creatureSeed(o.obj.id, seed, 0));
      const n = sim.n + 1;
      const h = Math.ceil(n / FLOCK_TEX_W);
      const posData = new Float32Array(FLOCK_TEX_W * h * 4);
      const velData = new Float32Array(FLOCK_TEX_W * h * 4);
      const count = sim.pack(posData, velData, P.bool(p, 'predator'));
      return {
        kind: 'flock',
        key,
        sim,
        posData,
        velData,
        count,
        dirty: false,
        pos: g.createTexture({ width: FLOCK_TEX_W, height: h, format: 'rgba32f', data: posData }),
        vel: g.createTexture({ width: FLOCK_TEX_W, height: h, format: 'rgba32f', data: velData }),
      };
    }
    if (!this.floatOk) {
      this.log('warn', `"${o.obj.name}" disabled: GPU lacks float render targets (EXT_color_buffer_float).`);
      return null;
    }
    if (o.obj.type === 'automaton') {
      const rule = P.str(p, 'rule', 'life');
      const res = Math.round(P.num(p, 'resolution', 192));
      this.log('info', `Grid simulation "${o.obj.name}": ${rule}, ${res}×${res} RGBA32F ping-pong`);
      return { kind: 'automaton', key, sim: new GpuAutomaton(g, rule, res, Math.round(P.num(p, 'agents', 65536)), creatureSeed(o.obj.id, seed, 0) % 100000) };
    }
    if (o.obj.type === 'nbody') {
      const n = Math.round(P.num(p, 'count', 2048));
      this.log('info', `N-body "${o.obj.name}": ${n} bodies, direct summation (${(n * n / 1e6).toFixed(1)}M interactions / step)`);
      return { kind: 'nbody', key, sim: new GpuNBody(g, n, creatureSeed(o.obj.id, seed, 0) % 100000) };
    }
    const count = Math.round(P.num(p, 'count', 65536));
    const sim = new GpuParticles(g, count);
    this.log('info', `GPU particles "${o.obj.name}": ${count.toLocaleString('en-US')} particles, state ${sim.width}×${sim.height} RGBA32F ×2`);
    return { kind: 'particles', key, sim };
  }

  private release(e: Entry): void {
    if (e.kind === 'creature') {
      this.gpu.releaseTexture(e.cur);
      this.gpu.releaseTexture(e.prev);
    } else if (e.kind === 'flock') {
      this.gpu.releaseTexture(e.pos);
      this.gpu.releaseTexture(e.vel);
    } else e.sim.dispose();
  }

  /** One fixed simulation step for every simulation. */
  step(dt: number, t: number, stepIndex: number): void {
    const ctx = this.ctx;
    const doc = this.doc;
    if (!ctx || !doc) return;
    const t0 = performance.now();
    ctx.dt = dt;
    ctx.t = t;
    ctx.step = stepIndex;
    const sdfObjs = ctx.runtime.filter((o) => o.visible && o.obj.type === 'sdf').slice(0, 16);
    const caps = this.capsuleSets(ctx.runtime);
    for (const o of ctx.runtime) {
      const e = this.entries.get(o.obj.id);
      if (!e || !o.visible) continue;
      const p = o.obj.params;
      if (e.kind === 'creature') {
        e.sim.step(ctx, p, this.home(o));
        e.dirty = true;
      } else if (e.kind === 'flock') {
        // Boids integrate at 60 Hz (every other fixed step, doubled dt): still deterministic.
        if (stepIndex % 2 === 0) {
          ctx.dt = dt * 2;
          e.sim.step(ctx, p, this.home(o).position);
          ctx.dt = dt;
          e.dirty = true;
        }
      } else if (e.kind === 'automaton') {
        e.sim.step(dt, p, this.brush(o, ctx.pointer));
      } else if (e.kind === 'nbody') {
        e.sim.step(dt, p, this.home(o).position);
      } else {
        e.sim.step({ dt, t, step: stepIndex, params: p, emitter: o.world, forces: this.forces, pointer: ctx.pointer, audio: ctx.audio, seedV: this.seedV, sdfObjects: sdfObjs, caps });
      }
    }
    // A click affects only the first step of the frame.
    ctx.pointer.clicked = false;
    this.stepAccum += performance.now() - t0;
  }

  /** Pointer → grid brush (u, v, radius, active) through the inverse object transform. */
  private brush(o: ObjectRuntime, pointer: PointerInfo): [number, number, number, number] {
    const p = o.obj.params;
    if (!P.bool(p, 'brush') || !pointer.active || !(pointer.down || pointer.clicked)) return [0, 0, 0, 0];
    const inv = mat4RigidInverse(o.world);
    const s = mat4UniformScale(o.world) || 1;
    // Intersect the pointer ray with the object's local y = 0 plane.
    const lo = [0, 1, 2].map((r) => (inv[r] * pointer.origin[0] + inv[4 + r] * pointer.origin[1] + inv[8 + r] * pointer.origin[2] + inv[12 + r]) / s);
    const ld = [0, 1, 2].map((r) => inv[r] * pointer.dir[0] + inv[4 + r] * pointer.dir[1] + inv[8 + r] * pointer.dir[2]);
    if (Math.abs(ld[1]) < 1e-6) return [0, 0, 0, 0];
    const t = -lo[1] / ld[1];
    if (t < 0) return [0, 0, 0, 0];
    const size = P.num(p, 'planeSize', 8);
    const u = (lo[0] + ld[0] * t) / size + 0.5, v = (lo[2] + ld[2] * t) / size + 0.5;
    return [((u % 1) + 1) % 1, ((v % 1) + 1) % 1, P.num(p, 'brushRadius', 0.04), u >= 0 && u <= 1 && v >= 0 && v <= 1 ? 1 : 0];
  }

  /** Upload CPU simulation results (once per rendered frame). */
  upload(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = performance.now();
    for (const o of ctx.runtime) {
      const e = this.entries.get(o.obj.id);
      if (!e) continue;
      if (e.kind === 'creature') {
        if (!e.dirty) {
          e.moved = false;
          continue;
        }
        const home = { ...this.home(o), pointerFocus: ctx.pointer.focus };
        e.buf.clear();
        e.sim.emit(e.buf, o.obj.params, home, ctx.t);
        e.buf.pack(e.data);
        [e.cur, e.prev] = [e.prev, e.cur];
        this.gpu.uploadTexture(e.cur, e.data);
        e.bound = e.buf.bound();
        e.dirty = false;
        e.moved = true;
      } else if (e.kind === 'flock' && e.dirty) {
        e.count = e.sim.pack(e.posData, e.velData, P.bool(o.obj.params, 'predator'));
        this.gpu.uploadTexture(e.pos, e.posData);
        this.gpu.uploadTexture(e.vel, e.velData);
        e.dirty = false;
      }
    }
    this.cpuMs = this.stepAccum + (performance.now() - t0);
    this.stepAccum = 0;
  }

  /** Creatures rendered as SDF solids, in runtime order. */
  capsuleSets(runtime: ObjectRuntime[]): CapsuleSetGpu[] {
    const out: CapsuleSetGpu[] = [];
    for (const o of runtime) {
      if (!o.visible || o.obj.type !== 'creature' || P.str(o.obj.params, 'render') !== 'solid') continue;
      const e = this.entries.get(o.obj.id);
      if (e?.kind !== 'creature') continue;
      out.push({ id: o.obj.id, tex: e.cur, groups: e.buf.groupCount, bound: e.bound, params: o.obj.params });
      if (out.length >= 4) break;
    }
    return out;
  }

  pointSource(o: ObjectRuntime): PointSource | null {
    const e = this.entries.get(o.obj.id);
    if (!e) return null;
    if (e.kind === 'creature') {
      return { source: 2, count: Math.round(P.num(o.obj.params, 'pointCount', 20000)), cap: e.cur.handle, capPrev: e.moved ? e.prev.handle : e.cur.handle, segments: e.buf.count };
    }
    if (e.kind === 'flock') return { source: 1, count: e.count, pos: e.pos.handle, vel: e.vel.handle, width: FLOCK_TEX_W };
    if (e.kind === 'automaton') return { source: 3, count: e.sim.res * e.sim.res, grid: e.sim.state, gridRes: e.sim.res, hex: e.sim.hex };
    if (e.kind === 'nbody') return { source: 1, count: e.sim.count, pos: e.sim.posTex, vel: e.sim.velTex, width: e.sim.width };
    return { source: 1, count: e.sim.count, pos: e.sim.posTex, vel: e.sim.velTex, width: e.sim.width };
  }

  /** Total simulated agents/particles (stats). */
  get population(): { creatures: number; agents: number; particles: number } {
    let creatures = 0, agents = 0, particles = 0;
    for (const e of this.entries.values()) {
      if (e.kind === 'creature') creatures++;
      else if (e.kind === 'flock') agents += e.sim.n;
      else if (e.kind === 'automaton') agents += e.sim.res * e.sim.res;
      else particles += e.sim.count;
    }
    return { creatures, agents, particles };
  }

  /** Drop all simulation state (used by seek → deterministic replay). */
  reset(): void {
    for (const e of this.entries.values()) this.release(e);
    this.entries.clear();
  }

  /** Direct access for tests and the inspector. */
  entry(id: string): Entry | undefined {
    return this.entries.get(id);
  }

  dispose(): void {
    this.reset();
    this.ctx = null;
  }
}

export { SILENCE };
