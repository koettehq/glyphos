/**
 * Procedural creatures. Each species owns its simulation state (Verlet chains, IK legs,
 * FK limbs, steering) and writes its body as a list of round cones into a CapsuleBuffer.
 * The renderer turns the same capsules into an SDF solid, surface points, skeleton points or
 * native glyphs: the simulation never depends on the representation.
 */
import { DEG, type Vec3 } from '../core/math';
import { Rng, hashString } from '../core/rng';
import { P, type ParamValues } from '../scene/params';
import {
  VerletChain,
  angleDiff,
  basisFrom,
  fabrik,
  rotateAxis,
  twoBoneIK,
  vadd,
  vcross,
  vdist,
  vdot,
  vlen,
  vlerp,
  vnorm,
  vscale,
  vsub,
} from './physics';
import { CapsuleBuffer, type SimStepContext } from './types';

export const SPECIES = ['jellyfish', 'spider', 'snake', 'alien', 'pendulum', 'robotArm', 'tree', 'network'] as const;
export type Species = (typeof SPECIES)[number];

export interface CreatureHome {
  position: Vec3;
  yaw: number; // radians
  scale: number;
  /** Pointer focus point (set by the simulation system before emit). */
  pointerFocus?: Vec3;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

const keyDown = (keys: ReadonlySet<string>, ...codes: string[]) => codes.some((c) => keys.has(c));

/** Shared steering: wander inside a home radius, follow or flee the pointer, or keyboard. */
class Steering {
  target: Vec3;
  timer = 0;
  constructor(
    private readonly rng: Rng,
    home: Vec3,
  ) {
    this.target = [...home];
  }

  update(ctx: SimStepContext, params: ParamValues, home: CreatureHome, pos: Vec3, flat: boolean, reach: number): Vec3 {
    const control = P.str(params, 'control', 'wander');
    const roam = P.num(params, 'roam', 6) * home.scale;
    this.timer += ctx.dt;
    const pointerPoint = flat ? ctx.pointer.ground : ctx.pointer.focus;
    if (control === 'seekPointer' && ctx.pointer.active && pointerPoint) {
      this.target = [...pointerPoint];
      return this.target;
    }
    if (control === 'fleePointer' && ctx.pointer.active && pointerPoint) {
      const away = vsub(pos, pointerPoint);
      if (flat) away[1] = 0;
      const d = vlen(away);
      if (d < reach * 3) {
        this.target = vadd(pos, vscale(vnorm(away, [1, 0, 0]), reach * 4));
        this.timer = 0;
        return this.target;
      }
    }
    const dx = this.target[0] - pos[0], dz = this.target[2] - pos[2];
    const dy = flat ? 0 : this.target[1] - pos[1];
    if (Math.hypot(dx, dy, dz) < reach * 0.8 || this.timer > 9) {
      const a = this.rng.range(0, Math.PI * 2);
      const r = roam * Math.sqrt(this.rng.next());
      const y = flat ? home.position[1] : home.position[1] + this.rng.range(-0.5, 0.5) * roam * 0.6;
      this.target = [home.position[0] + Math.cos(a) * r, y, home.position[2] + Math.sin(a) * r];
      this.timer = 0;
    }
    return this.target;
  }
}

export interface CreatureSim {
  readonly species: Species;
  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void;
  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome, t: number): void;
  /** Representative position (for camera follow / tests). */
  readonly position: Vec3;
}

export function creatureSeed(objectId: string, sceneSeed: number, variant: number): number {
  return (hashString(objectId) ^ Math.imul(sceneSeed + 1, 2654435761) ^ Math.imul(variant + 7, 40503)) >>> 0;
}

// =========================================================================================
// Jellyfish: pulsing soft bell (spring-driven rim), Verlet tentacles and oral arms in currents
// =========================================================================================

const RIBS = 14;

export class Jellyfish implements CreatureSim {
  readonly species = 'jellyfish' as const;
  position: Vec3;
  private vel: Vec3 = [0, 0, 0];
  private axis: Vec3 = [0, 1, 0];
  private phase: number;
  private c = 0;
  private rim: VerletChain;
  private tentacles: VerletChain[] = [];
  private arms: VerletChain[] = [];
  private readonly steer: Steering;
  private readonly fluid: Vec3 = [0, 0, 0];

  constructor(params: ParamValues, home: CreatureHome, seed: number) {
    const rng = new Rng(seed);
    this.steer = new Steering(rng, home.position);
    this.position = [...home.position];
    this.phase = rng.next();
    const S = home.scale;
    const nt = Math.round(P.num(params, 'c.tentacles', 10));
    const segs = Math.round(P.num(params, 'c.tentacleSegments', 14));
    const tl = P.num(params, 'c.tentacleLength', 2.6) * S;
    this.rim = new VerletChain(RIBS, 0);
    const rad = P.num(params, 'c.bellRadius', 0.8) * S;
    for (let i = 0; i < RIBS; i++) {
      const a = (i / RIBS) * Math.PI * 2;
      this.rim.pos.set([this.position[0] + Math.cos(a) * rad, this.position[1], this.position[2] + Math.sin(a) * rad], i * 3);
    }
    this.rim.prev.set(this.rim.pos);
    for (let k = 0; k < nt; k++) {
      const ch = new VerletChain(segs, tl / (segs - 1));
      ch.layout(this.position, [0, -1, 0]);
      this.tentacles.push(ch);
    }
    const na = Math.round(P.num(params, 'c.oralArms', 4));
    for (let k = 0; k < na; k++) {
      const ch = new VerletChain(8, (tl * 0.38) / 7);
      ch.layout(this.position, [0, -1, 0]);
      this.arms.push(ch);
    }
  }

