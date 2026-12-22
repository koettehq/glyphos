/**
 * Boids (Reynolds 1987) on the CPU with a uniform-grid spatial hash: separation, alignment,
 * cohesion, soft bounds, formations (free / ring / sphere / vee, optionally cycling),
 * predator + pointer threats, ambient currents and SDF obstacle avoidance.
 * Output is packed into RGBA32F textures (position + alive, velocity + kind).
 */
import type { Vec3 } from '../core/math';
import { Rng } from '../core/rng';
import { P, type ParamValues } from '../scene/params';
import { SpatialHash } from './physics';
import type { SimStepContext } from './types';

export const FORMATIONS = ['free', 'ring', 'sphere', 'vee'] as const;

export class Flock {
  readonly n: number;
  readonly pos: Float64Array;
  readonly vel: Float64Array;
  readonly pred: Float64Array = new Float64Array(6); // position, velocity
  private readonly acc: Float64Array;
  private readonly hash: SpatialHash;
  private cycleTimer = 0;
  private cycleIndex = 0;
  private readonly tmp: Vec3 = [0, 0, 0];
  private readonly nbr = new Int32Array(512);

  constructor(params: ParamValues, center: Vec3, seed: number) {
    this.n = Math.round(P.num(params, 'count', 600));
    this.pos = new Float64Array(this.n * 3);
    this.vel = new Float64Array(this.n * 3);
    this.acc = new Float64Array(this.n * 3);
    this.hash = new SpatialHash(this.n, 8192);
    const rng = new Rng(seed);
    const R = P.num(params, 'boundsRadius', 8) * 0.6;
    for (let i = 0; i < this.n; i++) {
      const u = rng.next() * 2 - 1, th = rng.next() * Math.PI * 2, r = R * Math.cbrt(rng.next());
      const s = Math.sqrt(1 - u * u);
      this.pos[i * 3] = center[0] + Math.cos(th) * s * r;
      this.pos[i * 3 + 1] = center[1] + u * r * this.flatten(params);
      this.pos[i * 3 + 2] = center[2] + Math.sin(th) * s * r;
      const a = rng.next() * Math.PI * 2;
      this.vel[i * 3] = Math.cos(a);
      this.vel[i * 3 + 2] = Math.sin(a);
    }
    this.pred.set([center[0] + R * 1.5, center[1], center[2], 0, 0, 0]);
  }

  private flatten(params: ParamValues): number {
    return P.str(params, 'species') === 'fish' ? 0.45 : 0.7;
  }

  get formation(): string {
    return this.currentFormation ?? 'free';
  }
  private currentFormation: string | null = null;

