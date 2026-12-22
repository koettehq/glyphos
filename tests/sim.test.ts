import { describe, expect, it } from 'vitest';
import { snoise3, curlNoise } from '../src/engine/sim/noise';
import { VerletChain, fabrik, twoBoneIK, SpatialHash, vdist } from '../src/engine/sim/physics';
import { CapsuleBuffer, ForceField, SILENCE, type SimStepContext, type PointerInfo } from '../src/engine/sim/types';
import { CpuWorld, hillsHeight } from '../src/engine/sim/world';
import { createCreature, Spider, Snake, type CreatureHome } from '../src/engine/sim/creatures';
import { Flock } from '../src/engine/sim/flock';
import { SimulationClock } from '../src/engine/core/clock';
import { createObject, emptyDocument, validateDocument } from '../src/engine/scene/document';
import { evaluateScene } from '../src/engine/scene/runtime';
import { PRESETS } from '../src/engine/presets';
import type { Vec3 } from '../src/engine/core/math';

const pointer = (): PointerInfo => ({ active: false, origin: [0, 5, 10], dir: [0, 0, -1], focus: [0, 0, 0], ground: null, down: false, clicked: false });

function makeCtx(worldObjects: ReturnType<typeof createObject>[] = [], currents = 0): SimStepContext {
  const doc = { ...emptyDocument(), objects: worldObjects };
  const runtime = evaluateScene(doc, 0);
  const world = new CpuWorld();
  world.rebuild(runtime);
  const forces = new ForceField();
  forces.fromParams({ ...doc.forces, currentStrength: currents }, [1, 2, 3]);
  return { dt: 0, t: 0, step: 0, world, forces, pointer: pointer(), keys: new Set(), audio: SILENCE, runtime, seed: 1 };
}

describe('noise (CPU port)', () => {
  it('analytic gradient matches finite differences', () => {
    const g: Vec3 = [0, 0, 0];
    for (const [x, y, z] of [[0.3, 1.7, -2.2], [10.1, -3.3, 0.5], [-7.7, 4.4, 9.9]]) {
      snoise3(x, y, z, g);
      const e = 1e-5;
      const fd = [
        (snoise3(x + e, y, z) - snoise3(x - e, y, z)) / (2 * e),
        (snoise3(x, y + e, z) - snoise3(x, y - e, z)) / (2 * e),
        (snoise3(x, y, z + e) - snoise3(x, y, z - e)) / (2 * e),
      ];
      fd.forEach((v, i) => expect(g[i]).toBeCloseTo(v, 3));
    }
  });
  it('stays in [-1, 1]', () => {
    let mx = 0;
    for (let i = 0; i < 5000; i++) mx = Math.max(mx, Math.abs(snoise3(i * 0.37, i * 0.11 - 5, i * 0.23 + 3)));
    expect(mx).toBeLessThanOrEqual(1.05); // simplex can overshoot 1 very slightly
    expect(mx).toBeGreaterThan(0.5);
  });
  it('curl noise is divergence-free', () => {
    const o: Vec3 = [0, 0, 0];
    const e = 1e-4;
    for (const [x, y, z] of [[0.2, 0.4, 0.9], [3.1, -1.2, 2.2], [-4.4, 2.8, -0.6]]) {
      const dx = (curlNoise(x + e, y, z, o)[0] - curlNoise(x - e, y, z, o)[0]) / (2 * e);
      const dy = (curlNoise(x, y + e, z, o)[1] - curlNoise(x, y - e, z, o)[1]) / (2 * e);
      const dz = (curlNoise(x, y, z + e, o)[2] - curlNoise(x, y, z - e, o)[2]) / (2 * e);
      expect(Math.abs(dx + dy + dz)).toBeLessThan(1e-3);
    }
  });
});