  private basis(): [Vec3, Vec3] {
    return basisFrom(this.axis);
  }

  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void {
    const dt = ctx.dt;
    const S = home.scale;
    const rate = P.num(params, 'c.pulseRate', 0.6) * (1 + ctx.audio.beat * 0.8 * P.num(params, 'audioReact'));
    this.phase += dt * rate;
    const ph = this.phase - Math.floor(this.phase);
    const cNew = ph < 0.25 ? smooth(ph / 0.25) : 1 - smooth((ph - 0.25) / 0.75);
    const dc = cNew - this.c;
    this.c = cNew;
    const speed = P.num(params, 'speed', 1);

    // Steering: orient the bell towards the target (with an upward bias), jet on contraction.
    const target = this.steer.update(ctx, params, home, this.position, false, 1.2 * S);
    let desired = vnorm(vsub(target, this.position), this.axis);
    if (P.str(params, 'control') === 'keyboard') {
      desired = [...this.axis];
      if (keyDown(ctx.keys, 'KeyA', 'ArrowLeft')) desired = rotateAxis(desired, [0, 0, 1], 0.8);
      if (keyDown(ctx.keys, 'KeyD', 'ArrowRight')) desired = rotateAxis(desired, [0, 0, 1], -0.8);
      if (keyDown(ctx.keys, 'KeyW', 'ArrowUp')) desired = rotateAxis(desired, [1, 0, 0], -0.8);
      if (keyDown(ctx.keys, 'KeyS', 'ArrowDown')) desired = rotateAxis(desired, [1, 0, 0], 0.8);
    }
    desired = vnorm(vadd(desired, [0, 0.25, 0]));
    const turn = P.num(params, 'turnRate', 1) * dt * 0.8;
    this.axis = vnorm(vlerp(this.axis, desired, clamp(turn, 0, 1)));
    // Jet propulsion on contraction, weaker when close to the target (arrive behaviour).
    const arrive = clamp(vdist(target, this.position) / (1.5 * S), 0.25, 1);
    if (dc > 0) this.vel = vadd(this.vel, vscale(this.axis, dc * 1.6 * speed * S * arrive));
    const f = ctx.forces.fluidVelocity(this.position[0], this.position[1], this.position[2], ctx.t, this.fluid);
    const drag = 1.1;
    for (let k = 0; k < 3; k++) {
      this.vel[k] += ((f[k] * 0.6 - this.vel[k]) * drag + ctx.forces.gravity[k] * 0.01) * dt;
      this.position[k] += this.vel[k] * dt;
    }

    // Soft bell rim: springs towards the contracted ring, Verlet inertia gives the wobble.
    const h = P.num(params, 'c.bellHeight', 0.6) * S;
    const rad = P.num(params, 'c.bellRadius', 0.8) * S * (1 - P.num(params, 'c.contraction', 0.3) * this.c);
    const [e1, e2] = this.basis();
    const rimCenter = vsub(this.position, vscale(this.axis, h * 0.35 * (1 + 0.35 * this.c)));
    const stiff = 120 * P.num(params, 'c.stiffness', 0.6) + 20;
    this.rim.integrate(dt, 0.08, (i, x, _v, a) => {
      const ang = (i / RIBS) * Math.PI * 2;
      const tgt = vadd(rimCenter, vadd(vscale(e1, Math.cos(ang) * rad), vscale(e2, Math.sin(ang) * rad)));
      a[0] = (tgt[0] - x[0]) * stiff;
      a[1] = (tgt[1] - x[1]) * stiff;
      a[2] = (tgt[2] - x[2]) * stiff;
    });

    // Tentacles: pinned under the rim, drag towards the fluid velocity, slight sinking.
    // The current is sampled at the root and tip of each chain and interpolated (cost control).
    const tdrag = 2.4;
    const fRoot: Vec3 = [0, 0, 0], fTip: Vec3 = [0, 0, 0];
    let chainLen = 1;
    const tentAccel = (i: number, _x: Vec3, v: Vec3, a: Vec3) => {
      const u = i / chainLen;
      for (let k = 0; k < 3; k++) a[k] = (fRoot[k] + (fTip[k] - fRoot[k]) * u - v[k]) * tdrag + ctx.forces.gravity[k] * 0.04;
    };
    const sampleChain = (ch: VerletChain) => {
      const r = ch.get(0), tip = ch.get(ch.n - 1);
      ctx.forces.fluidVelocity(r[0], r[1], r[2], ctx.t, fRoot);
      ctx.forces.fluidVelocity(tip[0], tip[1], tip[2], ctx.t, fTip);
      chainLen = Math.max(1, ch.n - 1);
    };
    this.tentacles.forEach((ch, k) => {
      const j = Math.floor((k / this.tentacles.length) * RIBS);
      const rp = this.rim.get(j);
      ch.pin(0, vlerp(rp, rimCenter, 0.12));
      sampleChain(ch);
      ch.integrate(dt, 0.01, tentAccel);
      ch.solve(3);
    });
    const under = vsub(this.position, vscale(this.axis, h * 0.2));
    this.arms.forEach((ch, k) => {
      const ang = (k / this.arms.length) * Math.PI * 2;
      ch.pin(0, vadd(under, vadd(vscale(e1, Math.cos(ang) * rad * 0.15), vscale(e2, Math.sin(ang) * rad * 0.15))));
      sampleChain(ch);
      ch.integrate(dt, 0.02, (i, x, v, a) => {
        tentAccel(i, x, v, a);
        const w = Math.sin(ctx.t * 2.2 + i * 0.9 + k) * 1.5;
        a[0] += e1[0] * w;
        a[1] += e1[1] * w;
        a[2] += e1[2] * w;
      });
      ch.solve(3);
    });
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    const h = P.num(params, 'c.bellHeight', 0.6) * S;
    const baseRad = P.num(params, 'c.bellRadius', 0.8) * S;
    const rad = baseRad * (1 - P.num(params, 'c.contraction', 0.3) * this.c);
    const [e1, e2] = this.basis();
    const apex = vadd(this.position, vscale(this.axis, h * 0.55));
    const glow = 0.3 + 0.7 * this.c;
    out.beginGroup();
    for (let i = 0; i < RIBS; i++) {
      const ang = (i / RIBS) * Math.PI * 2;
      const radial = vadd(vscale(e1, Math.cos(ang)), vscale(e2, Math.sin(ang)));
      const mid = vadd(vadd(this.position, vscale(this.axis, h * 0.15)), vscale(radial, rad * 0.82));
      const rim = this.rim.get(i);
      out.push(apex, baseRad * 0.2, mid, baseRad * 0.17, 0.0, glow * 0.3);
      out.push(mid, baseRad * 0.17, rim, baseRad * 0.07, 0.2, glow);
      out.push(rim, baseRad * 0.06, this.rim.get((i + 1) % RIBS), baseRad * 0.06, 0.25, glow);
    }
    out.endGroup();
    const tr = Math.max(0.012, 0.03 * S);
    this.tentacles.forEach((ch) => {
      out.beginGroup();
      for (let i = 0; i < ch.n - 1; i++) {
        const t = i / (ch.n - 1);
        out.push(ch.get(i), tr * (1 - t * 0.6), ch.get(i + 1), tr * (1 - (t + 1 / ch.n) * 0.6), 0.35 + 0.65 * t, 0.15 + 0.6 * t * t);
      }
      out.endGroup();
    });
    const ar = 0.07 * S;
    this.arms.forEach((ch) => {
      out.beginGroup();
      for (let i = 0; i < ch.n - 1; i++) {
        const t = i / (ch.n - 1);
        out.push(ch.get(i), ar * (1 - t * 0.5), ch.get(i + 1), ar * (1 - (t + 0.12) * 0.5), 0.3 + 0.3 * t, 0.2);
      }
      out.endGroup();
    });
  }
}

// =========================================================================================
// Spider: 8 legs, analytic two-bone IK, alternating tetrapod gait, terrain adaptation
// =========================================================================================

const LEG_Z = [0.3, 0.1, -0.08, -0.26];
const LEG_ANGLE = [52, 18, -18, -52];
const GROUP_A = new Set([0, 2, 5, 7]);

interface Leg {
  foot: Vec3;
  from: Vec3;
  to: Vec3;
  t: number;
  stepping: boolean;
  knee: Vec3;
}

export class Spider implements CreatureSim {
  readonly species = 'spider' as const;
  position: Vec3;
  private yaw: number;
  private speed = 0;
  private bodyY: number;
  private pitch = 0;
  private roll = 0;
  private legs: Leg[] = [];
  private readonly steer: Steering;

