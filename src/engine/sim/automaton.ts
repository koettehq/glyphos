/**
 * GPU grid simulations on ping-pong RGBA32F textures (toroidal):
 *   - life / highlife / daynight : outer-totalistic cellular automata (B/S rule bitmasks)
 *   - grayscott                  : Gray–Scott reaction–diffusion (explicit Euler, 9-point Laplacian)
 *   - crystal                    : Reiter's hexagonal snow-crystal model (2005), two passes per step
 *   - physarum                   : Jones' slime-mould agents (sense → turn → move → deposit) + trail diffusion/decay
 * Channel .a of the state always holds the display value in [0, 1].
 */
import { FULLSCREEN_VS, type Gpu, type RenderTarget } from '../gpu/context';
import { GLSL_HASH } from '../gpu/glsl-common';
import { P, type ParamValues } from '../scene/params';

export const AUTOMATON_RULES = ['life', 'highlife', 'daynight', 'grayscott', 'crystal', 'physarum'] as const;

const H = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform sampler2D uState;
uniform int uRes;
uniform float uSeed;
uniform vec4 uBrush; // u, v, radius, active
${GLSL_HASH}
ivec2 wrap(ivec2 c) { return (c % uRes + uRes) % uRes; }
vec4 S(ivec2 c) { return texelFetch(uState, wrap(c), 0); }
float brushAt(vec2 uv) {
  if (uBrush.w < 0.5) return 0.0;
  vec2 d = abs(uv - uBrush.xy);
  d = min(d, 1.0 - d);
  return smoothstep(uBrush.z, uBrush.z * 0.5, length(d));
}
`;

const INIT_FS = `${H}
uniform int uRule;
uniform float uDensity, uBeta;
void main() {
  vec2 uv = gl_FragCoord.xy / float(uRes);
  float h = hash12(gl_FragCoord.xy + uSeed * 17.0);
  if (uRule <= 2) { float a = h < uDensity ? 1.0 : 0.0; o = vec4(a, 0.0, a, a); return; }
  if (uRule == 3) {
    // A = 1 everywhere, B seeded in a few random squares.
    vec2 cell = floor(uv * 10.0);
    float seedB = hash12(cell + uSeed) < 0.12 && max(abs(fract(uv.x * 10.0) - 0.5), abs(fract(uv.y * 10.0) - 0.5)) < 0.18 ? 1.0 : 0.0;
    o = vec4(1.0, seedB, 0.0, seedB);
    return;
  }
  if (uRule == 4) {
    float s = distance(gl_FragCoord.xy, vec2(float(uRes) * 0.5)) < 1.5 ? 1.0 : uBeta;
    o = vec4(s, 0.0, 0.0, s >= 1.0 ? 1.0 : 0.0);
    return;
  }
  o = vec4(0.0);
}`;

const LIFE_FS = `${H}
uniform int uBirth, uSurvive;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 s = S(c);
  int n = 0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) if (x != 0 || y != 0) n += S(c + ivec2(x, y)).r > 0.5 ? 1 : 0;
  bool alive = s.r > 0.5 ? ((uSurvive >> n) & 1) == 1 : ((uBirth >> n) & 1) == 1;
  vec2 uv = (vec2(c) + 0.5) / float(uRes);
  if (brushAt(uv) > 0.5 && hash12(vec2(c) + uSeed) < 0.5) alive = true;
  float a = alive ? 1.0 : 0.0;
  float age = alive ? min(1.0, (s.r > 0.5 ? s.g : 0.0) + 1.0 / 24.0) : 0.0;
  float ghost = max(s.b * 0.9, a);
  o = vec4(a, age, ghost, max(a * (0.55 + 0.45 * (1.0 - age)), ghost * 0.35));
}`;

const GS_FS = `${H}
uniform float uFeed, uKill, uDa, uDb, uDt;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 ab = S(c).rg;
  vec2 lap = -ab;
  lap += 0.2 * (S(c + ivec2(1, 0)).rg + S(c - ivec2(1, 0)).rg + S(c + ivec2(0, 1)).rg + S(c - ivec2(0, 1)).rg);
  lap += 0.05 * (S(c + ivec2(1, 1)).rg + S(c + ivec2(-1, 1)).rg + S(c + ivec2(1, -1)).rg + S(c + ivec2(-1, -1)).rg);
  float r = ab.x * ab.y * ab.y;
  float A = clamp(ab.x + (uDa * lap.x - r + uFeed * (1.0 - ab.x)) * uDt, 0.0, 1.0);
  float B = clamp(ab.y + (uDb * lap.y + r - (uKill + uFeed) * ab.y) * uDt, 0.0, 1.0);
  vec2 uv = (vec2(c) + 0.5) / float(uRes);
  B = max(B, brushAt(uv) * 0.9);
  o = vec4(A, B, 0.0, clamp(B * 3.0, 0.0, 1.0));
}`;

// Reiter model on a hex grid stored as offset rows.
const HEX = `
void hexN(ivec2 c, out ivec2 n[6]) {
  bool odd = (c.y & 1) == 1;
  n[0] = c + ivec2(1, 0); n[1] = c + ivec2(-1, 0);
  n[2] = c + ivec2(odd ? 0 : -1, 1); n[3] = c + ivec2(odd ? 1 : 0, 1);
  n[4] = c + ivec2(odd ? 0 : -1, -1); n[5] = c + ivec2(odd ? 1 : 0, -1);
}`;

const CRYSTAL_A_FS = `${H}
${HEX}
uniform float uGamma;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float s = S(c).r;
  ivec2 n[6];
  hexN(c, n);
  bool rec = s >= 1.0;
  for (int i = 0; i < 6; i++) if (S(n[i]).r >= 1.0) rec = true;
  float u = rec ? 0.0 : s;
  float v = rec ? s + uGamma : 0.0;
  o = vec4(u, v, s, 0.0);
}`;

const CRYSTAL_B_FS = `${H}
${HEX}
uniform float uAlpha;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 p = S(c);
  ivec2 n[6];
  hexN(c, n);
  float avg = 0.0;
  for (int i = 0; i < 6; i++) avg += S(n[i]).r;
  avg /= 6.0;
  float s = p.r + uAlpha * 0.5 * (avg - p.r) + p.g;
  vec2 uv = (vec2(c) + 0.5) / float(uRes);
  s += brushAt(uv) * 0.02;
  o = vec4(s, 0.0, 0.0, s >= 1.0 ? clamp(0.55 + (s - 1.0) * 0.6, 0.0, 1.0) : clamp(s * 0.35, 0.0, 0.3));
}`;

// Physarum: agents (x, y, heading) in a separate texture.
const AGENT_FS = `#version 300 es
precision highp float;
precision highp int;
out vec4 o;
uniform sampler2D uAgents, uTrail;
uniform int uInit, uRes;
uniform float uSeed, uSA, uSD, uTurn, uSpeed;
uniform uint uStep;
${GLSL_HASH}
float sense(vec2 p, float h) { return texture(uTrail, fract(p + vec2(cos(h), sin(h)) * uSD)).r; }
void main() {
  vec2 c = gl_FragCoord.xy;
  if (uInit == 1) {
    float a = hash12(c + uSeed) * 6.2831853, r = 0.35 * sqrt(hash12(c * 1.37 + uSeed));
    o = vec4(0.5 + vec2(cos(a), sin(a)) * r, a + 3.14159265, 0.0);
    return;
  }
  vec4 ag = texelFetch(uAgents, ivec2(c), 0);
  vec2 p = ag.xy;
  float h = ag.z;
  float F = sense(p, h), L = sense(p, h + uSA), R = sense(p, h - uSA);
  float rnd = hash12(c + float(uStep % 4096u) * 0.731);
  if (F > L && F > R) {}
  else if (F < L && F < R) h += (rnd < 0.5 ? 1.0 : -1.0) * uTurn;
  else if (L > R) h += uTurn;
  else if (R > L) h -= uTurn;
  p = fract(p + vec2(cos(h), sin(h)) * uSpeed);
  o = vec4(p, h, 0.0);
}`;

const DEPOSIT_VS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uAgents;
uniform int uAW;
void main() {
  vec4 a = texelFetch(uAgents, ivec2(gl_VertexID % uAW, gl_VertexID / uAW), 0);
  gl_Position = vec4(a.xy * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}`;

