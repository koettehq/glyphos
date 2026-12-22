import { describe, expect, it } from 'vitest';
import { DoublePendulum, Forest, createCreature, type CreatureHome } from '../src/engine/sim/creatures';
import { CapsuleBuffer, ForceField, SILENCE, type SimStepContext } from '../src/engine/sim/types';
import { CpuWorld } from '../src/engine/sim/world';
import { createObject, emptyDocument } from '../src/engine/scene/document';
import { PRESETS } from '../src/engine/presets';

const home: CreatureHome = { position: [0, 0, 0], yaw: 0, scale: 1 };
function ctx(): SimStepContext {
  const forces = new ForceField();
  forces.fromParams(emptyDocument().forces, [0, 0, 0]);
  return { dt: 1 / 120, t: 0, step: 0, world: new CpuWorld(), forces, pointer: { active: false, origin: [0, 0, 5], dir: [0, 0, -1], focus: [0, 0, 0], ground: null, down: false, clicked: false }, keys: new Set(), audio: SILENCE, runtime: [], seed: 1 };
}

describe('double pendulum (RK4)', () => {
  it('conserves mechanical energy to < 0.1 % over 30 s without damping', () => {
    const params = createObject('creature', 'p', { species: 'pendulum', 'c.angle1': 120, 'c.angle2': -20 }).params;
    const p = new DoublePendulum(params, home);
    const k = { l1: 1.2, l2: 1, m1: 1, m2: 1, g: 9.81 };
    const e0 = DoublePendulum.energy(p.state, k);
    const c = ctx();
    for (let i = 0; i < 30 * 120; i++) {
      c.t = i / 120;
      p.step(c, params);
    }
    const e1 = DoublePendulum.energy(p.state, k);
    expect(Math.abs((e1 - e0) / e0)).toBeLessThan(1e-3);
  });
  it('is chaotic: 0.05° apart diverges by > 10° within 20 s', () => {
    const a = createObject('creature', 'a', { species: 'pendulum', 'c.angle2': -20 }).params;
    const b = createObject('creature', 'b', { species: 'pendulum', 'c.angle2': -20.05 }).params;
    const pa = new DoublePendulum(a, home), pb = new DoublePendulum(b, home);
    const c = ctx();
    let maxDiff = 0;
    for (let i = 0; i < 20 * 120; i++) {
      pa.step(c, a);
      pb.step(c, b);
      maxDiff = Math.max(maxDiff, Math.abs(pa.state[1] - pb.state[1]));
    }
    expect((maxDiff * 180) / Math.PI).toBeGreaterThan(10);
  });
});

describe('procedural creatures (phase 3)', () => {
  it('L-system forest is deterministic and fits the capsule budget', () => {
    const params = createObject('creature', 'f', { species: 'tree', 'c.trees': 9, 'c.iterations': 4 }).params;
    const emit = () => {
      const f = createCreature('tree', params, home, 42) as Forest;
      const b = new CapsuleBuffer(512, 96);
      f.emit(b, params, home, 1.5);
      return { f, b };
    };
    const x = emit(), y = emit();
    expect(Array.from(x.b.seg.subarray(0, x.b.count * 12))).toEqual(Array.from(y.b.seg.subarray(0, y.b.count * 12)));
    expect(x.b.count).toBeGreaterThan(9 * 4);
    expect(x.b.count).toBeLessThanOrEqual(380);
    expect(x.f.generations).toBeGreaterThanOrEqual(1);
  });
  it('robot arm, network and forest emit finite geometry after simulation', () => {
    for (const species of ['robotArm', 'network', 'tree', 'pendulum']) {
      const params = createObject('creature', species, { species }).params;
      const c = ctx();
      const cr = createCreature(species, params, home, 7, c.world);
      for (let i = 0; i < 240; i++) {
        c.t = i / 120;
        cr.step(c, params, home);
      }
      const b = new CapsuleBuffer(512, 96);
      cr.emit(b, params, home, 2);
      expect(b.count, species).toBeGreaterThan(0);
      expect(Array.from(b.seg.subarray(0, b.count * 12)).every(Number.isFinite), species).toBe(true);
    }
  });
});

describe('preset library', () => {
  it('has at least 30 scenes with unique ids and honest nature flags', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length);
    for (const p of PRESETS) expect(['artistic', 'physical', 'mixed']).toContain(p.build().meta.nature);
  });
  it('presets with animation or graphs keep all their tracks and edges after validation', () => {
    for (const id of ['cyberpunk-city', 'entropy-engine', 'neural-network', 'solar-flare']) {
      const d = PRESETS.find((p) => p.id === id)!.build();
      expect(d.animation.tracks.length + d.animation.events.length + d.graph.edges.length, id).toBeGreaterThan(0);
    }
    const e = PRESETS.find((p) => p.id === 'entropy-engine')!.build();
    expect(e.graph.edges).toHaveLength(10);
  });
});