  constructor(params: ParamValues, home: CreatureHome, seed: number, ctxWorld?: { groundHeight(x: number, z: number): number }) {
    this.steer = new Steering(new Rng(seed), home.position);
    this.position = [...home.position];
    this.yaw = home.yaw;
    const S = home.scale * P.num(params, 'c.size', 1);
    const gy = ctxWorld ? ctxWorld.groundHeight(this.position[0], this.position[2]) : home.position[1];
    this.bodyY = gy + P.num(params, 'c.bodyHeight', 0.55) * S;
    for (let i = 0; i < 8; i++) {
      const f = this.restFoot(i, params, S);
      if (ctxWorld) f[1] = ctxWorld.groundHeight(f[0], f[2]);
      this.legs.push({ foot: f, from: [...f], to: [...f], t: 0, stepping: false, knee: [...f] });
    }
  }

  private frame(): { fwd: Vec3; right: Vec3 } {
    return { fwd: [Math.sin(this.yaw), 0, Math.cos(this.yaw)], right: [Math.cos(this.yaw), 0, -Math.sin(this.yaw)] };
  }

  private hipLocal(i: number, S: number): Vec3 {
    const side = i < 4 ? -1 : 1;
    return [side * 0.16 * S, 0, LEG_Z[i % 4] * S];
  }

  private restFoot(i: number, params: ParamValues, S: number, lead = 0): Vec3 {
    const side = i < 4 ? -1 : 1;
    const a = LEG_ANGLE[i % 4] * DEG;
    const reach = P.num(params, 'c.legLength', 1.4) * S * 0.8;
    const hip = this.hipLocal(i, S);
    const lx = hip[0] + side * Math.cos(a) * reach;
    const lz = hip[2] + Math.sin(a) * reach + lead;
    const { fwd, right } = this.frame();
    return [this.position[0] + right[0] * lx + fwd[0] * lz, this.bodyY, this.position[2] + right[2] * lx + fwd[2] * lz];
  }

  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void {
    const dt = ctx.dt;
    const S = home.scale * P.num(params, 'c.size', 1);
    const maxSpeed = P.num(params, 'speed', 1) * 1.2 * S;
    const turnRate = P.num(params, 'turnRate', 1) * 2.2;
    const { fwd } = this.frame();
    let desiredSpeed = maxSpeed;
    let desiredYaw = this.yaw;
    if (P.str(params, 'control') === 'keyboard') {
      desiredSpeed = keyDown(ctx.keys, 'KeyW', 'ArrowUp') ? maxSpeed : keyDown(ctx.keys, 'KeyS', 'ArrowDown') ? -maxSpeed * 0.5 : 0;
      if (keyDown(ctx.keys, 'KeyA', 'ArrowLeft')) desiredYaw += 1;
      if (keyDown(ctx.keys, 'KeyD', 'ArrowRight')) desiredYaw -= 1;
    } else {
      const target = this.steer.update(ctx, params, home, this.position, true, 0.8 * S);
      desiredYaw = Math.atan2(target[0] - this.position[0], target[2] - this.position[2]);
      const dist = Math.hypot(target[0] - this.position[0], target[2] - this.position[2]);
      desiredSpeed = maxSpeed * clamp(dist / (1.5 * S), 0, 1);
      // Obstacle avoidance: probe left/ahead/right with the CPU SDF and turn towards free space.
      const look = 1.1 * S;
      const probe = (ang: number) => {
        const x = this.position[0] + Math.sin(this.yaw + ang) * look, z = this.position[2] + Math.cos(this.yaw + ang) * look;
        return ctx.world.solids.length ? ctx.world.distance(x, this.bodyY, z) : 1e9;
      };
      const ahead = probe(0);
      if (ahead < 0.6 * S) {
        desiredYaw = this.yaw + (probe(0.7) > probe(-0.7) ? 1.2 : -1.2);
        desiredSpeed *= 0.4;
      }
    }
    this.yaw += clamp(angleDiff(this.yaw, desiredYaw), -turnRate * dt, turnRate * dt);
    // Slow down while turning sharply.
    desiredSpeed *= 1 - Math.min(0.7, Math.abs(angleDiff(this.yaw, desiredYaw)) * 0.5);
    this.speed += (desiredSpeed - this.speed) * Math.min(1, dt * 3);
    this.position[0] += fwd[0] * this.speed * dt;
    this.position[2] += fwd[2] * this.speed * dt;

    // Gait: a leg steps when its planted foot drifts too far from its (predicted) rest spot;
    // groups A/B alternate, so the spider always stands on a tetrapod.
    const stepDur = P.num(params, 'c.stepDuration', 0.18);
    const threshold = P.num(params, 'c.stepThreshold', 0.45) * S;
    const stepH = P.num(params, 'c.stepHeight', 0.25) * S;
    const lead = this.speed * stepDur * 0.9;
    let steppingA = this.legs.some((l, i) => l.stepping && GROUP_A.has(i));
    let steppingB = this.legs.some((l, i) => l.stepping && !GROUP_A.has(i));
    this.legs.forEach((leg, i) => {
      const ideal = this.restFoot(i, params, S, lead);
      ideal[1] = ctx.world.groundHeight(ideal[0], ideal[2], this.bodyY + 3 * S);
      if (leg.stepping) {
        leg.t += dt / stepDur;
        const s = smooth(Math.min(1, leg.t));
        leg.foot = vlerp(leg.from, leg.to, s);
        leg.foot[1] += Math.sin(Math.PI * Math.min(1, leg.t)) * stepH;
        if (leg.t >= 1) {
          leg.stepping = false;
          leg.foot = [...leg.to];
        }
      } else {
        const inA = GROUP_A.has(i);
        const blocked = inA ? steppingB : steppingA;
        if (!blocked && vdist(leg.foot, ideal) > threshold) {
          leg.stepping = true;
          leg.t = 0;
          leg.from = [...leg.foot];
          leg.to = ideal;
          if (inA) steppingA = true;
          else steppingB = true;
        }
      }
    });

    // Body follows the feet: height from the mean foot height, pitch/roll from the foot plane.
    const fy = (idx: number[]) => idx.reduce((a, i) => a + this.legs[i].foot[1], 0) / idx.length;
    const front = fy([0, 1, 4, 5]), back = fy([2, 3, 6, 7]), left = fy([0, 1, 2, 3]), right = fy([4, 5, 6, 7]);
    const ty = (front + back) / 2 + P.num(params, 'c.bodyHeight', 0.55) * S;
    this.bodyY += (ty - this.bodyY) * Math.min(1, dt * 8);
    this.position[1] = this.bodyY;
    this.pitch += (Math.atan2(front - back, 0.56 * S) - this.pitch) * Math.min(1, dt * 6);
    this.roll += (Math.atan2(right - left, 0.9 * S) - this.roll) * Math.min(1, dt * 6);
  }