const DEPOSIT_FS = `#version 300 es
precision highp float;
out vec4 o;
uniform float uDeposit;
void main() { o = vec4(uDeposit, 0.0, 0.0, 0.0); }`;

const TRAIL_FS = `${H}
uniform sampler2D uDeposit;
uniform float uDecay, uDiffuse;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float t = S(c).r;
  float b = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) b += S(c + ivec2(x, y)).r;
  b /= 9.0;
  vec2 uv = (vec2(c) + 0.5) / float(uRes);
  float v = (mix(t, b, uDiffuse) + texelFetch(uDeposit, c, 0).r) * uDecay + brushAt(uv) * 0.5;
  o = vec4(v, 0.0, 0.0, 1.0 - exp(-v * 0.35));
}`;

const RULE_INDEX: Record<string, number> = { life: 0, highlife: 1, daynight: 2, grayscott: 3, crystal: 4, physarum: 5 };
const BS: Record<string, [number[], number[]]> = { life: [[3], [2, 3]], highlife: [[3, 6], [2, 3]], daynight: [[3, 6, 7, 8], [3, 4, 6, 7, 8]] };
const mask = (a: number[]) => a.reduce((m, n) => m | (1 << n), 0);

export class GpuAutomaton {
  private a: RenderTarget;
  private b: RenderTarget;
  private agentsA: RenderTarget | null = null;
  private agentsB: RenderTarget | null = null;
  private deposit: RenderTarget | null = null;
  readonly agentW: number;
  private initialized = false;
  private acc = 0;
  private stepIndex = 0;

