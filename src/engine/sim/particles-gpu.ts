/**
 * Stateful GPU particle system. State lives in two ping-pong render targets with two RGBA32F
 * attachments each: (position, life) and (velocity, seed). One fullscreen pass per fixed
 * simulation step integrates forces — gravity, drag towards the ambient fluid (wind + curl
 * currents), curl-noise turbulence, vortex, attraction, pointer — and resolves collisions
 * against the same SDF scene the raymarcher renders. Nothing is read back to the CPU.
 */
import { FULLSCREEN_VS, type Gpu, type RenderTarget } from '../gpu/context';
import { GLSL_HASH, GLSL_NOISE } from '../gpu/glsl-common';
import { mat4Invert, type Mat4, type Vec3 } from '../core/math';
import { P, type ParamValues } from '../scene/params';
import type { ObjectRuntime } from '../scene/runtime';
import { compileSdfScene, type CompiledSdf } from '../geometry/sdf-compiler';
import { uploadSdfUniforms, type CapsuleSetGpu } from '../render/sdf-uniforms';
import type { ForceField, PointerInfo, AudioLevels } from './types';

const SHAPES: Record<string, number> = { point: 0, sphere: 1, box: 2, disk: 3, ring: 4 };

export function particleUpdateFragment(sdf: CompiledSdf | null): string {
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform sampler2D uPos, uVel;
uniform int uWidth, uCount, uInit, uEmitting, uShape, uCollide, uKillOnHit, uBurst;
uniform uint uStep;
uniform float uDt, uTime;
uniform vec3 uSeedV;
uniform mat4 uEmitter;
uniform vec3 uEmitterPos, uEmitterAxis, uDir;
uniform float uEmitSize, uLifetime, uLifeVar, uSpeed, uSpread;
uniform vec3 uGravity, uWind;
uniform float uDrag, uTurb, uTurbFreq, uTurbSpeed, uVortex, uVortexRadius, uAttract, uAudio;
uniform vec4 uCurrent; // strength, scale, speed, multiplier
uniform vec3 uCurrentBias;
uniform vec3 uPointerO, uPointerD;
uniform vec4 uPointerP; // force, radius, active, _
uniform vec3 uBurstPos;
uniform float uBurstSpeed, uBounce, uFriction, uBounds;
${GLSL_HASH}
${GLSL_NOISE}
${sdf ? sdf.glsl : 'float mapD(vec3 p) { return 1e10; }'}

uint pcg(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
float rnd(inout uint s) { s = pcg(s); return float(s) / 4294967296.0; }

vec3 randomDir(inout uint s) {
  float z = rnd(s) * 2.0 - 1.0, a = rnd(s) * 6.2831853, r = sqrt(max(0.0, 1.0 - z * z));
  return vec3(r * cos(a), z, r * sin(a));
}

vec3 emitLocal(inout uint s) {
  if (uShape == 1) return randomDir(s) * pow(rnd(s), 0.3333);
  if (uShape == 2) return vec3(rnd(s), rnd(s), rnd(s)) * 2.0 - 1.0;
  if (uShape == 3) { float a = rnd(s) * 6.2831853, r = sqrt(rnd(s)); return vec3(cos(a) * r, 0.0, sin(a) * r); }
  if (uShape == 4) { float a = rnd(s) * 6.2831853; return vec3(cos(a), 0.0, sin(a)); }
  return vec3(0.0);
}

vec3 coneDir(vec3 axis, inout uint s) {
  float cosT = mix(1.0, cos(uSpread * 3.14159265), rnd(s));
  float sinT = sqrt(max(0.0, 1.0 - cosT * cosT));
  float ph = rnd(s) * 6.2831853;
  vec3 a = abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 e1 = normalize(cross(axis, a)), e2 = cross(axis, e1);
  return normalize(axis * cosT + (e1 * cos(ph) + e2 * sin(ph)) * sinT);
}

void spawn(inout vec3 p, inout vec3 v, inout float life, inout float seed, inout uint s, float phase) {
  p = (uEmitter * vec4(emitLocal(s) * uEmitSize, 1.0)).xyz;
  vec3 dir = coneDir(normalize(mat3(uEmitter) * uDir + 1e-6), s);
  v = dir * uSpeed * (0.6 + 0.4 * rnd(s)) * (1.0 + uAudio);
  life = phase;
  seed = rnd(s);
}

vec3 calcNormal(vec3 p) {
  const vec2 k = vec2(1.0, -1.0);
  const float h = 0.002;
  return normalize(k.xyy * mapD(p + k.xyy * h) + k.yyx * mapD(p + k.yyx * h) + k.yxy * mapD(p + k.yxy * h) + k.xxx * mapD(p + k.xxx * h));
}

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int id = c.y * uWidth + c.x;
  if (id >= uCount) { oPos = vec4(0.0, 0.0, 0.0, -1.0); oVel = vec4(0.0); return; }
  vec4 P0 = texelFetch(uPos, c, 0);
  vec4 V0 = texelFetch(uVel, c, 0);
  vec3 p = P0.xyz, v = V0.xyz;
  float life = P0.w, seed = V0.w;
  uint s = pcg(uint(id) * 1973u + uStep * 9277u + 17u);
  if (uInit == 1) {
    // Stagger the initial population over one lifetime so emission is steady from frame 1.
    spawn(p, v, life, seed, s, rnd(s));
    float age = (1.0 - life) * uLifetime;
    p += v * age * 0.5;
    oPos = vec4(p, uEmitting == 1 ? life : -1.0);
    oVel = vec4(v, seed);
    return;
  }
  if (uBurst == 1 && rnd(s) < 0.12) {
    p = uBurstPos;
    v = randomDir(s) * uBurstSpeed * (0.4 + 0.6 * rnd(s));
    life = 1.0;
    seed = rnd(s);
  } else if (life <= 0.0) {
    if (uEmitting == 1) spawn(p, v, life, seed, s, 1.0);
    else { oPos = vec4(p, -1.0); oVel = vec4(0.0, 0.0, 0.0, seed); return; }
  }
  float dt = uDt;
  vec3 a = uGravity;
  // Drag towards the ambient fluid velocity (wind + drift + divergence-free curl currents).
  vec3 fluid = uWind + uCurrentBias * uCurrent.w;
  if (uCurrent.x > 0.0 && uCurrent.w > 0.0) fluid += curlNoise(p * uCurrent.y + vec3(0.0, uTime * uCurrent.z, 0.0) + uSeedV * 0.01) * uCurrent.x * uCurrent.w;
  a += (fluid - v) * uDrag;
  if (uTurb > 0.0) a += curlNoise(p * uTurbFreq + vec3(0.0, uTime * uTurbSpeed, 0.0) + uSeedV * 0.013 + seed * 0.0) * uTurb * (1.0 + uAudio);
  if (uVortex != 0.0) {
    vec3 r = p - uEmitterPos;
    vec3 rp = r - uEmitterAxis * dot(r, uEmitterAxis);
    float d = length(rp) + 1e-4;
    float f = uVortex * exp(-d / max(uVortexRadius, 1e-3));
    a += cross(uEmitterAxis, rp / d) * f - (rp / d) * f * 0.35;
  }
  if (uAttract != 0.0) {
    vec3 r = uEmitterPos - p;
    a += r / (length(r) + 0.25) * uAttract;
  }
  if (uPointerP.z > 0.5 && uPointerP.x != 0.0) {
    vec3 r = p - uPointerO;
    vec3 cp = uPointerO + uPointerD * max(dot(r, uPointerD), 0.0);
    vec3 off = p - cp;
    float d = length(off);
    if (d < uPointerP.y && d > 1e-4) a += off / d * uPointerP.x * (1.0 - d / uPointerP.y);
  }
  v += a * dt;
  p += v * dt;
  if (uCollide == 1) {
    float d = mapD(p);
    if (d < 0.0) {
      vec3 n = calcNormal(p);
      p -= n * d;
      float vn = dot(v, n);
      if (vn < 0.0) v = (v - n * vn) * (1.0 - uFriction) - n * vn * uBounce;
      if (uKillOnHit == 1) life = min(life, 0.04 + 0.02 * seed);
    }
  }
  float L = uLifetime * (1.0 + uLifeVar * (seed - 0.5) * 2.0);
  life -= dt / max(L, 1e-3);
  if (uBounds > 0.0 && length(p - uEmitterPos) > uBounds) life = 0.0;
  oPos = vec4(p, life);
  oVel = vec4(v, seed);
}`;
}

export interface GpuParticleStepInput {
  dt: number;
  t: number;
  step: number;
  params: ParamValues;
  emitter: Mat4;
  forces: ForceField;
  pointer: PointerInfo;
  audio: AudioLevels;
  seedV: Vec3;
  sdfObjects: ObjectRuntime[];
  caps: CapsuleSetGpu[];
}

export class GpuParticles {
  readonly width: number;
  readonly height: number;
  private a: RenderTarget;
  private b: RenderTarget;
  private initialized = false;
  private sdf: CompiledSdf | null = null;
  private sdfKey = '';

  constructor(
    private readonly gpu: Gpu,
    readonly count: number,
  ) {
    this.width = Math.min(1024, Math.max(16, 2 ** Math.ceil(Math.log2(Math.sqrt(count)))));
    this.height = Math.max(1, Math.ceil(count / this.width));
    this.a = gpu.createTarget(this.width, this.height, ['rgba32f', 'rgba32f']);
    this.b = gpu.createTarget(this.width, this.height, ['rgba32f', 'rgba32f']);
  }

  get posTex(): WebGLTexture {
    return this.a.textures[0].handle;
  }
  get velTex(): WebGLTexture {
    return this.a.textures[1].handle;
  }

  reset(): void {
    this.initialized = false;
  }

  step(s: GpuParticleStepInput): void {
    const gpu = this.gpu;
    const gl = gpu.gl;
    const pr = s.params;
    const collide = P.bool(pr, 'collide') && (s.sdfObjects.length > 0 || s.caps.length > 0);
    const objs = collide ? s.sdfObjects : [];
    const caps = collide ? s.caps : [];
    const compiled = collide ? compileSdfScene(objs.map((o) => o.obj), caps.length) : null;
    const key = compiled ? compiled.structuralKey : 'none';
    if (key !== this.sdfKey) {
      this.sdf = compiled;
      this.sdfKey = key;
    }
    const prog = gpu.program('particles-update', FULLSCREEN_VS, particleUpdateFragment(this.sdf)).use();
    gpu.bindTarget(this.b);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    const ex = s.emitter;
    const emitterPos: Vec3 = [ex[12], ex[13], ex[14]];
    const axis: Vec3 = (() => {
      const l = Math.hypot(ex[4], ex[5], ex[6]) || 1;
      return [ex[4] / l, ex[5] / l, ex[6] / l];
    })();
    const f = s.forces;
    const g = P.num(pr, 'gravityScale');
    prog
      .tex('uPos', 0, this.a.textures[0].handle)
      .tex('uVel', 1, this.a.textures[1].handle)
      .i1('uWidth', this.width)
      .i1('uCount', this.count)
      .i1('uInit', this.initialized ? 0 : 1)
      .i1('uEmitting', P.bool(pr, 'emitting') ? 1 : 0)
      .i1('uShape', SHAPES[P.str(pr, 'emitterShape')] ?? 0)
      .i1('uCollide', collide ? 1 : 0)
      .i1('uKillOnHit', P.bool(pr, 'killOnHit') ? 1 : 0)
      .i1('uBurst', s.pointer.clicked && P.num(pr, 'burst') > 0 ? 1 : 0)
      .f1('uDt', s.dt)
      .f1('uTime', s.t)
      .v3('uSeedV', s.seedV)
      .m4('uEmitter', ex)
      .v3('uEmitterPos', emitterPos)
      .v3('uEmitterAxis', axis)
      .v3('uDir', P.vec3(pr, 'direction'))
      .f1('uEmitSize', P.num(pr, 'emitterSize', 0.5))
      .f1('uLifetime', P.num(pr, 'lifetime', 4))
      .f1('uLifeVar', P.num(pr, 'lifeVariance', 0.5))
      .f1('uSpeed', P.num(pr, 'speed', 1))
      .f1('uSpread', P.num(pr, 'spread', 0.3))
      .f3('uGravity', f.gravity[0] * g, f.gravity[1] * g, f.gravity[2] * g)
      .v3('uWind', f.wind)
      .f1('uDrag', P.num(pr, 'drag', 0.3))
      .f1('uTurb', P.num(pr, 'turbulence', 1))
      .f1('uTurbFreq', P.num(pr, 'turbFreq', 0.8))
      .f1('uTurbSpeed', P.num(pr, 'turbSpeed', 0.3))
      .f1('uVortex', P.num(pr, 'vortex'))
      .f1('uVortexRadius', P.num(pr, 'vortexRadius', 3))
      .f1('uAttract', P.num(pr, 'attract'))
      .f1('uAudio', (s.audio.bass + s.audio.beat * 0.5) * P.num(pr, 'audioReact'))
      .f4('uCurrent', f.strength, f.scale, f.speed, P.num(pr, 'currents', 1))
      .v3('uCurrentBias', f.bias)
      .v3('uPointerO', s.pointer.origin)
      .v3('uPointerD', s.pointer.dir)
      .f4('uPointerP', P.num(pr, 'pointerForce'), P.num(pr, 'pointerRadius', 2), s.pointer.active ? 1 : 0, 0)
      .v3('uBurstPos', s.pointer.ground ?? s.pointer.focus)
      .f1('uBurstSpeed', P.num(pr, 'burst') * 6)
      .f1('uBounce', P.num(pr, 'bounce', 0.4))
      .f1('uFriction', P.num(pr, 'friction', 0.2))
      .f1('uBounds', P.num(pr, 'bounds'));
    gl.uniform1ui(prog.loc('uStep'), s.step >>> 0);
    if (this.sdf) uploadSdfUniforms(prog, objs, caps, s.t, s.seedV, 4);
    gpu.drawFullscreen();
    [this.a, this.b] = [this.b, this.a];
    this.initialized = true;
  }

  /** Inverse of the emitter (exposed for tests/debug). */
  static emitterInverse(m: Mat4): Mat4 | null {
    return mat4Invert(m);
  }

  dispose(): void {
    this.gpu.releaseTarget(this.a);
    this.gpu.releaseTarget(this.b);
  }
}