  /** Body-local → world (yaw, then pitch about right axis, then roll about forward axis). */
  private toWorld(l: Vec3): Vec3 {
    let v: Vec3 = rotateAxis(l, [0, 0, 1], -this.roll);
    v = rotateAxis(v, [1, 0, 0], -this.pitch);
    v = rotateAxis(v, [0, 1, 0], this.yaw);
    return [this.position[0] + v[0], this.bodyY + v[1], this.position[2] + v[2]];
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale * P.num(params, 'c.size', 1);
    const L = P.num(params, 'c.legLength', 1.4) * S;
    out.beginGroup();
    out.push(this.toWorld([0, 0.02 * S, 0.24 * S]), 0.13 * S, this.toWorld([0, 0.03 * S, -0.04 * S]), 0.17 * S, 0.0, 0);
    out.push(this.toWorld([0, 0.08 * S, -0.16 * S]), 0.19 * S, this.toWorld([0, 0.16 * S, -0.55 * S]), 0.29 * S, 0.15, 0);
    out.push(this.toWorld([-0.06 * S, 0.1 * S, 0.32 * S]), 0.035 * S, this.toWorld([-0.06 * S, 0.1 * S, 0.32 * S]), 0.035 * S, 0.05, 1);
    out.push(this.toWorld([0.06 * S, 0.1 * S, 0.32 * S]), 0.035 * S, this.toWorld([0.06 * S, 0.1 * S, 0.32 * S]), 0.035 * S, 0.05, 1);
    out.endGroup();
    const coxa = 0.16 * L, femur = 0.5 * L, tibia = 0.62 * L;
    this.legs.forEach((leg, i) => {
      const hip = this.toWorld(this.hipLocal(i, S));
      const toFoot = vsub(leg.foot, hip);
      const horiz = vnorm([toFoot[0], 0, toFoot[2]], [1, 0, 0]);
      const j1 = vadd(hip, vadd(vscale(horiz, coxa), [0, coxa * 0.4, 0]));
      const pole: Vec3 = vadd([0, 1, 0], vscale(horiz, 0.3));
      const knee = twoBoneIK(j1, leg.foot, femur, tibia, pole);
      leg.knee = knee;
      const t = 0.4 + 0.6 * ((i % 4) / 3);
      out.beginGroup();
      out.push(hip, 0.05 * S, j1, 0.045 * S, t, 0);
      out.push(j1, 0.045 * S, knee, 0.036 * S, t, 0);
      out.push(knee, 0.05 * S, knee, 0.05 * S, t, 0.4);
      out.push(knee, 0.034 * S, leg.foot, 0.012 * S, t, 0);
      out.endGroup();
    });
  }

  /** Foot positions (tests). */
  get feet(): Vec3[] {
    return this.legs.map((l) => [...l.foot] as Vec3);
  }
  get steppingMask(): boolean[] {
    return this.legs.map((l) => l.stepping);
  }
}

// =========================================================================================
// Snake: steered head with lateral undulation; body follows the head's path (follow-the-leader)
// =========================================================================================

export class Snake implements CreatureSim {
  readonly species = 'snake' as const;
  position: Vec3;
  private pts: Float64Array;
  private readonly n: number;
  private heading: number;
  private speed = 0;
  private wavePhase = 0;
  private readonly steer: Steering;

  constructor(params: ParamValues, home: CreatureHome, seed: number, world?: { groundHeight(x: number, z: number): number }) {
    this.steer = new Steering(new Rng(seed), home.position);
    this.n = Math.round(P.num(params, 'c.segments', 48));
    this.pts = new Float64Array(this.n * 3);
    this.heading = home.yaw;
    const spacing = (P.num(params, 'c.length', 7) * home.scale) / (this.n - 1);
    for (let i = 0; i < this.n; i++) {
      const x = home.position[0] - Math.sin(this.heading) * spacing * i;
      const z = home.position[2] - Math.cos(this.heading) * spacing * i;
      this.pts.set([x, world ? world.groundHeight(x, z) : home.position[1], z], i * 3);
    }
    this.position = [this.pts[0], this.pts[1], this.pts[2]];
  }

  private radiusAt(t: number, params: ParamValues, S: number): number {
    const r = P.num(params, 'c.radius', 0.18) * S;
    const taper = P.num(params, 'c.taper', 0.8);
    const head = t < 0.06 ? 0.75 + 0.25 * smooth(t / 0.06) : 1;
    return r * head * (1 - taper * Math.pow(t, 1.6));
  }

  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void {
    const dt = ctx.dt;
    const S = home.scale;
    const maxSpeed = P.num(params, 'speed', 1) * 1.6 * S;
    const turnRate = P.num(params, 'turnRate', 1) * 1.6;
    let desiredYaw = this.heading;
    let desiredSpeed = maxSpeed;
    const head: Vec3 = [this.pts[0], this.pts[1], this.pts[2]];
    if (P.str(params, 'control') === 'keyboard') {
      desiredSpeed = keyDown(ctx.keys, 'KeyW', 'ArrowUp') ? maxSpeed : 0;
      if (keyDown(ctx.keys, 'KeyA', 'ArrowLeft')) desiredYaw += 1;
      if (keyDown(ctx.keys, 'KeyD', 'ArrowRight')) desiredYaw -= 1;
    } else {
      const target = this.steer.update(ctx, params, home, head, true, 1.0 * S);
      desiredYaw = Math.atan2(target[0] - head[0], target[2] - head[2]);
      const look = 1.2 * S;
      if (ctx.world.solids.length) {
        const probe = (a: number) => ctx.world.distance(head[0] + Math.sin(this.heading + a) * look, head[1], head[2] + Math.cos(this.heading + a) * look);
        if (probe(0) < 0.5 * S) desiredYaw = this.heading + (probe(0.8) > probe(-0.8) ? 1.4 : -1.4);
      }
    }
    this.heading += clamp(angleDiff(this.heading, desiredYaw), -turnRate * dt, turnRate * dt);
    this.speed += (desiredSpeed - this.speed) * Math.min(1, dt * 2);
    // Lateral undulation: the head's direction oscillates; the body replays the head's path, so
    // the wave propagates tail-wards at the crawling speed.
    this.wavePhase += dt * P.num(params, 'c.waveFreq', 1.2) * Math.PI * 2 * clamp(this.speed / Math.max(maxSpeed, 1e-3), 0.2, 1);
    const wave = P.num(params, 'c.waveAmp', 0.6) * Math.sin(this.wavePhase);
    const dir = this.heading + wave;
    const p = this.pts;
    p[0] += Math.sin(dir) * this.speed * dt;
    p[2] += Math.cos(dir) * this.speed * dt;
    const spacing = (P.num(params, 'c.length', 7) * S) / (this.n - 1);
    const r0 = this.radiusAt(0, params, S);
    p[1] += (ctx.world.groundHeight(p[0], p[2], p[1] + 2 * S) + r0 - p[1]) * Math.min(1, dt * 12);
    for (let i = 1; i < this.n; i++) {
      const a = (i - 1) * 3, b = i * 3;
      let dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2];
      const d = Math.hypot(dx, dy, dz) || 1e-9;
      dx /= d; dy /= d; dz /= d;
      p[b] = p[a] + dx * spacing;
      p[b + 1] = p[a + 1] + dy * spacing;
      p[b + 2] = p[a + 2] + dz * spacing;
      const ri = this.radiusAt(i / (this.n - 1), params, S);
      const gy = ctx.world.groundHeight(p[b], p[b + 2], p[b + 1] + 2 * S) + ri;
      p[b + 1] += (gy - p[b + 1]) * 0.5;
      // Collision: push out of solid obstacles.
      if (ctx.world.solids.length) {
        const dist = ctx.world.distance(p[b], p[b + 1], p[b + 2]);
        if (dist < ri * 0.9) {
          const nrm = ctx.world.normal(p[b], p[b + 1], p[b + 2]);
          p[b] += nrm[0] * (ri - dist);
          p[b + 1] += nrm[1] * (ri - dist);
          p[b + 2] += nrm[2] * (ri - dist);
        }
      }
    }
    this.position = [p[0], p[1], p[2]];
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    const p = this.pts;
    const get = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
    const head = get(0), neck = get(1);
    const fwd = vnorm(vsub(head, neck), [0, 0, 1]);
    const r0 = this.radiusAt(0.06, params, S);
    const side = vnorm(vcross([0, 1, 0], fwd), [1, 0, 0]);
    out.beginGroup();
    out.push(head, r0 * 1.05, vadd(head, vscale(fwd, r0 * 1.6)), r0 * 0.55, 0, 0);
    out.push(vadd(vadd(head, vscale(fwd, r0 * 0.8)), vadd(vscale(side, r0 * 0.55), [0, r0 * 0.5, 0])), r0 * 0.2, vadd(vadd(head, vscale(fwd, r0 * 0.8)), vadd(vscale(side, r0 * 0.55), [0, r0 * 0.5, 0])), r0 * 0.2, 0, 1);
    out.push(vadd(vadd(head, vscale(fwd, r0 * 0.8)), vadd(vscale(side, -r0 * 0.55), [0, r0 * 0.5, 0])), r0 * 0.2, vadd(vadd(head, vscale(fwd, r0 * 0.8)), vadd(vscale(side, -r0 * 0.55), [0, r0 * 0.5, 0])), r0 * 0.2, 0, 1);
    for (let i = 0; i < this.n - 1; i++) {
      if (i > 0 && i % 8 === 0) {
        out.endGroup();
        out.beginGroup();
      }
      const t0 = i / (this.n - 1), t1 = (i + 1) / (this.n - 1);
      out.push(get(i), this.radiusAt(t0, params, S), get(i + 1), this.radiusAt(t1, params, S), t0, 0);
    }
    out.endGroup();
  }

  /** Body spine (tests). */
  get spine(): Float64Array {
    return this.pts;
  }
}

