/** Shared simulation types: step context, force field, pointer/keyboard/audio input, capsule output. */
import type { Vec3 } from '../core/math';
import { P, type ParamValues } from '../scene/params';
import type { ObjectRuntime } from '../scene/runtime';
import type { CpuWorld } from './world';
import { curlNoise } from './noise';

export interface AudioLevels {
  active: boolean;
  level: number;
  bass: number;
  mid: number;
  treble: number;
  /** Decaying beat envelope (1 on onset). */
  beat: number;
}

export const SILENCE: AudioLevels = { active: false, level: 0, bass: 0, mid: 0, treble: 0, beat: 0 };

export interface PointerInfo {
  active: boolean;
  origin: Vec3;
  dir: Vec3;
  /** Pointer ray ∩ plane through the camera target facing the camera. */
  focus: Vec3;
  /** Pointer ray ∩ scene solids (CPU world) or the y = floor plane; null if none. */
  ground: Vec3 | null;
  down: boolean;
  /** True during the steps of the frame in which a click started. */
  clicked: boolean;
}

/** Scene-wide forces (document section `forces`). */
export class ForceField {
  gravity: Vec3 = [0, -9.81, 0];
  wind: Vec3 = [0, 0, 0];
  bias: Vec3 = [0, 0, 0];
  strength = 0;
  scale = 0.4;
  speed = 0.15;
  seed: Vec3 = [0, 0, 0];
  private readonly tmp: Vec3 = [0, 0, 0];

  fromParams(f: ParamValues, seed: Vec3): void {
    this.gravity = P.vec3(f, 'gravity');
    this.wind = P.vec3(f, 'wind');
    this.bias = P.vec3(f, 'currentBias');
    this.strength = P.num(f, 'currentStrength');
    this.scale = P.num(f, 'currentScale', 0.4);
    this.speed = P.num(f, 'currentSpeed', 0.15);
    this.seed = [seed[0] * 0.01, seed[1] * 0.01, seed[2] * 0.01];
  }

  /** Velocity of the ambient fluid (wind + drift + divergence-free curl currents). */
  fluidVelocity(x: number, y: number, z: number, t: number, out: Vec3): Vec3 {
    out[0] = this.wind[0] + this.bias[0];
    out[1] = this.wind[1] + this.bias[1];
    out[2] = this.wind[2] + this.bias[2];
    if (this.strength > 0) {
      curlNoise(x * this.scale + this.seed[0], y * this.scale + t * this.speed + this.seed[1], z * this.scale + this.seed[2], this.tmp);
      out[0] += this.tmp[0] * this.strength;
      out[1] += this.tmp[1] * this.strength;
      out[2] += this.tmp[2] * this.strength;
    }
    return out;
  }
}

export interface SimStepContext {
  dt: number;
  t: number;
  step: number;
  world: CpuWorld;
  forces: ForceField;
  pointer: PointerInfo;
  keys: ReadonlySet<string>;
  audio: AudioLevels;
  runtime: ObjectRuntime[];
  seed: number;
}

/**
 * Capsule (round-cone) list produced by creatures. Layout of the GPU texture (RGBA32F, 2 rows):
 *   row 0: per segment 3 texels — (a.xyz, r1) (b.xyz, r2) (t along body, glow, 0, 0)
 *   row 1: per group   2 texels — (bound centre, bound radius) (first segment, end segment, 0, 0)
 */
export class CapsuleBuffer {
  readonly seg: Float32Array;
  readonly groups: Float32Array;
  count = 0;
  groupCount = 0;
  private gStart = 0;

  constructor(
    readonly maxSeg: number,
    readonly maxGroups = 64,
  ) {
    this.seg = new Float32Array(maxSeg * 12);
    this.groups = new Float32Array(maxGroups * 8);
  }

  clear(): void {
    this.count = 0;
    this.groupCount = 0;
    this.gStart = 0;
  }

  beginGroup(): void {
    this.gStart = this.count;
  }

  push(a: Vec3, r1: number, b: Vec3, r2: number, t: number, glow = 0): void {
    if (this.count >= this.maxSeg) return;
    const o = this.count * 12;
    const s = this.seg;
    s[o] = a[0]; s[o + 1] = a[1]; s[o + 2] = a[2]; s[o + 3] = Math.max(1e-4, r1);
    s[o + 4] = b[0]; s[o + 5] = b[1]; s[o + 6] = b[2]; s[o + 7] = Math.max(1e-4, r2);
    s[o + 8] = t; s[o + 9] = glow; s[o + 10] = 0; s[o + 11] = 0;
    this.count++;
  }

  endGroup(): void {
    if (this.count === this.gStart || this.groupCount >= this.maxGroups) return;
    const s = this.seg;
    let cx = 0, cy = 0, cz = 0, n = 0;
    for (let i = this.gStart; i < this.count; i++) {
      const o = i * 12;
      cx += s[o] + s[o + 4];
      cy += s[o + 1] + s[o + 5];
      cz += s[o + 2] + s[o + 6];
      n += 2;
    }
    cx /= n; cy /= n; cz /= n;
    let r = 0;
    for (let i = this.gStart; i < this.count; i++) {
      const o = i * 12;
      r = Math.max(r, Math.hypot(s[o] - cx, s[o + 1] - cy, s[o + 2] - cz) + s[o + 3], Math.hypot(s[o + 4] - cx, s[o + 5] - cy, s[o + 6] - cz) + s[o + 7]);
    }
    const g = this.groupCount * 8;
    this.groups[g] = cx; this.groups[g + 1] = cy; this.groups[g + 2] = cz; this.groups[g + 3] = r;
    this.groups[g + 4] = this.gStart; this.groups[g + 5] = this.count;
    this.groupCount++;
  }

  /** Bounding sphere of all groups. */
  bound(): [number, number, number, number] {
    if (!this.groupCount) return [0, 0, 0, 0];
    let cx = 0, cy = 0, cz = 0;
    for (let g = 0; g < this.groupCount; g++) {
      cx += this.groups[g * 8];
      cy += this.groups[g * 8 + 1];
      cz += this.groups[g * 8 + 2];
    }
    cx /= this.groupCount; cy /= this.groupCount; cz /= this.groupCount;
    let r = 0;
    for (let g = 0; g < this.groupCount; g++) {
      const o = g * 8;
      r = Math.max(r, Math.hypot(this.groups[o] - cx, this.groups[o + 1] - cy, this.groups[o + 2] - cz) + this.groups[o + 3]);
    }
    return [cx, cy, cz, r];
  }

  /** Width of the GPU texture holding this buffer. */
  get texWidth(): number {
    return Math.max(this.maxSeg * 3, this.maxGroups * 2);
  }

  /** Pack into the 2-row RGBA32F texture layout. */
  pack(out: Float32Array): void {
    const W = this.texWidth;
    out.fill(0);
    out.set(this.seg.subarray(0, this.count * 12), 0);
    out.set(this.groups.subarray(0, this.groupCount * 8), W * 4);
  }
}