describe('physics primitives', () => {
  it('FABRIK reaches a reachable target and preserves bone lengths', () => {
    const joints: Vec3[] = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]];
    const lengths = [1, 1, 1];
    const err = fabrik(joints, lengths, [1.2, 1.5, 0.5], 30);
    expect(err).toBeLessThan(1e-2);
    for (let i = 0; i < 3; i++) expect(vdist(joints[i], joints[i + 1])).toBeCloseTo(1, 5);
    expect(joints[0]).toEqual([0, 0, 0]);
  });
  it('FABRIK stretches towards unreachable targets', () => {
    const joints: Vec3[] = [[0, 0, 0], [1, 0, 0], [2, 0, 0]];
    fabrik(joints, [1, 1], [0, 10, 0]);
    expect(joints[2][1]).toBeCloseTo(2, 5);
  });
  it('two-bone IK keeps lengths and bends towards the pole', () => {
    const root: Vec3 = [0, 0, 0], target: Vec3 = [1.2, 0, 0];
    const mid = twoBoneIK(root, target, 1, 1, [0, 1, 0]);
    expect(vdist(root, mid)).toBeCloseTo(1, 5);
    expect(vdist(mid, target)).toBeCloseTo(1, 5);
    expect(mid[1]).toBeGreaterThan(0);
  });
  it('Verlet distance constraints converge to the rest length', () => {
    const ch = new VerletChain(10, 0.2);
    ch.layout([0, 0, 0], [1, 0, 0]);
    for (let i = 0; i < ch.pos.length; i++) ch.pos[i] += Math.sin(i * 12.9898) * 0.05;
    ch.pin(0, [0, 0, 0]);
    ch.solve(60);
    for (let i = 0; i < 9; i++) expect(vdist(ch.get(i), ch.get(i + 1))).toBeCloseTo(0.2, 3);
  });
  it('spatial hash gather finds every true neighbour (vs brute force)', () => {
    const n = 800;
    const pos = Float64Array.from({ length: n * 3 }, (_, i) => Math.sin(i * 7.31) * 5);
    const h = new SpatialHash(n, 1024);
    h.build(pos, n, 0.7);
    const out = new Int32Array(n);
    for (let i = 0; i < n; i += 37) {
      const cnt = h.gather(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], out);
      const found = new Set(Array.from(out.subarray(0, cnt)));
      expect(found.size).toBe(cnt); // no duplicates
      for (let j = 0; j < n; j++) {
        const d = Math.hypot(pos[j * 3] - pos[i * 3], pos[j * 3 + 1] - pos[i * 3 + 1], pos[j * 3 + 2] - pos[i * 3 + 2]);
        if (d <= 0.7) expect(found.has(j)).toBe(true);
      }
    }
  });
  it('capsule groups bound their segments', () => {
    const b = new CapsuleBuffer(16, 4);
    b.beginGroup();
    b.push([0, 0, 0], 0.1, [1, 0, 0], 0.2, 0);
    b.push([1, 0, 0], 0.2, [1, 2, 0], 0.05, 1);
    b.endGroup();
    const [cx, cy, cz, r] = [b.groups[0], b.groups[1], b.groups[2], b.groups[3]];
    for (const p of [[0, 0, 0, 0.1], [1, 0, 0, 0.2], [1, 2, 0, 0.05]]) expect(Math.hypot(p[0] - cx, p[1] - cy, p[2] - cz) + p[3]).toBeLessThanOrEqual(r + 1e-6);
  });
});

describe('CPU world', () => {
  it('ground height follows the analytic hills', () => {
    const hills = createObject('sdf', 'g', { shape: 'hills', 's.amp': 0.5, 's.freq': 0.7 });
    const ctx = makeCtx([hills]);
    for (const [x, z] of [[0.3, 0.2], [2.1, -1.7], [-3.3, 4.4]]) expect(ctx.world.groundHeight(x, z)).toBeCloseTo(hillsHeight(x, z, 0.5, 0.7), 2);
  });
});

/** Run a simulation for `seconds` while the display runs at `hz`; returns a state snapshot. */
function runAt(hz: number, seconds: number, make: (ctx: SimStepContext) => { step: (c: SimStepContext) => void; snapshot: () => number[] }, ctxFactory = () => makeCtx()): number[] {
  const ctx = ctxFactory();
  const sim = make(ctx);
  const clock = new SimulationClock();
  clock.onStep((dt, t) => {
    ctx.dt = dt;
    ctx.t = t;
    ctx.step = clock.stepCount;
    sim.step(ctx);
  });
  for (let i = 0; i < Math.round(seconds * hz); i++) clock.advance(1 / hz);
  return sim.snapshot();
}