// =========================================================================================
// Alien organism: seeded anatomy, FK limbs with travelling waves, branching, growth cycles,
// pulsing morphing core, and FABRIK limbs that reach for the pointer.
// =========================================================================================

interface Limb {
  dir: Vec3;
  bend: Vec3;
  segs: number;
  len: number;
  thick: number;
  phase: number;
  freq: number;
  amp: number;
  curl: number;
  branchAt: number;
  branch: Limb | null;
  reach: number; // 0..1 IK blend
}

export class Alien implements CreatureSim {
  readonly species = 'alien' as const;
  position: Vec3;
  private vel: Vec3 = [0, 0, 0];
  private limbs: Limb[] = [];
  private lobes: { off: Vec3; r: number; ph: number }[] = [];
  private readonly steer: Steering;
  private reachLimb = -1;

  constructor(params: ParamValues, home: CreatureHome, seed: number) {
    const rng = new Rng(seed);
    this.steer = new Steering(rng, home.position);
    this.position = [...home.position];
    const n = Math.round(P.num(params, 'c.limbs', 6));
    const branching = Math.round(P.num(params, 'c.branching', 1));
    const segs = Math.round(P.num(params, 'c.limbSegments', 8));
    const golden = Math.PI * (3 - Math.sqrt(5));
    const make = (dir: Vec3, s: number, len: number, thick: number, depth: number): Limb => {
      const bend = vnorm(vcross(dir, basisFrom(dir)[rng.int(0, 1)]));
      return {
        dir,
        bend,
        segs: s,
        len: len * rng.range(0.75, 1.25),
        thick: thick * rng.range(0.8, 1.2),
        phase: rng.range(0, Math.PI * 2),
        freq: rng.range(0.6, 1.6),
        amp: rng.range(0.15, 0.45),
        curl: rng.range(-0.25, 0.35),
        branchAt: depth < branching ? rng.int(Math.floor(s * 0.35), Math.max(1, Math.floor(s * 0.7))) : -1,
        branch: null,
        reach: 0,
      };
    };
    for (let i = 0; i < n; i++) {
      const y = 1 - ((i + 0.5) / n) * 2;
      const r = Math.sqrt(1 - y * y);
      const th = golden * i + rng.range(-0.3, 0.3);
      const dir = vnorm([Math.cos(th) * r, y * 0.8 - 0.25, Math.sin(th) * r]);
      const limb = make(dir, segs, P.num(params, 'c.limbLength', 1.6), 0.11, 0);
      if (limb.branchAt >= 0) limb.branch = make(vnorm(vadd(dir, vscale(limb.bend, 0.8))), Math.max(3, Math.floor(segs * 0.55)), limb.len * 0.55, 0.07, 1);
      this.limbs.push(limb);
    }
    const nl = rng.int(2, 4);
    for (let i = 0; i < nl; i++) this.lobes.push({ off: [rng.range(-0.35, 0.35), rng.range(-0.25, 0.3), rng.range(-0.35, 0.35)], r: rng.range(0.6, 1), ph: rng.range(0, 6.28) });
  }

  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void {
    const dt = ctx.dt;
    const S = home.scale;
    const target = this.steer.update(ctx, params, home, this.position, false, 1.5 * S);
    const speed = P.num(params, 'speed', 1) * 0.5 * S;
    const desired = vscale(vnorm(vsub(target, this.position), [0, 0, 0]), speed);
    for (let k = 0; k < 3; k++) {
      this.vel[k] += (desired[k] - this.vel[k]) * Math.min(1, dt * 0.8);
      this.position[k] += this.vel[k] * dt;
    }
    // Pick the limb whose tip direction points most towards the pointer, if within reach.
    this.reachLimb = -1;
    const pp = ctx.pointer.focus;
    const reach = P.num(params, 'c.limbLength', 1.6) * S * 1.6;
    if (ctx.pointer.active && vdist(pp, this.position) < reach) {
      const to = vnorm(vsub(pp, this.position));
      let best = -2;
      this.limbs.forEach((l, i) => {
        const d = vdot(l.dir, to);
        if (d > best) {
          best = d;
          this.reachLimb = i;
        }
      });
    }
    this.limbs.forEach((l, i) => {
      const want = i === this.reachLimb ? 1 : 0;
      l.reach += (want - l.reach) * Math.min(1, dt * 3);
    });
  }

