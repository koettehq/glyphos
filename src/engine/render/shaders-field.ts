/**
 * Field-stage shaders: SDF raymarcher (generated) and point clouds.
 *
 * Field buffer layout (MRT, see ENGINE.md):
 *   o0 = (lit color.rgb, luminance)
 *   o1 = (view normal * 0.5 + 0.5, linear depth / far)       — depth 1 = empty
 *   o2 = (velocity.xy * 8 * 0.5 + 0.5, ambient occlusion, material id / 255)
 */
import { GLSL_HASH, GLSL_NOISE } from '../gpu/glsl-common';
import { GLSL_SURFACES } from '../geometry/surfaces';

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
`;

export function raymarchFragment(compiledGlsl: string): string {
  return /* glsl */ `${HEADER}
in vec2 vUv;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;

uniform vec3 uCamPos, uCamFwd, uCamRight, uCamUp;
uniform float uTanHalfFov, uAspect, uOrtho, uOrthoH;
uniform vec2 uLensShift;
uniform float uNear, uFar, uTime;
uniform vec3 uSeedV;
uniform int uSteps, uShadowSteps, uAO;
uniform float uStepScale, uPixelAngle, uPixelWorld;
uniform vec3 uLightDir, uLightColor;
uniform float uLightIntensity, uAmbient, uRim, uSpecular, uFog, uShadowK, uAOStrength;
uniform mat4 uPrevViewProj;

${GLSL_HASH}
${GLSL_NOISE}
${compiledGlsl}

vec3 calcNormal(vec3 p, float h) {
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * mapD(p + k.xyy * h) + k.yyx * mapD(p + k.yyx * h) +
                   k.yxy * mapD(p + k.yxy * h) + k.xxx * mapD(p + k.xxx * h));
}

float softShadow(vec3 ro, vec3 rd, float k) {
  float res = 1.0, t = 0.015;
  for (int i = 0; i < 96; i++) {
    if (i >= uShadowSteps) break;
    float h = mapD(ro + rd * t);
    res = min(res, k * h / t);
    t += clamp(h, 0.01, 0.35);
    if (res < 0.002 || t > uFar * 0.5) break;
  }
  return clamp(res, 0.0, 1.0);
}