  constructor(
    private readonly gpu: Gpu,
    readonly rule: string,
    readonly res: number,
    agents: number,
    private readonly seed: number,
  ) {
    this.a = gpu.createTarget(res, res, ['rgba32f']);
    this.b = gpu.createTarget(res, res, ['rgba32f']);
    this.agentW = Math.max(16, 2 ** Math.ceil(Math.log2(Math.sqrt(agents))));
    if (rule === 'physarum') {
      const ah = Math.max(1, Math.ceil(agents / this.agentW));
      this.agentsA = gpu.createTarget(this.agentW, ah, ['rgba32f']);
      this.agentsB = gpu.createTarget(this.agentW, ah, ['rgba32f']);
      this.deposit = gpu.createTarget(res, res, ['rgba16f']);
    }
  }

  get state(): WebGLTexture {
    return this.a.textures[0].handle;
  }

  get hex(): boolean {
    return this.rule === 'crystal';
  }

  private pass(fs: string, name: string, setup: (p: ReturnType<Gpu['program']>) => void, src = this.a, dst = this.b): void {
    const gpu = this.gpu;
    const p = gpu.program(name, FULLSCREEN_VS, fs).use();
    gpu.bindTarget(dst);
    p.tex('uState', 0, src.textures[0].handle).i1('uRes', this.res).f1('uSeed', this.seed % 1000);
    setup(p);
    gpu.drawFullscreen();
  }

