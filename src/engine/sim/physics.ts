/**
 * Simulation building blocks (CPU, deterministic):
 *  - Verlet chains with distance constraints (position-based dynamics)
 *  - FABRIK and analytic two-bone inverse kinematics
 *  - Uniform-grid spatial hash for neighbour queries
 * All state lives in Float32Array/Float64Array buffers; no allocation in inner loops.
 */
import type { Vec3 } from '../core/math';

// ------------------------------------------------------------------ small vector helpers

export const vadd = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vsub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vscale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const vdot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vcross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const vnorm = (a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 => {
  const l = vlen(a);
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [...fallback];
};
export const vlerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const vdist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Two unit vectors orthogonal to `n` (and to each other). */
export function basisFrom(n: Vec3): [Vec3, Vec3] {
  const a: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = vnorm(vcross(n, a));
  return [e1, vcross(n, e1)];
}

/** Rotate v around unit axis k by angle (Rodrigues). */
export function rotateAxis(v: Vec3, k: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle), s = Math.sin(angle);
  const kv = vcross(k, v);
  const kd = vdot(k, v) * (1 - c);
  return [v[0] * c + kv[0] * s + k[0] * kd, v[1] * c + kv[1] * s + k[1] * kd, v[2] * c + kv[2] * s + k[2] * kd];
}

/** Shortest signed angle difference a → b in radians. */
export function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// ------------------------------------------------------------------ Verlet chain (PBD)

export class VerletChain {
  readonly pos: Float64Array;
  readonly prev: Float64Array;
  readonly invMass: Float64Array;
  constructor(
    readonly n: number,
    public restLength: number,
  ) {
    this.pos = new Float64Array(n * 3);
    this.prev = new Float64Array(n * 3);
    this.invMass = new Float64Array(n).fill(1);
  }

  /** Place the chain in a straight line from `start` along `dir`. */
  layout(start: Vec3, dir: Vec3): void {
    for (let i = 0; i < this.n; i++) {
      for (let k = 0; k < 3; k++) {
        this.pos[i * 3 + k] = start[k] + dir[k] * this.restLength * i;
        this.prev[i * 3 + k] = this.pos[i * 3 + k];
      }
    }
  }

  get(i: number): Vec3 {
    return [this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]];
  }

  pin(i: number, p: Vec3): void {
    for (let k = 0; k < 3; k++) {
      this.pos[i * 3 + k] = p[k];
      this.prev[i * 3 + k] = p[k];
    }
    this.invMass[i] = 0;
  }

  /**
   * Verlet step: x' = x + (x − x_prev)·(1 − damping) + a·dt², where `accel` may add forces
   * (e.g. drag towards a fluid velocity, which needs the implicit velocity (x − x_prev)/dt).
   */
  integrate(dt: number, damping: number, accel: (i: number, x: Vec3, v: Vec3, out: Vec3) => void): void {
    const a: Vec3 = [0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      if (this.invMass[i] === 0) continue;
      const o = i * 3;
      const x: Vec3 = [this.pos[o], this.pos[o + 1], this.pos[o + 2]];
      const v: Vec3 = [(x[0] - this.prev[o]) / dt, (x[1] - this.prev[o + 1]) / dt, (x[2] - this.prev[o + 2]) / dt];
      a[0] = a[1] = a[2] = 0;
      accel(i, x, v, a);
      for (let k = 0; k < 3; k++) {
        const nx = x[k] + (x[k] - this.prev[o + k]) * (1 - damping) + a[k] * dt * dt;
        this.prev[o + k] = x[k];
        this.pos[o + k] = nx;
      }
    }
  }

  /** Gauss–Seidel distance constraints between consecutive particles. */
  solve(iterations: number): void {
    const p = this.pos, w = this.invMass, L = this.restLength;
    for (let it = 0; it < iterations; it++) {
      for (let i = 0; i < this.n - 1; i++) {
        const a = i * 3, b = a + 3;
        const dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
        const d = Math.hypot(dx, dy, dz) || 1e-9;
        const wsum = w[i] + w[i + 1];
        if (wsum === 0) continue;
        const c = (d - L) / d / wsum;
        p[a] += dx * c * w[i];
        p[a + 1] += dy * c * w[i];
        p[a + 2] += dz * c * w[i];
        p[b] -= dx * c * w[i + 1];
        p[b + 1] -= dy * c * w[i + 1];
        p[b + 2] -= dz * c * w[i + 1];
      }
    }
  }
}

// ------------------------------------------------------------------ inverse kinematics

/**
 * FABRIK (Aristidou & Lasenby 2011). `joints` is modified in place; joints[0] stays at the root.
 * Returns the remaining distance between the end effector and the target.
 */