float calcAO(vec3 p, vec3 n) {
  float occ = 0.0, sca = 1.0;
  for (int i = 0; i < 5; i++) {
    float h = 0.02 + 0.16 * float(i) / 4.0;
    occ += (h - mapD(p + h * n)) * sca;
    sca *= 0.9;
  }
  return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec2 s = ndc - uLensShift;
  vec3 ro, rd;
  if (uOrtho > 0.5) {
    ro = uCamPos + uCamRight * s.x * uOrthoH * 0.5 * uAspect + uCamUp * s.y * uOrthoH * 0.5;
    rd = uCamFwd;
  } else {
    ro = uCamPos;
    rd = normalize(uCamFwd + uCamRight * s.x * uTanHalfFov * uAspect + uCamUp * s.y * uTanHalfFov);
  }
  float t = uNear;
  bool hit = false;
  for (int i = 0; i < 400; i++) {
    if (i >= uSteps) break;
    float d = mapD(ro + rd * t);
    float eps = mix(uPixelAngle * t, uPixelWorld, uOrtho) * 0.5 + 1e-4;
    if (abs(d) < eps) { hit = true; break; }
    t += d * uStepScale;
    if (t > uFar) break;
  }
  if (!hit) discard;

  vec3 p = ro + rd * t;
  float h = max(0.0006, mix(uPixelAngle * t, uPixelWorld, uOrtho) * 0.25);
  vec3 n = calcNormal(p, h);
  Mat m;
  mapM(p, m);
  float ao = uAO == 1 ? mix(1.0, calcAO(p, n), uAOStrength) : 1.0;
  vec3 L = normalize(uLightDir);
  float dif = max(dot(n, L), 0.0);
  if (uShadowSteps > 0 && dif > 0.0) dif *= softShadow(p + n * 0.004, L, uShadowK);
  float amb = uAmbient * (0.6 + 0.4 * n.y) * ao;
  float fre = pow(1.0 - max(dot(n, -rd), 0.0), 3.0) * uRim * ao;
  float spe = pow(max(dot(reflect(rd, n), L), 0.0), 24.0) * uSpecular * m.spec * dif;
  vec3 lit = m.col * (uLightColor * dif * uLightIntensity * mix(0.55, 1.0, ao) + amb + fre) + uLightColor * spe + m.col * m.em;
  float viewZ = t * dot(rd, uCamFwd);
  lit *= exp(-uFog * uFog * viewZ * viewZ * 0.05);
  float lum = dot(lit, vec3(0.2126, 0.7152, 0.0722));
  float depthN = clamp(viewZ / uFar, 0.0, 1.0);
  vec3 nv = vec3(dot(n, uCamRight), dot(n, uCamUp), -dot(n, uCamFwd));
  vec4 prev = uPrevViewProj * vec4(p, 1.0);
  vec2 vel = ndc - prev.xy / max(abs(prev.w), 1e-5) * sign(prev.w);
  o0 = vec4(lit, lum);
  o1 = vec4(nv * 0.5 + 0.5, depthN);
  o2 = vec4(clamp(vel * 8.0, -1.0, 1.0) * 0.5 + 0.5, ao, m.id / 255.0);
  gl_FragDepth = depthN;
}`;
}

export const POINTS_VS = /* glsl */ `${HEADER}
uniform mat4 uModel, uPrevModel, uView, uProj, uPrevViewProj;
uniform float uTime, uDt, uFar, uOrtho, uProjScale, uSize, uMinPx, uMaxPx, uStreak;
uniform int uCount, uSampling, uSurfA, uSurfB, uMode, uColorBy, uGlyphRotate, uLit;
uniform int uSource, uSrcWidth, uCapCount, uCapSkeleton, uLines, uFade, uFlowViz;
uniform vec4 uFlow; // current strength, scale, speed, gain
uniform vec3 uFlowBias;
uniform sampler2D uSrcPos, uSrcVel, uCapTex, uCapPrev, uGridTex;
uniform int uGridRes, uGridHex;
uniform vec3 uGridP; // plane size, height, cut
uniform vec4 uKA, uKB, uDeform;
uniform float uMorph, uMorphPrev, uStagger, uBrightness;
uniform vec3 uSeedV, uCamPos, uLightDir, uLightColor, uColor, uColor2;
uniform float uIntensity, uAmbient, uRim, uRefDist;
uniform vec3 uPointerO, uPointerD;
uniform vec3 uPointer; // radius, strength, active

out vec3 vColor;
out float vLum, vDepth, vRnd, vRot, vSpeed, vSizePx, vLife;
out vec3 vNrmV;
out vec2 vVel;

${GLSL_HASH}
${GLSL_NOISE}
${GLSL_SURFACES}

