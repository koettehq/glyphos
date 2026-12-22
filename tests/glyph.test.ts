import { describe, expect, it } from 'vitest';
import { signedDistance, squaredDistanceTransform } from '../src/engine/glyph/edt';
import { resolveCharset, sortByCoverage, uniqueChars } from '../src/engine/glyph/charsets';

describe('distance transform', () => {
  it('matches brute force on a random binary image', () => {
    const w = 23, h = 17;
    const seeds = Array.from({ length: w * h }, (_, i) => ((i * 2654435761) >>> 0) % 13 === 0);
    const d = squaredDistanceTransform((i) => seeds[i], w, h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let best = Infinity;
        for (let j = 0; j < w * h; j++) if (seeds[j]) best = Math.min(best, (x - (j % w)) ** 2 + (y - Math.floor(j / w)) ** 2);
        expect(d[y * w + x]).toBe(best);
      }
  });
  it('signed distance is positive inside and negative outside a disc', () => {
    const n = 32;
    const a = Float32Array.from({ length: n * n }, (_, i) => (Math.hypot((i % n) - 16, Math.floor(i / n) - 16) < 8 ? 1 : 0));
    const sd = signedDistance(a, n, n);
    expect(sd[16 * n + 16]).toBeGreaterThan(6);
    expect(sd[0]).toBeLessThan(-10);
    expect(Math.abs(sd[16 * n + 24])).toBeLessThan(1.5);
  });
});

describe('charsets', () => {
  it('deduplicates code points including astral ones', () => {
    expect(uniqueChars('aab𝔸𝔸c')).toEqual(['a', 'b', '𝔸', 'c']);
  });
  it('custom charset falls back when too short', () => {
    expect(resolveCharset('custom', 'x').length).toBeGreaterThan(2);
    expect(resolveCharset('custom', '.oO')).toEqual(['.', 'o', 'O']);
  });
  it('sorts by measured coverage, stable on ties', () => {
    const cov: Record<string, number> = { '@': 0.6, '.': 0.05, ' ': 0, ':': 0.1, '#': 0.6 };
    expect(sortByCoverage(['@', '.', ' ', '#', ':'], (c) => cov[c])).toEqual([' ', '.', ':', '@', '#']);
  });
});
