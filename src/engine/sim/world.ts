/**
 * CPU view of the scene for simulations: signed distance to the solid SDF objects whose
 * shapes have an exact CPU twin, ground height queries and obstacle normals.
 * Fractal/noise shapes (mandelbulb, menger, gyroid, planet, terrain, tunnel) are GPU-only and
 * are ignored here (documented limitation): GPU particles collide with everything, CPU agents
 * only with these primitives.
 */
import { mat4RigidInverse, mat4UniformScale, type Mat4, type Vec3 } from '../core/math';
import { P } from '../scene/params';
import type { ObjectRuntime } from '../scene/runtime';
import { shapeDef } from '../geometry/sdf-library';

export const CPU_SDF_SHAPES = ['sphere', 'box', 'torus', 'octahedron', 'capsule', 'plane', 'hills', 'city'] as const;

export function hillsHeight(x: number, z: number, amp: number, freq: number): number {
  const qx = x * freq, qz = z * freq;
  return amp * (0.5 * Math.sin(qx) * Math.cos(qz * 0.8) + 0.25 * Math.sin(qx * 2.1 + 1.3) * Math.sin(qz * 1.7 + 0.4) + 0.125 * Math.cos(qx * 4.3 - 0.7) * Math.cos(qz * 3.9 + 2.1));
}

function sdShape(shape: string, x: number, y: number, z: number, k: number[]): number {
  switch (shape) {
    case 'sphere':
      return Math.hypot(x, y, z) - k[0];
    case 'box': {
      const qx = Math.abs(x) - k[0] + k[3], qy = Math.abs(y) - k[1] + k[3], qz = Math.abs(z) - k[2] + k[3];
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - k[3];
    }
    case 'torus':
      return Math.hypot(Math.hypot(x, z) - k[0], y) - k[1];
    case 'octahedron':
      return (Math.abs(x) + Math.abs(y) + Math.abs(z) - k[0]) * 0.57735027;
    case 'capsule': {
      const yy = y - Math.min(Math.max(y, -k[0]), k[0]);
      return Math.hypot(x, yy, z) - k[1];
    }
    case 'plane':
      return y - k[0];
    case 'hills':
      return (y - hillsHeight(x, z, k[0], k[1])) * 0.6;
    case 'city':
      // CPU twin ignores per-block heights (seeded hash on GPU): ground plane only.
      return y;
    default:
      return 1e9;
  }
}

interface CpuSolid {
  shape: string;
  inv: Mat4;
  scale: number;
  k: number[];
  op: string;
  ground: boolean;
}

export class CpuWorld {
  solids: CpuSolid[] = [];
  /** Height used when nothing is below a point. */
  floor = 0;
  hasGround = false;

  rebuild(runtime: ObjectRuntime[]): void {
    this.solids = [];
    for (const o of runtime) {
      if (!o.visible || o.obj.type !== 'sdf') continue;
      const shape = P.str(o.obj.params, 'shape');
      if (!(CPU_SDF_SHAPES as readonly string[]).includes(shape)) continue;
      const def = shapeDef(shape);
      const k = def.params.map((d) => P.num(o.obj.params, d.key, d.default));
      while (k.length < 4) k.push(0);
      this.solids.push({ shape, inv: mat4RigidInverse(o.world), scale: mat4UniformScale(o.world) || 1, k, op: P.str(o.obj.params, 'op', 'add'), ground: shape === 'plane' || shape === 'hills' || shape === 'city' });
    }
    this.hasGround = this.solids.some((s) => s.ground);
  }

  distance(x: number, y: number, z: number, groundOnly = false): number {
    let d = 1e9;
    for (const s of this.solids) {
      if (groundOnly && !s.ground) continue;
      const m = s.inv;
      const lx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / s.scale;
      const ly = (m[1] * x + m[5] * y + m[9] * z + m[13]) / s.scale;
      const lz = (m[2] * x + m[6] * y + m[10] * z + m[14]) / s.scale;
      const o = sdShape(s.shape, lx, ly, lz, s.k) * s.scale;
      if (s.op === 'subtract') d = Math.max(d, -o);
      else if (s.op === 'intersect') d = Math.max(d, o);
      else d = Math.min(d, o);
    }
    return d;
  }

  normal(x: number, y: number, z: number): Vec3 {
    const e = 1e-3;
    const nx = this.distance(x + e, y, z) - this.distance(x - e, y, z);
    const ny = this.distance(x, y + e, z) - this.distance(x, y - e, z);
    const nz = this.distance(x, y, z + e) - this.distance(x, y, z - e);
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  }

  /** Height of the first surface below (x, top, z), marching downwards through the SDF. */
  groundHeight(x: number, z: number, top = 25): number {
    if (!this.solids.length) return this.floor;
    let y = top;
    for (let i = 0; i < 96; i++) {
      const d = this.distance(x, y, z);
      if (d < 2e-3) return y;
      y -= Math.max(d, 4e-3);
      if (y < top - 80) break;
    }
    return this.floor;
  }

  /** Ray vs ground/solids (sphere tracing). Returns the hit point or null. */
  raycast(origin: Vec3, dir: Vec3, maxDist = 120): Vec3 | null {
    if (!this.solids.length) return null;
    let t = 0;
    for (let i = 0; i < 160; i++) {
      const p: Vec3 = [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t];
      const d = this.distance(p[0], p[1], p[2]);
      if (d < 2e-3) return p;
      t += Math.max(d * 0.8, 2e-3);
      if (t > maxDist) break;
    }
    return null;
  }
}
