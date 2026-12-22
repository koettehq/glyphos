import { describe, expect, it } from 'vitest';
import { mulberry32, hashString, Rng, seedOffset } from '../src/engine/core/rng';
import { SimulationClock } from '../src/engine/core/clock';
import { mat4FromTRS, mat4Invert, mat4Multiply, mat4RigidInverse, mat4TransformPoint, mat4LookAt, mat4Identity } from '../src/engine/core/math';

describe('rng', () => {
  it('is deterministic for a seed', () => {
    const a = mulberry32(42), b = mulberry32(42);
    for (let i = 0; i < 100; i++) expect(a()).toBe(b());
  });
  it('produces values in [0,1) with a sane mean', () => {
    const r = new Rng(7);
    let s = 0;
    for (let i = 0; i < 20000; i++) {
      const v = r.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      s += v;
    }
    expect(s / 20000).toBeCloseTo(0.5, 1);
  });
  it('hashes strings stably', () => {
    expect(hashString('glyphos')).toBe(hashString('glyphos'));
    expect(hashString('a')).not.toBe(hashString('b'));
  });
  it('seed offsets are reproducible', () => {
    expect(seedOffset(3)).toEqual(seedOffset(3));
    expect(seedOffset(3)).not.toEqual(seedOffset(4));
  });
});

describe('fixed-step clock', () => {
  it('advances simulation time in fixed steps independent of frame rate', () => {
    const a = new SimulationClock(), b = new SimulationClock();
    for (let i = 0; i < 300; i++) a.advance(1 / 30); // 30 Hz display
    for (let i = 0; i < 1440; i++) b.advance(1 / 144); // 144 Hz display
    expect(a.stepCount).toBe(b.stepCount);
    expect(a.simTime).toBeCloseTo(b.simTime, 9);
  });
  it('honours pause, step and seek', () => {
    const c = new SimulationClock();
    c.paused = true;
    c.advance(1);
    expect(c.simTime).toBe(0);
    c.step(1 / 60);
    expect(c.simTime).toBeCloseTo(1 / 60, 6);
    c.seek(5);
    expect(c.simTime).toBe(5);
  });
  it('drops time beyond the sub-step budget (no spiral of death)', () => {
    const c = new SimulationClock();
    const steps = c.advance(0.2);
    expect(steps).toBe(c.maxSubSteps);
  });
});

describe('math', () => {
  it('inverse of TRS is a true inverse', () => {
    const m = mat4FromTRS([1, -2, 3], [30, 45, -60], 2.5);
    const inv = mat4Invert(m)!;
    const id = mat4Multiply(m, inv);
    const I = mat4Identity();
    for (let i = 0; i < 16; i++) expect(id[i]).toBeCloseTo(I[i], 5);
  });
  it('rigid inverse maps world points to unscaled local space', () => {
    const m = mat4FromTRS([1, 2, 3], [10, 20, 30], 2);
    const local: [number, number, number] = [0.3, -0.7, 0.2];
    const world = mat4TransformPoint(m, local);
    const back = mat4TransformPoint(mat4RigidInverse(m), world);
    back.forEach((v, i) => expect(v / 2).toBeCloseTo(local[i], 5));
  });
  it('lookAt places the target on -Z', () => {
    const v = mat4LookAt([0, 0, 5], [0, 0, 0], [0, 1, 0]);
    const p = mat4TransformPoint(v, [0, 0, 0]);
    expect(p[2]).toBeCloseTo(-5, 6);
  });
});