  /** One fixed step. `brush` = (u, v, radius, active) in grid space. */
  step(dt: number, params: ParamValues, brush: [number, number, number, number]): void {
    const gl = this.gpu.gl;
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    const rule = RULE_INDEX[this.rule] ?? 0;
    const setBrush = (p: ReturnType<Gpu['program']>) => p.f4('uBrush', brush[0], brush[1], brush[2], brush[3]);
    if (!this.initialized) {
      this.pass(INIT_FS, 'ca-init', (p) => setBrush(p.i1('uRule', rule).f1('uDensity', P.num(params, 'density', 0.25)).f1('uBeta', P.num(params, 'beta', 0.4))));
      this.swap();
      if (this.agentsA && this.agentsB) {
        const p = this.gpu.program('physarum-agents', FULLSCREEN_VS, AGENT_FS).use();
        this.gpu.bindTarget(this.agentsA);
        p.i1('uInit', 1).f1('uSeed', this.seed % 1000).tex('uAgents', 0, this.agentsB.textures[0].handle).tex('uTrail', 1, this.state);
        this.gpu.drawFullscreen();
      }
      this.initialized = true;
    }
    this.stepIndex++;
    if (rule <= 2) {
      this.acc += dt * P.num(params, 'rate', 12);
      let gens = 0;
      while (this.acc >= 1 && gens < 4) {
        this.acc -= 1;
        gens++;
        const [bm, sm] = BS[this.rule] ?? BS.life;
        this.pass(LIFE_FS, 'ca-life', (p) => setBrush(p.i1('uBirth', mask(bm)).i1('uSurvive', mask(sm))));
        this.swap();
      }
      return;
    }
    if (rule === 3) {
      const iters = Math.round(P.num(params, 'iterations', 8));
      for (let i = 0; i < iters; i++) {
        this.pass(GS_FS, 'ca-grayscott', (p) =>
          setBrush(p.f1('uFeed', P.num(params, 'feed', 0.037)).f1('uKill', P.num(params, 'kill', 0.06)).f1('uDa', P.num(params, 'diffA', 1)).f1('uDb', P.num(params, 'diffB', 0.5)).f1('uDt', 1)),
        );
        this.swap();
      }
      return;
    }
    if (rule === 4) {
      const iters = Math.round(P.num(params, 'iterations', 8));
      for (let i = 0; i < iters; i++) {
        this.pass(CRYSTAL_A_FS, 'ca-crystal-a', (p) => setBrush(p.f1('uGamma', P.num(params, 'gamma', 0.001))));
        this.swap();
        this.pass(CRYSTAL_B_FS, 'ca-crystal-b', (p) => setBrush(p.f1('uAlpha', P.num(params, 'alpha', 1))));
        this.swap();
      }
      return;
    }
    // physarum
    if (!this.agentsA || !this.agentsB || !this.deposit) return;
    const gpu = this.gpu;
    const ap = gpu.program('physarum-agents', FULLSCREEN_VS, AGENT_FS).use();
    gpu.bindTarget(this.agentsB);
    ap.i1('uInit', 0).f1('uSeed', this.seed % 1000)
      .tex('uAgents', 0, this.agentsA.textures[0].handle).tex('uTrail', 1, this.state)
      .f1('uSA', P.num(params, 'sensorAngle', 22.5) * (Math.PI / 180)).f1('uSD', P.num(params, 'sensorDist', 9) / this.res)
      .f1('uTurn', P.num(params, 'turn', 25) * (Math.PI / 180)).f1('uSpeed', P.num(params, 'speed', 1) / this.res);
    gl.uniform1ui(ap.loc('uStep'), this.stepIndex >>> 0);
    gpu.drawFullscreen();
    [this.agentsA, this.agentsB] = [this.agentsB, this.agentsA];
    gpu.bindTarget(this.deposit);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    const dp = gpu.program('physarum-deposit', DEPOSIT_VS, DEPOSIT_FS).use();
    dp.tex('uAgents', 0, this.agentsA.textures[0].handle).i1('uAW', this.agentW).f1('uDeposit', P.num(params, 'deposit', 1));
    gl.bindVertexArray(gpu.emptyVao);
    gl.drawArrays(gl.POINTS, 0, this.agentW * this.agentsA.height);
    gl.disable(gl.BLEND);
    this.pass(TRAIL_FS, 'physarum-trail', (p) => setBrush(p.tex('uDeposit', 1, this.deposit!.textures[0].handle).f1('uDecay', P.num(params, 'decay', 0.92)).f1('uDiffuse', P.num(params, 'diffuse', 0.5))));
    this.swap();
  }

  private swap(): void {
    [this.a, this.b] = [this.b, this.a];
  }

  reset(): void {
    this.initialized = false;
    this.acc = 0;
  }

  dispose(): void {
    for (const t of [this.a, this.b, this.agentsA, this.agentsB, this.deposit]) this.gpu.releaseTarget(t);
  }
}

export const AUTOMATON_SHADERS = { INIT_FS, LIFE_FS, GS_FS, CRYSTAL_A_FS, CRYSTAL_B_FS, AGENT_FS, TRAIL_FS, DEPOSIT_VS, DEPOSIT_FS };