  step(ctx: SimStepContext, params: ParamValues, center: Vec3): void {
    const dt = ctx.dt;
    const n = this.n;
    const pos = this.pos, vel = this.vel, acc = this.acc;
    const perception = P.num(params, 'perception', 1);
    const sepDist = P.num(params, 'separationDist', 0.35);
    const wSep = P.num(params, 'separation', 1.5), wAli = P.num(params, 'alignment', 1), wCoh = P.num(params, 'cohesion', 0.8);
    const audio = 1 + ctx.audio.level * P.num(params, 'audioReact');
    const maxSpeed = P.num(params, 'maxSpeed', 4) * audio;
    const minSpeed = maxSpeed * 0.5;
    const maxForce = P.num(params, 'maxForce', 8);
    const R = P.num(params, 'boundsRadius', 8);
    const flat = this.flatten(params);
    const currentInf = P.num(params, 'currentInfluence');
    const fleeR = P.num(params, 'fleeRadius', 2.5);

    // Formation (optionally cycling through all formations).
    let formation = P.str(params, 'formation', 'free');
    if (P.bool(params, 'formationCycle')) {
      this.cycleTimer += dt;
      if (this.cycleTimer > P.num(params, 'cycleSeconds', 12)) {
        this.cycleTimer = 0;
        this.cycleIndex = (this.cycleIndex + 1) % FORMATIONS.length;
      }
      formation = FORMATIONS[this.cycleIndex];
    }
    this.currentFormation = formation;
    const fStrength = P.num(params, 'formationStrength', 1);

    this.hash.build(pos, n, Math.max(perception, 0.05));
    const p2 = perception * perception, s2 = sepDist * sepDist;
    // Per-boid accumulators live outside the loop so `steer` is allocated once per step.
    let fx = 0, fy = 0, fz = 0, vx = 0, vy = 0, vz = 0;
    // Reynolds steering = desired − current, scaled per rule.
    const steer = (dx: number, dy: number, dz: number, w: number) => {
      const l = Math.hypot(dx, dy, dz);
      if (l < 1e-9) return;
      fx += ((dx / l) * maxSpeed - vx) * w;
      fy += ((dy / l) * maxSpeed - vy) * w;
      fz += ((dz / l) * maxSpeed - vz) * w;
    };
    const predator = P.bool(params, 'predator');
    const pointerThreat = P.bool(params, 'pointerThreat') && ctx.pointer.active;
    const avoid = ctx.world.solids.length > 0 && P.bool(params, 'obstacleAvoid');
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      const px = pos[o], py = pos[o + 1], pz = pos[o + 2];
      let sx = 0, sy = 0, sz = 0, ax = 0, ay = 0, az = 0, cx = 0, cy = 0, cz = 0, cnt = 0;
      const nn = this.hash.gather(px, py, pz, this.nbr);
      for (let k = 0; k < nn; k++) {
        const j = this.nbr[k];
        if (j === i) continue;
        const q = j * 3;
        const dx = px - pos[q], dy = py - pos[q + 1], dz = pz - pos[q + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > p2) continue;
        cnt++;
        ax += vel[q]; ay += vel[q + 1]; az += vel[q + 2];
        cx += pos[q]; cy += pos[q + 1]; cz += pos[q + 2];
        if (d2 < s2 && d2 > 1e-12) {
          const inv = 1 / d2;
          sx += dx * inv; sy += dy * inv; sz += dz * inv;
        }
      }
      fx = 0; fy = 0; fz = 0;
      vx = vel[o]; vy = vel[o + 1]; vz = vel[o + 2];
      if (cnt > 0) {
        steer(sx, sy, sz, wSep);
        steer(ax / cnt, ay / cnt, az / cnt, wAli);
        steer(cx / cnt - px, cy / cnt - py, cz / cnt - pz, wCoh);
      }
      // Soft bounds (ellipsoid, flattened vertically).
      const bx = px - center[0], by = (py - center[1]) / flat, bz = pz - center[2];
      const bd = Math.hypot(bx, by, bz);
      if (bd > R) steer(-bx, -by * flat, -bz, ((bd - R) / R) * 4 + 0.5);
      // Formation targets.
      if (formation !== 'free') {
        let tx = center[0], ty = center[1], tz = center[2];
        if (formation === 'ring') {
          const a = (i / n) * Math.PI * 2 + ctx.t * 0.25;
          tx += Math.cos(a) * R * 0.7;
          tz += Math.sin(a) * R * 0.7;
          ty += Math.sin(a * 3 + ctx.t) * R * 0.08;
        } else if (formation === 'sphere') {
          const l = bd || 1;
          tx = center[0] + (bx / l) * R * 0.55;
          ty = center[1] + (by / l) * R * 0.55 * flat;
          tz = center[2] + (bz / l) * R * 0.55;
        } else {
          // Vee: boid 0 leads a slow circle, others take wing slots behind it.
          const a = ctx.t * 0.2;
          const lx = center[0] + Math.cos(a) * R * 0.6, lz = center[2] + Math.sin(a) * R * 0.6;
          const dirx = -Math.sin(a), dirz = Math.cos(a);
          const rank = Math.floor((i + 1) / 2), side = i % 2 === 0 ? 1 : -1;
          const sp = sepDist * 2.2;
          tx = lx - dirx * rank * sp + dirz * side * rank * sp;
          tz = lz - dirz * rank * sp - dirx * side * rank * sp;
          ty = center[1] + Math.sin(rank * 0.3) * 0.2;
        }
        const dx = tx - px, dy = ty - py, dz = tz - pz;
        const dl = Math.hypot(dx, dy, dz);
        if (dl > 1e-6) steer(dx, dy, dz, fStrength * Math.min(1, dl / 1.5));
      }
      // Threats: predator and the pointer ray.
      if (predator) {
        const dx = px - this.pred[0], dy = py - this.pred[1], dz = pz - this.pred[2];
        const d = Math.hypot(dx, dy, dz);
        if (d < fleeR) steer(dx, dy, dz, 4 * (1 - d / fleeR));
      }
      if (pointerThreat) {
        const po = ctx.pointer.origin, pd = ctx.pointer.dir;
        const rx = px - po[0], ry = py - po[1], rz = pz - po[2];
        const tt = Math.max(0, rx * pd[0] + ry * pd[1] + rz * pd[2]);
        const dx = rx - pd[0] * tt, dy = ry - pd[1] * tt, dz = rz - pd[2] * tt;
        const d = Math.hypot(dx, dy, dz);
        if (d < fleeR) steer(dx, dy, dz, (ctx.pointer.down ? 8 : 4) * (1 - d / fleeR));
      }
      // Obstacles (CPU SDF): steer along the surface normal when the look-ahead point is close.
      if (avoid) {
        const look = 0.4;
        const lx = px + vx * look, ly = py + vy * look, lz = pz + vz * look;
        const d = ctx.world.distance(lx, ly, lz);
        if (d < sepDist * 2) {
          const nrm = ctx.world.normal(lx, ly, lz);
          steer(nrm[0], nrm[1], nrm[2], 6 * (1 - Math.max(d, 0) / (sepDist * 2)));
        }
      }
      // Clamp steering force.
      const fl = Math.hypot(fx, fy, fz);
      if (fl > maxForce) {
        fx *= maxForce / fl; fy *= maxForce / fl; fz *= maxForce / fl;
      }
      // Ambient currents act as drag towards the fluid velocity (fish).
      if (currentInf > 0) {
        const f = ctx.forces.fluidVelocity(px, py, pz, ctx.t, this.tmp);
        fx += (f[0] - vx) * currentInf * 0.5;
        fy += (f[1] - vy) * currentInf * 0.5;
        fz += (f[2] - vz) * currentInf * 0.5;
      }
      acc[o] = fx; acc[o + 1] = fy; acc[o + 2] = fz;
    }
    for (let i = 0; i < n; i++) {
      const o = i * 3;
      let vx = vel[o] + acc[o] * dt, vy = vel[o + 1] + acc[o + 1] * dt, vz = vel[o + 2] + acc[o + 2] * dt;
      const sp = Math.hypot(vx, vy, vz) || 1e-9;
      const cl = Math.min(maxSpeed, Math.max(minSpeed, sp)) / sp;
      vx *= cl; vy *= cl; vz *= cl;
      vel[o] = vx; vel[o + 1] = vy; vel[o + 2] = vz;
      pos[o] += vx * dt; pos[o + 1] += vy * dt; pos[o + 2] += vz * dt;
    }
    // Predator: chases the nearest boid, a bit faster than the flock.
    if (P.bool(params, 'predator') && n > 0) {
      let best = 0, bd = Infinity;
      for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 64))) {
        const d = Math.hypot(pos[i * 3] - this.pred[0], pos[i * 3 + 1] - this.pred[1], pos[i * 3 + 2] - this.pred[2]);
        if (d < bd) { bd = d; best = i; }
      }
      const ps = maxSpeed * P.num(params, 'predatorSpeed', 1.15);
      for (let k = 0; k < 3; k++) {
        const desired = ((pos[best * 3 + k] - this.pred[k]) / (bd || 1)) * ps;
        this.pred[3 + k] += (desired - this.pred[3 + k]) * Math.min(1, dt * 1.5);
        this.pred[k] += this.pred[3 + k] * dt;
      }
    }
  }

  /** Pack into RGBA32F texel data: pos (xyz, alive) and vel (xyz, kind: 0 boid, 1 predator). */
  pack(posOut: Float32Array, velOut: Float32Array, withPredator: boolean): number {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      posOut[i * 4] = this.pos[i * 3];
      posOut[i * 4 + 1] = this.pos[i * 3 + 1];
      posOut[i * 4 + 2] = this.pos[i * 3 + 2];
      posOut[i * 4 + 3] = 1;
      velOut[i * 4] = this.vel[i * 3];
      velOut[i * 4 + 1] = this.vel[i * 3 + 1];
      velOut[i * 4 + 2] = this.vel[i * 3 + 2];
      velOut[i * 4 + 3] = 0;
    }
    if (!withPredator) return n;
    posOut.set([this.pred[0], this.pred[1], this.pred[2], 1], n * 4);
    velOut.set([this.pred[3], this.pred[4], this.pred[5], 1], n * 4);
    return n + 1;
  }
}