export function fabrik(joints: Vec3[], lengths: number[], target: Vec3, iterations = 12, tolerance = 1e-3): number {
  const n = joints.length;
  const root: Vec3 = [...joints[0]];
  const total = lengths.reduce((a, b) => a + b, 0);
  if (vdist(root, target) >= total) {
    // Unreachable: stretch towards the target.
    const d = vnorm(vsub(target, root));
    for (let i = 1; i < n; i++) joints[i] = vadd(joints[i - 1], vscale(d, lengths[i - 1]));
    return vdist(joints[n - 1], target);
  }
  for (let it = 0; it < iterations; it++) {
    // Backward: end effector to target.
    joints[n - 1] = [...target];
    for (let i = n - 2; i >= 0; i--) {
      const d = vnorm(vsub(joints[i], joints[i + 1]));
      joints[i] = vadd(joints[i + 1], vscale(d, lengths[i]));
    }
    // Forward: root back in place.
    joints[0] = [...root];
    for (let i = 1; i < n; i++) {
      const d = vnorm(vsub(joints[i], joints[i - 1]));
      joints[i] = vadd(joints[i - 1], vscale(d, lengths[i - 1]));
    }
    if (vdist(joints[n - 1], target) < tolerance) break;
  }
  return vdist(joints[n - 1], target);
}

/**
 * Analytic two-bone IK: returns the middle joint for a chain root → mid → end of lengths
 * l1, l2 reaching `target`, bending towards `pole` (law of cosines in the root/target/pole plane).
 */
export function twoBoneIK(root: Vec3, target: Vec3, l1: number, l2: number, pole: Vec3): Vec3 {
  const toT = vsub(target, root);
  const d = Math.min(Math.max(vlen(toT), Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
  const D = vnorm(toT);
  let N = vsub(pole, vscale(D, vdot(pole, D)));
  N = vnorm(N, basisFrom(D)[0]);
  const cosA = Math.min(1, Math.max(-1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
  const sinA = Math.sqrt(1 - cosA * cosA);
  return vadd(root, vadd(vscale(D, l1 * cosA), vscale(N, l1 * sinA)));
}

// ------------------------------------------------------------------ spatial hash

/**
 * Uniform grid spatial hash built with a counting sort (O(n) build, no per-frame allocation).
 * Query visits the 27 cells around a point, skipping hash-collided duplicate buckets.
 */
export class SpatialHash {
  private readonly start: Int32Array;
  private readonly count: Int32Array;
  private sorted: Int32Array;
  private keys: Int32Array;
  private cell = 1;
  private readonly mask: number;
  private readonly visited = new Int32Array(27);

  constructor(
    maxItems: number,
    readonly tableSize = 8192,
  ) {
    if ((tableSize & (tableSize - 1)) !== 0) throw new Error('tableSize must be a power of two');
    this.mask = tableSize - 1;
    this.start = new Int32Array(tableSize + 1);
    this.count = new Int32Array(tableSize);
    this.sorted = new Int32Array(maxItems);
    this.keys = new Int32Array(maxItems);
  }

  private hash(ix: number, iy: number, iz: number): number {
    return ((Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0) & this.mask;
  }

  build(pos: ArrayLike<number>, n: number, cellSize: number): void {
    if (n > this.sorted.length) {
      this.sorted = new Int32Array(n);
      this.keys = new Int32Array(n);
    }
    this.cell = cellSize;
    this.count.fill(0);
    for (let i = 0; i < n; i++) {
      const k = this.hash(Math.floor(pos[i * 3] / cellSize), Math.floor(pos[i * 3 + 1] / cellSize), Math.floor(pos[i * 3 + 2] / cellSize));
      this.keys[i] = k;
      this.count[k]++;
    }
    this.start[0] = 0;
    for (let k = 0; k < this.tableSize; k++) this.start[k + 1] = this.start[k] + this.count[k];
    const fill = this.count;
    fill.fill(0);
    for (let i = 0; i < n; i++) {
      const k = this.keys[i];
      this.sorted[this.start[k] + fill[k]++] = i;
    }
  }

  /**
   * Writes the indices of all items in the 27 cells around (x, y, z) into `out` and returns
   * their count (capped at out.length). Allocation-free; the caller checks distances.
   */
  gather(x: number, y: number, z: number, out: Int32Array): number {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    let nv = 0, n = 0;
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = this.hash(cx + dx, cy + dy, cz + dz);
          let dup = false;
          for (let v = 0; v < nv; v++) if (this.visited[v] === k) { dup = true; break; }
          if (dup) continue;
          this.visited[nv++] = k;
          const end = this.start[k + 1];
          for (let s = this.start[k]; s < end && n < out.length; s++) out[n++] = this.sorted[s];
        }
    return n;
  }

  /** Calls `fn(j)` for every item in the 27 cells around (x, y, z). Caller checks distance. */
  query(x: number, y: number, z: number, fn: (j: number) => void): void {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), cz = Math.floor(z / this.cell);
    let nv = 0;
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const k = this.hash(cx + dx, cy + dy, cz + dz);
          let dup = false;
          for (let v = 0; v < nv; v++) if (this.visited[v] === k) { dup = true; break; }
          if (dup) continue;
          this.visited[nv++] = k;
          for (let s = this.start[k]; s < this.start[k + 1]; s++) fn(this.sorted[s]);
        }
  }
}
