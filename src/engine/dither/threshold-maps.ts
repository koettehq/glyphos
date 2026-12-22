/**
 * Threshold maps for ordered dithering. Values are normalized ranks in (0, 1):
 * t = (rank + 0.5) / N, so a constant input v produces ≈ v·N "on" texels.
 */
import { mulberry32 } from '../core/rng';

export interface ThresholdMap {
  size: number;
  data: Float32Array; // size*size, row-major, values in (0,1)
}

/** Recursive Bayer matrix: M(2n) = [[4M, 4M+2], [4M+3, 4M+1]]. */
export function bayerMatrix(n: number): ThresholdMap {
  if (n < 2 || (n & (n - 1)) !== 0) throw new Error('Bayer size must be a power of two ≥ 2');
  let m = [0, 2, 3, 1];
  let size = 2;
  while (size < n) {
    const next = new Array<number>(size * 2 * size * 2);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const v = 4 * m[y * size + x];
        next[y * size * 2 + x] = v;
        next[y * size * 2 + x + size] = v + 2;
        next[(y + size) * size * 2 + x] = v + 3;
        next[(y + size) * size * 2 + x + size] = v + 1;
      }
    }
    m = next;
    size *= 2;
  }
  const N = size * size;
  return { size, data: Float32Array.from(m, (r) => (r + 0.5) / N) };
}

/** Rank an array of keys into normalized thresholds (ties broken by index). */
function rankToMap(size: number, keys: number[]): ThresholdMap {
  const idx = keys.map((k, i) => ({ k, i })).sort((a, b) => a.k - b.k || a.i - b.i);
  const data = new Float32Array(size * size);
  idx.forEach((e, r) => (data[e.i] = (r + 0.5) / (size * size)));
  return { size, data };
}

/** Clustered-dot (halftone screen): ranks grow from the cell centre outward. */
export function clusteredDot(size = 8): ThresholdMap {
  const keys: number[] = [];
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - c, dy = y - c;
      keys.push(Math.hypot(dx, dy) + Math.atan2(dy, dx) * 1e-3);
    }
  }
  return rankToMap(size, keys);
}

/** Horizontal line screen: lines thicken from the centre row as value grows. */
export function lineScreen(size = 8): ThresholdMap {
  const keys: number[] = [];
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) keys.push(Math.abs(y - c) * size + ((x * 5) % size) * 0.01);
  return rankToMap(size, keys);
}

/**
 * Blue-noise threshold mask via Ulichney's void-and-cluster method (toroidal Gaussian
 * energy, incremental updates). O(N²) for N = size²; 64×64 ≈ 17M adds (tens of ms).
 */
export function blueNoise(size = 64, sigma = 1.5, seed = 7): ThresholdMap {
  const N = size * size;
  // Gaussian lookup by toroidal offset.
  const g = new Float32Array(N);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.min(x, size - x), dy = Math.min(y, size - y);
      g[y * size + x] = Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
  }
  const energy = new Float32Array(N);
  const bits = new Uint8Array(N);
  const apply = (p: number, sign: number) => {
    const px = p % size, py = (p / size) | 0;
    for (let y = 0; y < size; y++) {
      const gy = ((y - py + size) % size) * size;
      const row = y * size;
      for (let x = 0; x < size; x++) energy[row + x] += sign * g[gy + ((x - px + size) % size)];
    }
  };
  const tightestCluster = () => {
    let best = -1, bv = -Infinity;
    for (let i = 0; i < N; i++) if (bits[i] && energy[i] > bv) { bv = energy[i]; best = i; }
    return best;
  };
  const largestVoid = () => {
    let best = -1, bv = Infinity;
    for (let i = 0; i < N; i++) if (!bits[i] && energy[i] < bv) { bv = energy[i]; best = i; }
    return best;
  };
  // Initial random pattern (~10%), then relax into a well-spaced prototype.
  const rnd = mulberry32(seed);
  const ones = Math.max(1, Math.floor(N * 0.1));
  let placed = 0;
  while (placed < ones) {
    const p = Math.floor(rnd() * N);
    if (!bits[p]) { bits[p] = 1; apply(p, 1); placed++; }
  }
  for (let guard = 0; guard < N * 4; guard++) {
    const c = tightestCluster();
    bits[c] = 0; apply(c, -1);
    const v = largestVoid();
    if (v === c) { bits[c] = 1; apply(c, 1); break; }
    bits[v] = 1; apply(v, 1);
  }
  const rank = new Int32Array(N).fill(-1);
  const proto = bits.slice();
  const protoEnergy = energy.slice();
  // Phase 1: remove tightest clusters, ranks ones-1 … 0.
  for (let r = ones - 1; r >= 0; r--) {
    const c = tightestCluster();
    bits[c] = 0; apply(c, -1);
    rank[c] = r;
  }
  // Phase 2 + 3: from the prototype, fill largest voids, ranks ones … N-1.
  bits.set(proto);
  energy.set(protoEnergy);
  for (let r = ones; r < N; r++) {
    const v = largestVoid();
    bits[v] = 1; apply(v, 1);
    rank[v] = r;
  }
  return { size, data: Float32Array.from(rank, (r) => (r + 0.5) / N) };
}

/** Quantize a map to 8-bit for an R8 texture. */
export function toR8(map: ThresholdMap): Uint8Array {
  return Uint8Array.from(map.data, (v) => Math.min(255, Math.max(0, Math.floor(v * 256))));
}