  private limbJoints(l: Limb, root: Vec3, t: number, growth: number, S: number): Vec3[] {
    const joints: Vec3[] = [root];
    let d = l.dir;
    const segLen = (l.len * S * growth) / l.segs;
    for (let s = 0; s < l.segs; s++) {
      const ang = l.curl + l.amp * Math.sin(t * l.freq * Math.PI * 2 - s * 0.55 + l.phase);
      d = vnorm(rotateAxis(d, l.bend, ang / Math.max(1, l.segs * 0.35)));
      joints.push(vadd(joints[s], vscale(d, segLen)));
    }
    return joints;
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome, t: number): void {
    const S = home.scale;
    const gr = P.num(params, 'c.growthRate', 0.1);
    const growth = gr > 0 ? 0.6 + 0.4 * (0.5 - 0.5 * Math.cos(t * gr * Math.PI * 2)) : 1;
    const pulse = P.num(params, 'c.pulse', 0.3);
    const coreR = P.num(params, 'c.coreRadius', 0.6) * S;
    out.beginGroup();
    this.lobes.forEach((lb, i) => {
      const k = 1 + pulse * 0.25 * Math.sin(t * 2.4 + lb.ph);
      const a = vadd(this.position, vscale(lb.off, coreR * (1 + 0.3 * Math.sin(t * 0.37 + i))));
      const b = vadd(this.position, vscale(lb.off, -coreR * 0.4));
      out.push(a, coreR * lb.r * 0.75 * k, b, coreR * lb.r * 0.6 * k, 0, 0.2 + pulse * 0.5 * (0.5 + 0.5 * Math.sin(t * 2.4 + lb.ph)));
    });
    out.endGroup();
    this.limbs.forEach((l, li) => {
      const root = vadd(this.position, vscale(l.dir, coreR * 0.75));
      let joints = this.limbJoints(l, root, t, growth, S);
      if (l.reach > 0.01) {
        // Blend FK pose with a FABRIK solution reaching the pointer.
        const ik = joints.map((j) => [...j] as Vec3);
        const lengths = Array.from({ length: l.segs }, () => (l.len * S * growth) / l.segs);
        fabrik(ik, lengths, home.pointerFocus ?? root, 8);
        joints = joints.map((j, i) => vlerp(j, ik[i], l.reach));
      }
      out.beginGroup();
      for (let s = 0; s < l.segs; s++) {
        const tt = s / l.segs;
        const r0 = l.thick * S * (1 - tt * 0.8) * (0.85 + 0.15 * growth);
        const r1 = l.thick * S * (1 - (tt + 1 / l.segs) * 0.8) * (0.85 + 0.15 * growth);
        out.push(joints[s], r0, joints[s + 1], r1, 0.2 + 0.8 * tt, li === this.reachLimb ? 0.6 * l.reach : 0.15 * tt);
      }
      out.endGroup();
      if (l.branch && l.branchAt >= 0) {
        const bj = this.limbJoints(l.branch, joints[l.branchAt], t + 0.7, growth, S);
        out.beginGroup();
        for (let s = 0; s < l.branch.segs; s++) {
          const tt = s / l.branch.segs;
          out.push(bj[s], l.branch.thick * S * (1 - tt * 0.8), bj[s + 1], l.branch.thick * S * (1 - (tt + 1 / l.branch.segs) * 0.8), 0.5 + 0.5 * tt, 0.25 * tt);
        }
        out.endGroup();
      }
    });
  }
}

// =========================================================================================
// Double pendulum (physically motivated): Lagrangian equations of motion, RK4 integration.
// =========================================================================================

export class DoublePendulum implements CreatureSim {
  readonly species = 'pendulum' as const;
  position: Vec3;
  /** State [θ1, θ2, ω1, ω2]. */
  readonly state: number[];

  constructor(params: ParamValues, home: CreatureHome) {
    this.position = [...home.position];
    this.state = [P.num(params, 'c.angle1', 120) * DEG, P.num(params, 'c.angle2', -20) * DEG, 0, 0];
  }

  private params(params: ParamValues, g: number) {
    return { l1: P.num(params, 'c.length1', 1.2), l2: P.num(params, 'c.length2', 1), m1: P.num(params, 'c.mass1', 1), m2: P.num(params, 'c.mass2', 1), g, damping: P.num(params, 'c.damping') };
  }

  static derivs(s: number[], k: { l1: number; l2: number; m1: number; m2: number; g: number; damping: number }): number[] {
    const [t1, t2, w1, w2] = s;
    const { l1, l2, m1, m2, g } = k;
    const d = t1 - t2;
    const den = 2 * m1 + m2 - m2 * Math.cos(2 * t1 - 2 * t2);
    const a1 = (-g * (2 * m1 + m2) * Math.sin(t1) - m2 * g * Math.sin(t1 - 2 * t2) - 2 * Math.sin(d) * m2 * (w2 * w2 * l2 + w1 * w1 * l1 * Math.cos(d))) / (l1 * den);
    const a2 = (2 * Math.sin(d) * (w1 * w1 * l1 * (m1 + m2) + g * (m1 + m2) * Math.cos(t1) + w2 * w2 * l2 * m2 * Math.cos(d))) / (l2 * den);
    return [w1, w2, a1 - k.damping * w1, a2 - k.damping * w2];
  }

  /** Total mechanical energy (for tests / diagnostics). */
  static energy(s: number[], k: { l1: number; l2: number; m1: number; m2: number; g: number }): number {
    const [t1, t2, w1, w2] = s;
    const { l1, l2, m1, m2, g } = k;
    const T = 0.5 * m1 * l1 * l1 * w1 * w1 + 0.5 * m2 * (l1 * l1 * w1 * w1 + l2 * l2 * w2 * w2 + 2 * l1 * l2 * w1 * w2 * Math.cos(t1 - t2));
    const V = -(m1 + m2) * g * l1 * Math.cos(t1) - m2 * g * l2 * Math.cos(t2);
    return T + V;
  }

  step(ctx: SimStepContext, params: ParamValues): void {
    const k = this.params(params, Math.hypot(...ctx.forces.gravity) || 9.81);
    const h = ctx.dt;
    const s = this.state;
    const add = (a: number[], b: number[], f: number) => a.map((x, i) => x + b[i] * f);
    const k1 = DoublePendulum.derivs(s, k);
    const k2 = DoublePendulum.derivs(add(s, k1, h / 2), k);
    const k3 = DoublePendulum.derivs(add(s, k2, h / 2), k);
    const k4 = DoublePendulum.derivs(add(s, k3, h), k);
    for (let i = 0; i < 4; i++) s[i] += (h / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    const l1 = P.num(params, 'c.length1', 1.2) * S, l2 = P.num(params, 'c.length2', 1) * S;
    const [t1, t2] = this.state;
    const p0 = home.position;
    const p1: Vec3 = [p0[0] + l1 * Math.sin(t1), p0[1] - l1 * Math.cos(t1), p0[2]];
    const p2: Vec3 = [p1[0] + l2 * Math.sin(t2), p1[1] - l2 * Math.cos(t2), p1[2]];
    const r1 = 0.1 * S * Math.cbrt(P.num(params, 'c.mass1', 1)), r2 = 0.1 * S * Math.cbrt(P.num(params, 'c.mass2', 1));
    out.beginGroup();
    out.push([p0[0], p0[1] + 0.05 * S, p0[2] - 0.3 * S], 0.05 * S, [p0[0], p0[1] + 0.05 * S, p0[2] + 0.3 * S], 0.05 * S, 0, 0);
    out.push(p0, 0.025 * S, p1, 0.025 * S, 0.3, 0);
    out.push(p1, r1, p1, r1, 0.5, 0.3);
    out.push(p1, 0.02 * S, p2, 0.02 * S, 0.7, 0);
    out.push(p2, r2, p2, r2, 1, 1);
    out.endGroup();
    this.position = p2;
  }
}

// =========================================================================================
// Robotic arm: turntable + 3-link arm solved with FABRIK in the arm plane, gripper.
// =========================================================================================

export class RobotArm implements CreatureSim {
  readonly species = 'robotArm' as const;
  position: Vec3;
  private target: Vec3;
  private tv: Vec3 = [0, 0, 0];
  private joints: Vec3[] = [];
  private readonly steer: Steering;
  private grip = 0;