uint pcg(uint v) {
  uint state = v * 747796405u + 2891336453u;
  uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

float stagger(float m, float h) {
  float x = clamp(m * (1.0 + uStagger) - h * uStagger, 0.0, 1.0);
  return x * x * (3.0 - 2.0 * x);
}

vec3 evalLocal(vec2 uv, float rnd, float t, float m, out vec3 nrm) {
  vec3 ca, cb;
  vec3 p = surfPos(uSurfA, uv, rnd, uKA, ca);
  vec3 n = surfNormal(uSurfA, uv, rnd, uKA, p, ca);
  if (uSurfB >= 0 && m > 0.0) {
    vec3 pb = surfPos(uSurfB, uv, rnd, uKB, cb);
    vec3 nb = surfNormal(uSurfB, uv, rnd, uKB, pb, cb);
    p = mix(p, pb, m);
    n = normalize(mix(n, nb, m) + 1e-6);
  }
  if (uDeform.x > 0.0) {
    float nz = snoise(p * uDeform.y + vec3(0.0, t * uDeform.z, 0.0) + uSeedV);
    p += n * nz * uDeform.x;
  }
  if (uDeform.w != 0.0) {
    mat2 R = rot2(p.y * uDeform.w);
    p.xz = R * p.xz;
    n.xz = R * n.xz;
  }
  nrm = n;
  return p;
}

vec3 pointerPush(vec3 w) {
  if (uPointer.z < 0.5 || uPointer.x <= 0.0) return w;
  vec3 v = w - uPointerO;
  vec3 c = uPointerO + uPointerD * max(dot(v, uPointerD), 0.0);
  vec3 off = w - c;
  float dist = length(off);
  if (dist >= uPointer.x || dist < 1e-5) return w;
  float f = 1.0 - dist / uPointer.x;
  return w + off / dist * f * f * uPointer.y * uPointer.x;
}

// Point on a round cone (a.xyz, a.w) → (b.xyz, b.w) at (axial t, angle).
vec3 capsulePoint(vec4 a, vec4 b, vec2 uv, int skeleton, out vec3 n) {
  vec3 axis = b.xyz - a.xyz;
  float L = length(axis);
  vec3 dir = L > 1e-6 ? axis / L : vec3(0.0, 1.0, 0.0);
  vec3 e1 = normalize(cross(dir, abs(dir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 e2 = cross(dir, e1);
  float ang = uv.y * 6.2831853;
  n = cos(ang) * e1 + sin(ang) * e2;
  float r = skeleton == 1 ? 0.0 : mix(a.w, b.w, uv.x);
  return mix(a.xyz, b.xyz, uv.x) + n * r;
}

void main() {
  int pid = uLines == 1 ? gl_VertexID / 2 : gl_VertexID;
  int endv = gl_VertexID - pid * 2;
  uint id = uint(pid);
  vec2 uvR2 = vec2(float(id * 3242174889u), float(id * 2447445414u)) / 4294967296.0;
  float rnd = float(pcg(id + 7919u)) / 4294967296.0;
  vec3 w, wp, nw, lp;
  float life = 1.0, kind = 0.0, glow = 0.0, bodyT = 0.0;
  if (uSource == 1) {
    ivec2 tc = ivec2(pid % uSrcWidth, pid / uSrcWidth);
    vec4 sp = texelFetch(uSrcPos, tc, 0);
    vec4 sv = texelFetch(uSrcVel, tc, 0);
    if (sp.w <= 0.0 || pid >= uCount) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    w = sp.xyz;
    life = sp.w;
    kind = sv.w >= 1.0 ? 1.0 : 0.0;
    if (uLines == 1 && endv == 1) w -= sv.xyz * uStreak;
    wp = w - sv.xyz * uDt;
    nw = normalize(uCamPos - w);
    lp = w;
  } else if (uSource == 2) {
    int s = pid % max(uCapCount, 1);
    vec4 a = texelFetch(uCapTex, ivec2(s * 3, 0), 0);
    vec4 b = texelFetch(uCapTex, ivec2(s * 3 + 1, 0), 0);
    vec4 m = texelFetch(uCapTex, ivec2(s * 3 + 2, 0), 0);
    vec4 a0 = texelFetch(uCapPrev, ivec2(s * 3, 0), 0);
    vec4 b0 = texelFetch(uCapPrev, ivec2(s * 3 + 1, 0), 0);
    vec3 n0;
    w = capsulePoint(a, b, uvR2, uCapSkeleton, nw);
    wp = capsulePoint(a0, b0, uvR2, uCapSkeleton, n0);
    if (uCapSkeleton == 1) nw = normalize(uCamPos - w);
    bodyT = m.x;
    glow = m.y;
    lp = w;
  } else if (uSource == 3) {
    int gx = pid % uGridRes, gy = pid / uGridRes;
    float v = texelFetch(uGridTex, ivec2(gx, gy), 0).a;
    if (v <= uGridP.z) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    vec2 uv = (vec2(gx, gy) + 0.5) / float(uGridRes);
    if (uGridHex == 1) {
      uv.x += (gy & 1) == 1 ? 0.5 / float(uGridRes) : 0.0;
      uv.y = 0.5 + (uv.y - 0.5) * 0.8660254;
    }
    lp = vec3((uv.x - 0.5) * uGridP.x, v * uGridP.y, (uv.y - 0.5) * uGridP.x);
    w = (uModel * vec4(lp, 1.0)).xyz;
    wp = w;
    nw = normalize(mat3(uModel) * vec3(0.0, 1.0, 0.0));
    life = v;
  } else {
    vec2 uv;
    if (uSampling == 1) {
      float side = ceil(sqrt(float(uCount)));
      float fi = float(pid);
      uv = (vec2(mod(fi, side), floor(fi / side)) + 0.5) / side;
    } else if (uSampling == 2) {
      uv = vec2(float(pcg(id * 2u + 17u)), float(pcg(id * 2u + 912u))) / 4294967296.0;
    } else {
      uv = uvR2;
    }
    float h = fract(rnd * 7.31);
    vec3 n, np;
    lp = evalLocal(uv, rnd, uTime, stagger(uMorph, h), n);
    vec3 lpp = evalLocal(uv, rnd, uTime - uDt, stagger(uMorphPrev, h), np);
    w = pointerPush((uModel * vec4(lp, 1.0)).xyz);
    wp = pointerPush((uPrevModel * vec4(lpp, 1.0)).xyz);
    nw = normalize(mat3(uModel) * n);
    if (uFlowViz == 1) {
      // Vector-field visualisation: the point's "velocity" is the ambient flow at its position,
      // so glyph rotation shows direction and the speed glyph shows magnitude.
      vec3 flow = uFlowBias + curlNoise(w * uFlow.y + vec3(0.0, uTime * uFlow.z, 0.0) + uSeedV * 0.01) * uFlow.x;
      wp = w - flow * uFlow.w * max(uDt, 1.0 / 60.0);
    }
  }
  vec4 vpos = uView * vec4(w, 1.0);
  vec4 clip = uProj * vpos;
  vec4 clipPrev = uPrevViewProj * vec4(wp, 1.0);
  gl_Position = clip;
  float viewZ = -vpos.z;
  vDepth = clamp(viewZ / uFar, 0.0, 1.0);
  vVel = clip.xy / clip.w - clipPrev.xy / clipPrev.w;
  vSpeed = length(w - wp) / max(uDt, 1e-4);
  vLife = life;
  vec3 vdir = normalize(uCamPos - w);
  float lum;
  if (uLit == 1) {
    float dif = max(dot(nw, uLightDir), 0.0);
    float fre = pow(1.0 - abs(dot(nw, vdir)), 3.0) * uRim;
    lum = uAmbient + dif * uIntensity + fre;
  } else {
    lum = 1.0;
  }
  lum += glow * 1.5;
  if (uSource == 3) lum *= 0.25 + 0.75 * life;
  if (uFade == 1) lum *= smoothstep(0.0, 0.15, life) * smoothstep(1.0, 0.88, life);
  vec3 col = uColor;
  if (uColorBy == 1) col = mix(uColor, uColor2, clamp((viewZ - uRefDist * 0.5) / max(uRefDist, 1e-3), 0.0, 1.0));
  else if (uColorBy == 2) col = mix(uColor, uColor2, rnd);
  else if (uColorBy == 3) col = mix(uColor2, uColor, clamp(lp.y * 0.5 + 0.5, 0.0, 1.0));
  else if (uColorBy == 4) col = mix(uColor2, uColor, life);
  else if (uColorBy == 5) col = mix(uColor2, uColor, clamp(vSpeed * 0.15, 0.0, 1.0));
  else if (uColorBy == 6) col = mix(uColor2, uColor, bodyT);
  if (kind > 0.5) col = uColor2;
  vColor = col * (uLit == 1 ? uLightColor : vec3(1.0));
  vLum = lum * uBrightness * (kind > 0.5 ? 1.6 : 1.0);
  vNrmV = (uView * vec4(nw, 0.0)).xyz;
  vRnd = rnd;
  vRot = uGlyphRotate == 1 ? atan(vVel.y, vVel.x) : uGlyphRotate == 2 ? rnd * 6.2831853 + uTime * (rnd - 0.5) * 3.0 : 0.0;
  float px = uSize * uProjScale / (uOrtho > 0.5 ? 1.0 : max(viewZ, 1e-3));
  px *= kind > 0.5 ? 2.5 : 1.0;
  px = uMode == 2 ? max(px, uMinPx) : max(px, 1.0);
  vSizePx = min(px, uMaxPx);
  gl_PointSize = vSizePx;
}`;

export const POINTS_FIELD_FS = /* glsl */ `${HEADER}
in vec3 vColor;
in float vLum, vDepth, vRnd, vRot, vSpeed, vSizePx, vLife;
in vec3 vNrmV;
in vec2 vVel;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
uniform int uMode, uLines;
void main() {
  float r2 = 0.0;
  if (uLines == 0) {
    vec2 c = gl_PointCoord * 2.0 - 1.0;
    r2 = dot(c, c);
    if (r2 > 1.0) discard;
  }
  gl_FragDepth = vDepth;
  if (uMode == 1) {
    float b = vLum * exp(-r2 * 3.0);
    o0 = vec4(vColor * b, b);
    o1 = vec4(0.0);
    o2 = vec4(0.0);
    return;
  }
  o0 = vec4(vColor * vLum, vLum);
  o1 = vec4(normalize(vNrmV + 1e-6) * 0.5 + 0.5, vDepth);
  o2 = vec4(clamp(vVel * 8.0, -1.0, 1.0) * 0.5 + 0.5, 1.0, 0.0);
}`;

export const POINTS_GLYPH_FS = /* glsl */ `${HEADER}
in vec3 vColor;
in float vLum, vDepth, vRnd, vRot, vSpeed, vSizePx, vLife;
in vec3 vNrmV;
in vec2 vVel;
out vec4 outColor;
uniform sampler2D uAtlas, uFieldDepth, uLut;
uniform vec4 uAtlasInfo; // cols, rows, boxW, boxH
uniform float uAtlasCell, uSpread, uWeight, uDepthRange, uFar;
uniform vec4 uGrid; // origin.xy, size.xy (px)
uniform int uGlyphCount, uLutRow, uGlyphValue, uGlyphMorph;
uniform float uGlyphAspect;

int lut(int i) { return int(texelFetch(uLut, ivec2(i, uLutRow), 0).r * 255.0 + 0.5); }
float glyphSample(int idx, vec2 uv, float lod) {
  uv = clamp(uv, 0.0, 1.0);
  int cols = int(uAtlasInfo.x);
  vec2 cell = vec2(float(idx % cols), float(idx / cols));
  vec2 inCell = 0.5 + (uv - 0.5) * uAtlasInfo.zw;
  return textureLod(uAtlas, (cell + inCell) / uAtlasInfo.xy, lod).r;
}
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }

void main() {
  vec2 fuv = (gl_FragCoord.xy - uGrid.xy) / uGrid.zw;
  float fd = texture(uFieldDepth, fuv).a;
  if (vDepth > fd + 0.002) discard;
  vec2 pc = gl_PointCoord - 0.5;
  if (vRot != 0.0) pc = rot(vRot) * pc;
  vec2 guv = vec2(pc.x / uGlyphAspect, pc.y) + 0.5;
  if (guv.x < 0.0 || guv.x > 1.0 || guv.y < 0.0 || guv.y > 1.0) discard;
  float val;
  if (uGlyphValue == 0) val = clamp(vLum, 0.0, 1.0);
  else if (uGlyphValue == 1) val = 1.0 - clamp(vDepth * uFar / uDepthRange, 0.0, 1.0);
  else if (uGlyphValue == 2) val = vRnd;
  else if (uGlyphValue == 4) val = clamp(vLife, 0.0, 1.0);
  else val = clamp(vSpeed * 0.45, 0.0, 1.0);
  float fi = val * float(uGlyphCount - 1);
  int i0 = int(floor(fi));
  int i1 = min(i0 + 1, uGlyphCount - 1);
  float f = fract(fi);
  float ratio = uAtlasCell * uAtlasInfo.w / max(vSizePx, 1.0);
  float lod = clamp(log2(max(ratio, 1.0)), 0.0, 2.5);
  float s;
  if (uGlyphMorph == 1) s = mix(glyphSample(lut(i0), guv, lod), glyphSample(lut(i1), guv, lod), f);
  else s = glyphSample(lut(f > 0.5 ? i1 : i0), guv, lod);
  float aa = max(ratio / (2.0 * uSpread), 1e-3);
  float a = clamp((s - 0.5 + uWeight) / aa + 0.5, 0.0, 1.0);
  if (a <= 0.004) discard;
  vec3 col = vColor * clamp(vLum, 0.3, 2.5);
  outColor = vec4(col * a, a);
}`;