describe('simulations are frame-rate independent (fixed step)', () => {
  const home: CreatureHome = { position: [0, 0, 0], yaw: 0, scale: 1 };
  for (const species of ['jellyfish', 'spider', 'snake', 'alien'] as const) {
    it(`${species}: same state after 2 s at 30 Hz and 144 Hz`, () => {
      const params = createObject('creature', 'c', { species }).params;
      const make = (ctx: SimStepContext) => {
        const c = createCreature(species, params, home, 1234, ctx.world);
        return {
          step: (cx: SimStepContext) => c.step(cx, params, home),
          snapshot: () => {
            const b = new CapsuleBuffer(512, 96);
            c.emit(b, params, home, 2);
            return Array.from(b.seg.subarray(0, b.count * 12));
          },
        };
      };
      const ground = () => makeCtx([createObject('sdf', 'g', { shape: 'hills' })], 0.5);
      const a = runAt(30, 2, make, ground);
      const b = runAt(144, 2, make, ground);
      expect(a.length).toBeGreaterThan(0);
      expect(a).toEqual(b);
      expect(a.every(Number.isFinite)).toBe(true);
    });
  }
  it('flock: same state after 2 s at 30 Hz and 144 Hz', () => {
    const params = createObject('flock', 'f', { count: 200, predator: true }).params;
    const make = () => {
      const f = new Flock(params, [0, 0, 0], 99);
      return { step: (c: SimStepContext) => f.step(c, params, [0, 0, 0]), snapshot: () => Array.from(f.pos) };
    };
    expect(runAt(30, 2, make)).toEqual(runAt(144, 2, make));
  });
});

describe('creature behaviour', () => {
  const home: CreatureHome = { position: [0, 0, 0], yaw: 0, scale: 1 };
  it('spider: planted feet stay put and the two tetrapod groups never step together', () => {
    const ctx = makeCtx([createObject('sdf', 'g', { shape: 'hills' })]);
    const params = createObject('creature', 's', { species: 'spider' }).params;
    const sp = createCreature('spider', params, home, 7, ctx.world) as Spider;
    const A = [0, 2, 5, 7], B = [1, 3, 4, 6];
    let steps = 0;
    for (let i = 0; i < 600; i++) {
      ctx.dt = 1 / 120;
      ctx.t = i / 120;
      const before = sp.feet;
      const stepping = sp.steppingMask;
      sp.step(ctx, params, home);
      const after = sp.feet;
      const nowStepping = sp.steppingMask;
      for (let k = 0; k < 8; k++) if (!stepping[k] && !nowStepping[k]) expect(vdist(before[k], after[k])).toBeLessThan(1e-9);
      const a = A.some((k) => nowStepping[k]), b = B.some((k) => nowStepping[k]);
      expect(a && b).toBe(false);
      if (nowStepping.some(Boolean)) steps++;
    }
    expect(steps).toBeGreaterThan(0); // it actually walked
  });
  it('snake: body segments keep their spacing', () => {
    const ctx = makeCtx();
    const params = createObject('creature', 's', { species: 'snake', 'c.segments': 30, 'c.length': 6 }).params;
    const sn = createCreature('snake', params, home, 3, ctx.world) as Snake;
    for (let i = 0; i < 400; i++) {
      ctx.dt = 1 / 120;
      ctx.t = i / 120;
      sn.step(ctx, params, home);
    }
    const p = sn.spine;
    for (let i = 0; i < 29; i++) {
      const d = Math.hypot(p[i * 3 + 3] - p[i * 3], p[i * 3 + 4] - p[i * 3 + 1], p[i * 3 + 5] - p[i * 3 + 2]);
      expect(d).toBeGreaterThan(6 / 29 * 0.8);
      expect(d).toBeLessThan(6 / 29 * 1.2);
    }
  });
  it('flock: speeds stay within [0.5·max, max]', () => {
    const ctx = makeCtx();
    const params = createObject('flock', 'f', { count: 300, maxSpeed: 4 }).params;
    const f = new Flock(params, [0, 0, 0], 5);
    for (let i = 0; i < 120; i++) {
      ctx.dt = 1 / 60;
      ctx.t = i / 60;
      f.step(ctx, params, [0, 0, 0]);
    }
    for (let i = 0; i < f.n; i++) {
      const s = Math.hypot(f.vel[i * 3], f.vel[i * 3 + 1], f.vel[i * 3 + 2]);
      expect(s).toBeLessThanOrEqual(4 + 1e-9);
      expect(s).toBeGreaterThanOrEqual(2 - 1e-9);
    }
  });
});

describe('document migrations', () => {
  it('migrates v1 documents by adding the forces section', () => {
    const v1 = { ...emptyDocument(), version: 1 } as Record<string, unknown>;
    delete v1.forces;
    const { doc, issues } = validateDocument(v1);
    expect(doc.version).toBe(3);
    expect(doc.forces.gravity).toEqual([0, -9.81, 0]);
    expect(doc.animation.tracks).toEqual([]);
    expect(doc.graph.nodes).toEqual([]);
    expect(issues).toEqual([]);
  });
  it('presets have deterministic object ids', () => {
    for (const p of PRESETS) expect(p.build().objects.map((o) => o.id)).toEqual(p.build().objects.map((o) => o.id));
  });
});