  constructor(params: ParamValues, home: CreatureHome, seed: number) {
    this.steer = new Steering(new Rng(seed), home.position);
    this.position = [...home.position];
    const L = P.num(params, 'c.reach', 2.4) * home.scale;
    this.target = [home.position[0] + L * 0.6, home.position[1] + L * 0.3, home.position[2]];
  }

  step(ctx: SimStepContext, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    const L = P.num(params, 'c.reach', 2.4) * S;
    let goal: Vec3;
    const control = P.str(params, 'control', 'wander');
    if ((control === 'seekPointer' || control === 'fleePointer') && ctx.pointer.active && ctx.pointer.ground) goal = vadd(ctx.pointer.ground, [0, 0.15 * S, 0]);
    else if (control === 'seekPointer' && ctx.pointer.active) goal = ctx.pointer.focus;
    else {
      const w = this.steer.update(ctx, { ...params, roam: Math.min(P.num(params, 'roam', 2), L * 0.9 / Math.max(S, 1e-3)) }, home, this.target, false, 0.3 * S);
      goal = [w[0], Math.max(home.position[1] + 0.2 * S, w[1]), w[2]];
    }
    // Critically damped spring towards the goal (smooth servo motion).
    const k = 30 * P.num(params, 'speed', 1);
    const c = 2 * Math.sqrt(k);
    for (let i = 0; i < 3; i++) {
      this.tv[i] += ((goal[i] - this.target[i]) * k - this.tv[i] * c) * ctx.dt;
      this.target[i] += this.tv[i] * ctx.dt;
    }
    const near = vdist(goal, this.target) < 0.15 * S;
    this.grip += ((near ? 1 : 0) - this.grip) * Math.min(1, ctx.dt * 4);
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    const L = P.num(params, 'c.reach', 2.4) * S;
    const base = home.position;
    const shoulder: Vec3 = [base[0], base[1] + 0.45 * S, base[2]];
    const lengths = [L * 0.42, L * 0.38, L * 0.2];
    const yaw = Math.atan2(this.target[0] - base[0], this.target[2] - base[2]);
    if (!this.joints.length) this.joints = [shoulder, vadd(shoulder, [0, lengths[0], 0]), vadd(shoulder, [0, lengths[0] + lengths[1], 0]), vadd(shoulder, [0, L, 0])];
    // Warm start from last pose (temporal coherence), elbow kept above the shoulder plane.
    const joints = this.joints.map((j) => [...j] as Vec3);
    joints[0] = shoulder;
    joints[1] = vadd(joints[1], [0, 0.05 * S, 0]);
    fabrik(joints, lengths, this.target, 16, 1e-4);
    this.joints = joints;
    const fwd: Vec3 = [Math.sin(yaw), 0, Math.cos(yaw)];
    const side = vnorm(vcross([0, 1, 0], fwd), [1, 0, 0]);
    out.beginGroup();
    out.push([base[0], base[1], base[2]], 0.42 * S, [base[0], base[1] + 0.12 * S, base[2]], 0.38 * S, 0, 0);
    out.push([base[0], base[1] + 0.12 * S, base[2]], 0.22 * S, shoulder, 0.18 * S, 0.1, 0);
    out.endGroup();
    out.beginGroup();
    const radii = [0.13, 0.1, 0.07];
    for (let i = 0; i < 3; i++) {
      out.push(joints[i], radii[i] * S * 1.25, joints[i], radii[i] * S * 1.25, 0.2 + i * 0.25, i === 2 ? 0.2 : 0.05);
      out.push(joints[i], radii[i] * S, joints[i + 1], radii[i] * S * 0.85, 0.3 + i * 0.25, 0);
    }
    const tip = joints[3];
    const dir = vnorm(vsub(joints[3], joints[2]));
    const open = (1 - this.grip) * 0.12 * S + 0.03 * S;
    for (const sgn of [1, -1]) {
      const a = vadd(tip, vscale(side, sgn * open));
      out.push(a, 0.025 * S, vadd(a, vscale(dir, 0.22 * S)), 0.02 * S, 1, 0.6);
    }
    out.endGroup();
    this.position = tip;
  }
}

// =========================================================================================
// L-system forest: turtle-interpreted bracketed L-system, FK wind sway per branch depth.
// =========================================================================================

interface Branch {
  parent: number;
  dir: Vec3;
  len: number;
  r0: number;
  r1: number;
  depth: number;
  phase: number;
  tree: number;
}

export class Forest implements CreatureSim {
  readonly species = 'tree' as const;
  position: Vec3;
  private branches: Branch[] = [];
  private roots: Vec3[] = [];
  /** L-system generations actually expanded (may be fewer than requested to fit the budget). */
  generations = 0;

  constructor(params: ParamValues, home: CreatureHome, seed: number, world?: { groundHeight(x: number, z: number): number }) {
    const rng = new Rng(seed);
    this.position = [...home.position];
    const S = home.scale;
    const trees = Math.round(P.num(params, 'c.trees', 7));
    const iters = Math.round(P.num(params, 'c.iterations', 3));
    const angle = P.num(params, 'c.branchAngle', 26) * DEG;
    const roam = P.num(params, 'roam', 6) * S;
    // Axiom X; X → F[+X][-X][^X][&X]FX-ish with randomized roll; F → FF.
    const expand = (s: string) =>
      s.replace(/[XF]/g, (c) => (c === 'F' ? 'FF' : rng.next() < 0.5 ? 'F[+X][-X]R[^X]FX' : 'F[&X]R[+X][-X]X'));
    // Expand, but keep the deepest generation whose segment count fits the per-tree budget.
    const perTree = Math.floor(380 / Math.max(1, trees));
    let str = 'X';
    let usedIters = 0;
    for (let i = 0; i < iters; i++) {
      const next = expand(str);
      if ((next.match(/F/g)?.length ?? 0) > perTree) break;
      str = next;
      usedIters = i + 1;
    }
    this.generations = usedIters;
    for (let t = 0; t < trees; t++) {
      const a = (t / Math.max(1, trees)) * Math.PI * 2 + rng.range(-0.4, 0.4);
      const r = t === 0 ? 0 : roam * Math.sqrt(rng.range(0.15, 1));
      const x = home.position[0] + Math.cos(a) * r, z = home.position[2] + Math.sin(a) * r;
      this.roots.push([x, world ? world.groundHeight(x, z) : home.position[1], z]);
      const size = S * rng.range(0.7, 1.25) * P.num(params, 'c.height', 1);
      const seg = (size * 2.4) / Math.pow(2, usedIters + 1);
      const treeStart = this.branches.length;
      // Turtle: heading + two orthogonal axes; stack for brackets.
      let H: Vec3 = [0, 1, 0], Lx: Vec3 = [1, 0, 0];
      let cur = -1, depth = 0;
      const stack: { H: Vec3; Lx: Vec3; cur: number; depth: number }[] = [];
      for (const ch of str) {
        if (this.branches.length - treeStart >= perTree) break;
        if (ch === 'F') {
          const thick = Math.max(0.012, 0.07 * size * Math.pow(0.72, depth));
          this.branches.push({ parent: cur, dir: H, len: seg * rng.range(0.85, 1.15), r0: thick, r1: thick * 0.86, depth, phase: rng.range(0, 6.28), tree: t });
          cur = this.branches.length - 1;
        } else if (ch === '+' || ch === '-') {
          H = vnorm(rotateAxis(H, Lx, (ch === '+' ? 1 : -1) * angle * rng.range(0.8, 1.2)));
        } else if (ch === '^' || ch === '&') {
          const U = vnorm(vcross(H, Lx));
          H = vnorm(rotateAxis(H, U, (ch === '^' ? 1 : -1) * angle * rng.range(0.8, 1.2)));
        } else if (ch === 'R') {
          Lx = vnorm(rotateAxis(Lx, H, rng.range(1.5, 2.6)));
        } else if (ch === '[') {
          stack.push({ H, Lx, cur, depth });
          depth++;
        } else if (ch === ']') {
          const s2 = stack.pop();
          if (s2) ({ H, Lx, cur, depth } = s2);
        }
      }
    }
  }

