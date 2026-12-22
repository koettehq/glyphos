/**
 * Error diffusion dithering (CPU). Error diffusion is inherently sequential (each texel
 * depends on its already-quantized neighbours), so it runs on the CPU over the small
 * cell/sub-cell value buffer read back from the GPU. Quantizes to `levels` uniform levels.
 */

export interface Kernel {
  id: string;
  divisor: number;
  /** [dx, dy, weight] relative to the current texel, in scan direction. */
  taps: [number, number, number][];
}

export const KERNELS: Record<string, Kernel> = {
  fs: { id: 'fs', divisor: 16, taps: [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]] },
  atkinson: { id: 'atkinson', divisor: 8, taps: [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]] },
  burkes: { id: 'burkes', divisor: 32, taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2]] },
  stucki: {
    id: 'stucki',
    divisor: 42,
    taps: [[1, 0, 8], [2, 0, 4], [-2, 1, 2], [-1, 1, 4], [0, 1, 8], [1, 1, 4], [2, 1, 2], [-2, 2, 1], [-1, 2, 2], [0, 2, 4], [1, 2, 2], [2, 2, 1]],
  },
  sierra3: {
    id: 'sierra3',
    divisor: 32,
    taps: [[1, 0, 5], [2, 0, 3], [-2, 1, 2], [-1, 1, 4], [0, 1, 5], [1, 1, 4], [2, 1, 2], [-1, 2, 2], [0, 2, 3], [1, 2, 2]],
  },
  sierra2: { id: 'sierra2', divisor: 16, taps: [[1, 0, 4], [2, 0, 3], [-2, 1, 1], [-1, 1, 2], [0, 1, 3], [1, 1, 2], [2, 1, 1]] },
  sierralite: { id: 'sierralite', divisor: 4, taps: [[1, 0, 2], [-1, 1, 1], [0, 1, 1]] },
  jjn: {
    id: 'jjn',
    divisor: 48,
    taps: [[1, 0, 7], [2, 0, 5], [-2, 1, 3], [-1, 1, 5], [0, 1, 7], [1, 1, 5], [2, 1, 3], [-2, 2, 1], [-1, 2, 3], [0, 2, 5], [1, 2, 3], [2, 2, 1]],
  },
};

export interface DiffuseOptions {
  levels: number;
  serpentine: boolean;
  strength: number; // 0..1+ error multiplier
  /** Optional mask: texels with mask=0 are fixed to level 0 and neither receive nor emit error. */
  mask?: Uint8Array | null;
}

/**
 * values: w*h floats in [0,1] (row-major, row 0 first). out: level index per texel.
 * Uses a scratch buffer so the input is not modified.
 */
export function diffuse(
  values: Float32Array,
  w: number,
  h: number,
  kernel: Kernel,
  opts: DiffuseOptions,
  out: Uint8Array,
  scratch: Float32Array = new Float32Array(w * h),
): Uint8Array {
  const L = Math.max(2, opts.levels) - 1;
  const buf = scratch;
  for (let i = 0; i < w * h; i++) buf[i] = values[i] * L;
  const mask = opts.mask;
  const k = kernel.taps;
  const div = kernel.divisor;
  const s = opts.strength;
  for (let y = 0; y < h; y++) {
    const rtl = opts.serpentine && (y & 1) === 1;
    for (let i = 0; i < w; i++) {
      const x = rtl ? w - 1 - i : i;
      const idx = y * w + x;
      if (mask && !mask[idx]) {
        out[idx] = 0;
        continue;
      }
      const v = buf[idx];
      const q = Math.min(L, Math.max(0, Math.round(v)));
      out[idx] = q;
      const err = (v - q) * s;
      if (err === 0) continue;
      for (let t = 0; t < k.length; t++) {
        const dx = rtl ? -k[t][0] : k[t][0];
        const nx = x + dx, ny = y + k[t][1];
        if (nx < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (mask && !mask[ni]) continue;
        buf[ni] += (err * k[t][2]) / div;
      }
    }
  }
  return out;
}

/** Ordered quantization on CPU with a threshold map (used by TXT export). */
export function orderedQuantize(v: number, t: number, levels: number, strength: number): number {
  const L = levels - 1;
  return Math.min(L, Math.max(0, Math.floor(v * L + (t - 0.5) * strength + 0.5)));
}
