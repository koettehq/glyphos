import { describe, expect, it } from 'vitest';
import { bayerMatrix, blueNoise, clusteredDot, lineScreen } from '../src/engine/dither/threshold-maps';
import { KERNELS, diffuse, orderedQuantize } from '../src/engine/dither/error-diffusion';

const isPermutation = (data: Float32Array) => {
  const n = data.length;
  const ranks = Array.from(data, (v) => Math.round(v * n - 0.5)).sort((a, b) => a - b);
  return ranks.every((r, i) => r === i);
};

describe('threshold maps', () => {
  it('bayer matrices are rank permutations', () => {
    for (const n of [2, 4, 8, 16]) expect(isPermutation(bayerMatrix(n).data)).toBe(true);
  });
  it('bayer 2×2 has the canonical layout', () => {
    expect(Array.from(bayerMatrix(2).data, (v) => Math.round(v * 4 - 0.5))).toEqual([0, 2, 3, 1]);
  });
  it('clustered dot and line screens are permutations', () => {
    expect(isPermutation(clusteredDot(8).data)).toBe(true);
    expect(isPermutation(lineScreen(8).data)).toBe(true);
  });
  it('blue noise is a permutation with high-frequency structure', () => {
    const m = blueNoise(32, 1.5, 3);
    expect(isPermutation(m.data)).toBe(true);
    // Neighbouring thresholds of a blue-noise mask differ more than white noise (≈1/3 of range).
    let diff = 0, n = 0;
    for (let y = 0; y < 32; y++)
      for (let x = 0; x < 32; x++) {
        diff += Math.abs(m.data[y * 32 + x] - m.data[y * 32 + ((x + 1) % 32)]);
        n++;
      }
    expect(diff / n).toBeGreaterThan(0.36);
  });
  it('is deterministic per seed', () => {
    expect(Array.from(blueNoise(16, 1.5, 9).data)).toEqual(Array.from(blueNoise(16, 1.5, 9).data));
  });
});

describe('error diffusion', () => {
  it('kernel weights sum to the divisor (except Atkinson: 6/8 by design)', () => {
    for (const k of Object.values(KERNELS)) {
      const sum = k.taps.reduce((a, t) => a + t[2], 0);
      if (k.id === 'atkinson') expect(sum).toBe(6);
      else expect(sum).toBe(k.divisor);
    }
  });
  it('preserves mean tone (conserving kernels)', () => {
    const w = 64, h = 64;
    for (const tone of [0.1, 0.33, 0.5, 0.8]) {
      for (const id of ['fs', 'burkes', 'stucki', 'sierra3', 'sierra2', 'sierralite', 'jjn']) {
        const vals = new Float32Array(w * h).fill(tone);
        const out = new Uint8Array(w * h);
        diffuse(vals, w, h, KERNELS[id], { levels: 2, serpentine: true, strength: 1 }, out);
        const mean = out.reduce((a, b) => a + b, 0) / (w * h);
        expect(Math.abs(mean - tone)).toBeLessThan(0.02);
      }
    }
  });
  it('quantizes to the requested number of levels', () => {
    const w = 16, h = 16;
    const vals = Float32Array.from({ length: w * h }, (_, i) => i / (w * h));
    const out = new Uint8Array(w * h);
    diffuse(vals, w, h, KERNELS.fs, { levels: 5, serpentine: false, strength: 1 }, out);
    expect(Math.max(...out)).toBeLessThanOrEqual(4);
    expect(new Set(out).size).toBeGreaterThan(3);
  });
  it('mask keeps background at level 0 and isolates error', () => {
    const w = 8, h = 8;
    const vals = new Float32Array(w * h).fill(0.5);
    const mask = Uint8Array.from({ length: w * h }, (_, i) => (i % w < 4 ? 1 : 0));
    const out = new Uint8Array(w * h);
    diffuse(vals, w, h, KERNELS.fs, { levels: 2, serpentine: false, strength: 1, mask }, out);
    for (let i = 0; i < w * h; i++) if (!mask[i]) expect(out[i]).toBe(0);
  });
  it('ordered quantization reproduces a constant tone with a full threshold cycle', () => {
    const m = bayerMatrix(8);
    const on = Array.from(m.data).filter((t) => orderedQuantize(0.25, t, 2, 1) === 1).length;
    expect(on).toBe(16); // 25% of 64
  });
});