  step(): void {
    /* Static structure: sway is evaluated in emit as a pure function of time (FK). */
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome, t: number): void {
    const wind = P.num(params, 'c.sway', 0.4);
    const pos: Vec3[] = [];
    const ends: Vec3[] = [];
    let tree = -1;
    for (let i = 0; i < this.branches.length; i++) {
      const b = this.branches[i];
      if (b.tree !== tree) {
        if (tree >= 0) out.endGroup();
        out.beginGroup();
        tree = b.tree;
      }
      const start = b.parent >= 0 ? ends[b.parent] : this.roots[b.tree];
      // Sway grows with depth; axis perpendicular to the wind direction (x).
      const sway = wind * (0.02 + b.depth * 0.035) * Math.sin(t * (1.1 + b.depth * 0.25) + b.phase);
      const d = vnorm(rotateAxis(b.dir, [0, 0, 1], sway));
      const end = vadd(start, vscale(d, b.len));
      pos.push(start);
      ends.push(end);
      if (out.count < out.maxSeg) out.push(start, b.r0, end, b.r1, Math.min(1, b.depth / 5), b.depth >= 4 ? 0.3 : 0);
    }
    if (tree >= 0) out.endGroup();
    void home;
  }
}

// =========================================================================================
// Neural network: layered graph, activations propagate as pulses along weighted edges.
// =========================================================================================

export class NeuralNet implements CreatureSim {
  readonly species = 'network' as const;
  position: Vec3;
  private nodes: { p: Vec3; layer: number; act: number }[] = [];
  private edges: { a: number; b: number; w: number }[] = [];
  private pulse = 0;

  constructor(params: ParamValues, home: CreatureHome, seed: number) {
    const rng = new Rng(seed);
    this.position = [...home.position];
    const layers = Math.round(P.num(params, 'c.layers', 5));
    const width = Math.round(P.num(params, 'c.width', 6));
    const S = home.scale;
    for (let l = 0; l < layers; l++) {
      for (let k = 0; k < width; k++) {
        const a = (k / width) * Math.PI * 2 + l * 0.4;
        const r = 1.1 * S * (0.6 + 0.4 * Math.sin(l * 1.3));
        this.nodes.push({ p: [home.position[0] + (l - (layers - 1) / 2) * 1.1 * S, home.position[1] + Math.sin(a) * r, home.position[2] + Math.cos(a) * r], layer: l, act: 0 });
      }
    }
    for (let l = 0; l < layers - 1; l++) {
      for (let i = 0; i < width; i++) {
        for (let j = 0; j < width; j++) {
          if (rng.next() < P.num(params, 'c.density', 0.55)) this.edges.push({ a: l * width + i, b: (l + 1) * width + j, w: rng.range(-1, 1) });
        }
      }
    }
  }

  step(ctx: SimStepContext, params: ParamValues): void {
    const rate = P.num(params, 'c.rate', 1.2) * (1 + ctx.audio.beat * P.num(params, 'audioReact'));
    this.pulse += ctx.dt * rate;
    const layers = Math.round(P.num(params, 'c.layers', 5));
    // Input layer: oscillating stimuli (+ pointer proximity); hidden layers: tanh of weighted sums.
    for (const n of this.nodes) {
      if (n.layer !== 0) continue;
      let input = Math.sin(this.pulse * 2.1 + n.p[1] * 2 + n.p[2] * 3);
      if (ctx.pointer.active) input += Math.max(0, 1 - vdist(n.p, ctx.pointer.focus) / 1.5) * 2;
      n.act = Math.tanh(input);
    }
    for (let l = 1; l < layers; l++) {
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        if (n.layer !== l) continue;
        let sum = 0;
        for (const e of this.edges) if (e.b === i) sum += this.nodes[e.a].act * e.w;
        n.act += (Math.tanh(sum) - n.act) * Math.min(1, ctx.dt * 6);
      }
    }
  }

  emit(out: CapsuleBuffer, params: ParamValues, home: CreatureHome): void {
    const S = home.scale;
    out.beginGroup();
    for (const n of this.nodes) out.push(n.p, 0.09 * S * (1 + Math.abs(n.act) * 0.4), n.p, 0.09 * S, n.layer / 5, Math.abs(n.act));
    out.endGroup();
    let k = 0;
    out.beginGroup();
    for (const e of this.edges) {
      if (++k % 24 === 0) {
        out.endGroup();
        out.beginGroup();
      }
      const a = this.nodes[e.a], b = this.nodes[e.b];
      // Signal travels along the edge: glow peaks where the pulse front is.
      const front = this.pulse - Math.floor(this.pulse);
      const sig = Math.abs(a.act * e.w);
      out.push(a.p, 0.012 * S, b.p, 0.012 * S, 0.5 + 0.5 * e.w, sig * (0.4 + 0.6 * Math.max(0, 1 - Math.abs(front - 0.5) * 3)));
    }
    out.endGroup();
    void params;
  }
}

export function createCreature(
  species: string,
  params: ParamValues,
  home: CreatureHome,
  seed: number,
  world?: { groundHeight(x: number, z: number): number },
): CreatureSim {
  switch (species) {
    case 'spider':
      return new Spider(params, home, seed, world);
    case 'snake':
      return new Snake(params, home, seed, world);
    case 'alien':
      return new Alien(params, home, seed);
    case 'pendulum':
      return new DoublePendulum(params, home);
    case 'robotArm':
      return new RobotArm(params, home, seed);
    case 'tree':
      return new Forest(params, home, seed, world);
    case 'network':
      return new NeuralNet(params, home, seed);
    default:
      return new Jellyfish(params, home, seed);
  }
}
