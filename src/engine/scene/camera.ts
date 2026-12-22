/**
 * Orbit camera. The document stores the authored view; this object holds the live view
 * (user orbit/pan/zoom, auto-rotation) and produces matrices and the ray basis.
 */
import { DEG, clamp, mat4LookAt, mat4Multiply, mat4Ortho, mat4Perspective, v3, type Mat4, type Vec3 } from '../core/math';
import { P, type ParamValues } from './params';

export interface CameraFrame {
  position: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  view: Mat4;
  proj: Mat4;
  viewProj: Mat4;
  tanHalfFov: number;
  aspect: number;
  ortho: boolean;
  orthoHeight: number;
  near: number;
  far: number;
  lensShift: [number, number];
}

export class OrbitCamera {
  target: Vec3 = [0, 0, 0];
  distance = 4;
  yaw = 30;
  pitch = 15;
  fov = 45;
  ortho = false;
  orthoSize = 3;
  far = 40;
  autoRotate = 0;
  /** Principal point offset in NDC (used by the landing page to frame subjects). */
  lensShift: [number, number] = [0, 0];

  fromParams(p: ParamValues): void {
    this.target = P.vec3(p, 'target');
    this.distance = P.num(p, 'distance', 4);
    this.yaw = P.num(p, 'yaw', 30);
    this.pitch = P.num(p, 'pitch', 15);
    this.fov = P.num(p, 'fov', 45);
    this.ortho = P.str(p, 'projection') === 'ortho';
    this.orthoSize = P.num(p, 'orthoSize', 3);
    this.far = P.num(p, 'far', 40);
    this.autoRotate = P.num(p, 'autoRotate', 0);
  }

  /** Lens/projection-only update (keeps the user's live orbit). */
  lensFromParams(p: ParamValues): void {
    this.fov = P.num(p, 'fov', 45);
    this.ortho = P.str(p, 'projection') === 'ortho';
    this.orthoSize = P.num(p, 'orthoSize', 3);
    this.far = P.num(p, 'far', 40);
    this.autoRotate = P.num(p, 'autoRotate', 0);
  }

  toParams(base: ParamValues): ParamValues {
    const r = (x: number) => Math.round(x * 1000) / 1000;
    return {
      ...base,
      target: this.target.map(r),
      distance: r(this.distance),
      yaw: r(((this.yaw + 540) % 360) - 180),
      pitch: r(this.pitch),
    };
  }

  update(dt: number): void {
    if (this.autoRotate !== 0) this.yaw += this.autoRotate * dt;
  }

  orbit(dxDeg: number, dyDeg: number): void {
    this.yaw -= dxDeg;
    this.pitch = clamp(this.pitch + dyDeg, -89, 89);
  }

  zoom(factor: number): void {
    this.distance = clamp(this.distance * factor, 0.01, 200);
    this.orthoSize = clamp(this.orthoSize * factor, 0.1, 100);
  }

  pan(dxNdc: number, dyNdc: number): void {
    const f = this.frame(1);
    const scale = this.ortho ? this.orthoSize * 0.5 : this.distance * f.tanHalfFov;
    this.target = v3.add(this.target, v3.add(v3.scale(f.right, -dxNdc * scale), v3.scale(f.up, -dyNdc * scale)));
  }

  get position(): Vec3 {
    const cy = Math.cos(this.yaw * DEG), sy = Math.sin(this.yaw * DEG);
    const cp = Math.cos(this.pitch * DEG), sp = Math.sin(this.pitch * DEG);
    return [this.target[0] + this.distance * cp * sy, this.target[1] + this.distance * sp, this.target[2] + this.distance * cp * cy];
  }

  frame(aspect: number): CameraFrame {
    const position = this.position;
    const forward = v3.normalize(v3.sub(this.target, position));
    let right = v3.cross(forward, [0, 1, 0]);
    if (v3.length(right) < 1e-6) right = [1, 0, 0];
    right = v3.normalize(right);
    const up = v3.cross(right, forward);
    const near = Math.max(0.005, this.far * 1e-4);
    const view = mat4LookAt(position, v3.add(position, forward), [0, 1, 0]);
    let proj: Mat4;
    const tanHalfFov = Math.tan((this.fov * DEG) / 2);
    if (this.ortho) {
      const h = this.orthoSize / 2;
      proj = mat4Ortho(-h * aspect, h * aspect, -h, h, -this.far, this.far);
      proj[12] += this.lensShift[0];
      proj[13] += this.lensShift[1];
    } else {
      proj = mat4Perspective(this.fov * DEG, aspect, near, this.far);
      proj[8] -= this.lensShift[0];
      proj[9] -= this.lensShift[1];
    }
    return {
      position,
      forward,
      right,
      up,
      view,
      proj,
      viewProj: mat4Multiply(proj, view),
      tanHalfFov,
      aspect,
      ortho: this.ortho,
      orthoHeight: this.orthoSize,
      near: this.ortho ? 0 : near,
      far: this.far,
      lensShift: [...this.lensShift] as [number, number],
    };
  }

  /** World-space ray through an NDC point (for pointer interaction). */
  ray(ndcX: number, ndcY: number, aspect: number): { origin: Vec3; dir: Vec3 } {
    const f = this.frame(aspect);
    const sx = ndcX - this.lensShift[0], sy = ndcY - this.lensShift[1];
    if (f.ortho) {
      const h = this.orthoSize / 2;
      return { origin: v3.add(f.position, v3.add(v3.scale(f.right, sx * h * aspect), v3.scale(f.up, sy * h))), dir: f.forward };
    }
    const d = v3.add(f.forward, v3.add(v3.scale(f.right, sx * f.tanHalfFov * aspect), v3.scale(f.up, sy * f.tanHalfFov)));
    return { origin: f.position, dir: v3.normalize(d) };
  }
}
