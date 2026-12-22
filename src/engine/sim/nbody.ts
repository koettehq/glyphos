/**
 * Direct-summation N-body gravity on the GPU (physically motivated):
 *   a_i = G Σ_j m_j (x_j − x_i) / (|x_j − x_i|² + ε²)^{3/2}   (Plummer softening ε)
 * integrated with symplectic (semi-implicit) Euler: v += a·dt, x += v·dt.
 * O(n²) per step in a fragment shader (one texel per body); n is limited to 4096.
 * Initial conditions: cold collapse of a uniform sphere, collision of two Plummer spheres,
 * rotating disk around a central mass.
 */
import { FULLSCREEN_VS, type Gpu, type RenderTarget } from '../gpu/context';
import { GLSL_HASH } from '../gpu/glsl-common';
import { P, type ParamValues } from '../scene/params';

export const NBODY_SETUPS = ['collapse', 'collision', 'disk'] as const;

const INIT_FS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform int uW, uN, uSetup;
uniform float uRadius, uMass, uG, uVelScale, uSeed;
uniform vec3 uCenter;
${GLSL_HASH}
vec3 sphereDir(vec2 r) { float z = r.x * 2.0 - 1.0, a = r.y * 6.2831853, s = sqrt(max(0.0, 1.0 - z * z)); return vec3(s * cos(a), z, s * sin(a)); }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int id = c.y * uW + c.x;
  if (id >= uN) { oPos = vec4(0.0); oVel = vec4(0.0); return; }
  vec2 h1 = vec2(hash12(vec2(c) + uSeed), hash12(vec2(c) * 1.7 + uSeed + 3.1));
  vec2 h2 = vec2(hash12(vec2(c) * 2.3 + uSeed + 7.7), hash12(vec2(c) * 0.9 + uSeed + 11.3));
  float m = uMass / float(uN);
  vec3 p, v;
  if (uSetup == 0) {
    p = sphereDir(h1) * uRadius * pow(h2.x, 1.0 / 3.0);
    v = sphereDir(h2.yx) * 0.02 * uVelScale;
  } else if (uSetup == 1) {
    float side = id % 2 == 0 ? 1.0 : -1.0;
    float a = uRadius * 0.35;
    float u = clamp(h2.x, 0.01, 0.95);
    float r = min(a / sqrt(pow(u, -2.0 / 3.0) - 1.0), uRadius);
    // Isotropic velocities ~ local escape-speed fraction (approximate equilibrium).
    float ve = sqrt(2.0 * uG * uMass * 0.5 / sqrt(r * r + a * a));
    p = sphereDir(h1) * r + vec3(side * uRadius * 1.6, side * 0.2 * uRadius, 0.0);
    v = sphereDir(h2.yx) * ve * 0.5 * uVelScale + vec3(-side * 0.35, 0.0, side * 0.12) * sqrt(uG * uMass / uRadius) * uVelScale;
  } else {
    if (id == 0) {
      oPos = vec4(uCenter, uMass * 0.3);
      oVel = vec4(0.0);
      return;
    }
    m = uMass * 0.7 / float(uN - 1);
    float r = uRadius * (0.08 + 0.92 * sqrt(h1.x));
    float a = h1.y * 6.2831853;
    float menc = uMass * (0.3 + 0.7 * (r * r) / (uRadius * uRadius));
    float vc = sqrt(uG * menc / r) * uVelScale;
    p = vec3(cos(a) * r, (h2.x - 0.5) * 0.04 * uRadius, sin(a) * r);
    v = vec3(-sin(a), 0.0, cos(a)) * vc;
  }
  oPos = vec4(uCenter + p, m);
  oVel = vec4(v, 0.0);
}`;

const STEP_FS = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform sampler2D uPos, uVel;
uniform int uW, uN;
uniform float uG, uEps2, uDt;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int id = c.y * uW + c.x;
  vec4 P = texelFetch(uPos, c, 0);
  vec4 V = texelFetch(uVel, c, 0);
  if (id >= uN) { oPos = P; oVel = V; return; }
  vec3 acc = vec3(0.0);
  for (int j = 0; j < 4096; j++) {
    if (j >= uN) break;
    vec4 Q = texelFetch(uPos, ivec2(j % uW, j / uW), 0);
    vec3 d = Q.xyz - P.xyz;
    float r2 = dot(d, d) + uEps2;
    acc += d * (Q.w * inversesqrt(r2 * r2 * r2));
  }
  V.xyz += acc * uG * uDt;
  P.xyz += V.xyz * uDt;
  oPos = P;
  oVel = V;
}`;

export class GpuNBody {
  readonly width: number;
  private a: RenderTarget;
  private b: RenderTarget;
  private initialized = false;
  private stepCount = 0;

  constructor(
    private readonly gpu: Gpu,
    readonly count: number,
    private readonly seed: number,
  ) {
    this.width = Math.max(8, 2 ** Math.ceil(Math.log2(Math.sqrt(count))));
    const h = Math.max(1, Math.ceil(count / this.width));
    this.a = gpu.createTarget(this.width, h, ['rgba32f', 'rgba32f']);
    this.b = gpu.createTarget(this.width, h, ['rgba32f', 'rgba32f']);
  }

  get posTex(): WebGLTexture {
    return this.a.textures[0].handle;
  }
  get velTex(): WebGLTexture {
    return this.a.textures[1].handle;
  }

  /** Runs every other fixed step (60 Hz) with doubled dt, scaled by `timeScale`. */
  step(dt: number, params: ParamValues, center: [number, number, number]): void {
    const gpu = this.gpu;
    const gl = gpu.gl;
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    if (!this.initialized) {
      const p = gpu.program('nbody-init', FULLSCREEN_VS, INIT_FS).use();
      gpu.bindTarget(this.a);
      p.i1('uW', this.width).i1('uN', this.count).i1('uSetup', Math.max(0, NBODY_SETUPS.indexOf(P.str(params, 'setup', 'collapse') as never)))
        .f1('uRadius', P.num(params, 'radius', 3)).f1('uMass', P.num(params, 'mass', 1)).f1('uG', P.num(params, 'G', 1))
        .f1('uVelScale', P.num(params, 'velocityScale', 1)).f1('uSeed', this.seed % 1000).v3('uCenter', center);
      gpu.drawFullscreen();
      this.initialized = true;
      return;
    }
    if (this.stepCount++ % 2 !== 0) return;
    const p = gpu.program('nbody-step', FULLSCREEN_VS, STEP_FS).use();
    gpu.bindTarget(this.b);
    const eps = P.num(params, 'softening', 0.05);
    p.tex('uPos', 0, this.a.textures[0].handle).tex('uVel', 1, this.a.textures[1].handle)
      .i1('uW', this.width).i1('uN', this.count)
      .f1('uG', P.num(params, 'G', 1)).f1('uEps2', eps * eps).f1('uDt', dt * 2 * P.num(params, 'timeScale', 1));
    gpu.drawFullscreen();
    [this.a, this.b] = [this.b, this.a];
  }

  dispose(): void {
    this.gpu.releaseTarget(this.a);
    this.gpu.releaseTarget(this.b);
  }
}

export const NBODY_SHADERS = { INIT_FS, STEP_FS };
