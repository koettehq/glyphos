/**
 * Stylize-stage shaders: value extraction (mapping + tone + edges) and compose
 * (value → glyphs / braille / blocks / halftone / palette pixels).
 */
import { GLSL_HASH } from '../gpu/glsl-common';

const HEADER = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
`;

/** Value pass: runs at field resolution. Output RGBA8: (value, edge strength, edge dir/3, coverage). */
export const VALUE_FS = /* glsl */ `${HEADER}
uniform sampler2D uF0, uF1, uF2;
uniform int uMapping, uInvert, uEdges;
uniform float uExposure, uContrast, uGamma, uBlack, uFar, uDepthRange, uVelGain, uEdgeDepth, uEdgeNormal;
out vec4 outV;

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  ivec2 sz = textureSize(uF0, 0);
  vec4 f0 = texelFetch(uF0, c, 0), f1 = texelFetch(uF1, c, 0), f2 = texelFetch(uF2, c, 0);
  bool surf = f1.a < 0.9999;
  float lum = max(f0.a, 0.0);
  bool hit = surf || lum > 1e-4;
  float depthW = f1.a * uFar;
  float v;
  if (uMapping == 0) v = lum;
  else if (uMapping == 1) v = surf ? 1.0 - clamp(depthW / uDepthRange, 0.0, 1.0) : lum * 0.5;
  else if (uMapping == 2) v = surf ? clamp(f1.z * 2.0 - 1.0, 0.0, 1.0) : lum;
  else if (uMapping == 3) v = surf ? f2.z : lum;
  else if (uMapping == 4) {
    vec2 vel = (f2.xy - 0.5) * 0.25;
    v = surf ? clamp(length(vel) * uVelGain * 30.0, 0.0, 1.0) : 0.0;
  } else v = lum * (1.0 - clamp(depthW / uDepthRange, 0.0, 1.0) * 0.85);

  v = max(v * uExposure - uBlack, 0.0) / (1.0 - uBlack);
  v = (v - 0.5) * uContrast + 0.5;
  v = pow(clamp(v, 0.0, 1.0), uGamma);
  if (!hit) v = 0.0;
  if (uInvert == 1) v = 1.0 - v;

  float e = 0.0, dir = 0.0;
  if (uEdges == 1) {
    float d[9];
    vec3 n[9];
    int k = 0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec4 t = texelFetch(uF1, clamp(c + ivec2(x, y), ivec2(0), sz - 1), 0);
        d[k] = t.a;
        n[k] = t.a < 0.9999 ? t.xyz * 2.0 - 1.0 : vec3(0.0, 0.0, 1.0);
        k++;
      }
    }
    float gx = (d[2] + 2.0 * d[5] + d[8]) - (d[0] + 2.0 * d[3] + d[6]);
    float gy = (d[6] + 2.0 * d[7] + d[8]) - (d[0] + 2.0 * d[1] + d[2]);
    float gd = length(vec2(gx, gy)) * uFar * uEdgeDepth * 0.04;
    float gn = 0.0;
    for (int i = 0; i < 9; i++) gn = max(gn, 1.0 - dot(n[i], n[4]));
    gn *= uEdgeNormal * 1.5;
    e = clamp(max(gd, gn), 0.0, 1.0);
    vec2 g = vec2(gx, gy);
    if (dot(g, g) < 1e-10) g = n[4].xy;
    float ang = atan(g.y, g.x) + 1.5707963;
    ang = mod(ang + 0.39269908, 3.14159265);
    dir = min(floor(ang / 0.78539816), 3.0);
  }
  outV = vec4(v, e, dir / 3.0, hit ? 1.0 : 0.0);
}`;

export const COMPOSE_FS = /* glsl */ `${HEADER}
uniform sampler2D uValue, uF0, uIndex, uThresh, uAtlas, uLut;
uniform int uMode, uUseIndex, uDitherMode, uThreshSize, uTemporal, uLevels, uGlyphMorph, uEdges, uColorMode, uHalftoneShape, uPaletteMode, uPaletteSize;
uniform vec4 uGrid; // origin.xy (px), cell size .zw (px)
uniform ivec2 uCells;
uniform float uDitherStrength, uDitherScale, uDitherFrame, uAdaptive;
uniform vec4 uAtlasInfo;
uniform float uAtlasCell, uSpread, uWeight, uEdgeThreshold;
uniform ivec4 uEdgeGlyphs;
uniform vec3 uFg, uLow, uBg;
uniform float uBgFill, uSaturation, uValueTint, uScramble, uScrambleSeed;
uniform float uHalftoneAngle, uHalftoneScale, uDotSize;
uniform vec3 uPalette[8];
out vec4 outColor;

${GLSL_HASH}

int lut(int i) { return int(texelFetch(uLut, ivec2(i, 0), 0).r * 255.0 + 0.5); }

float glyphSample(int idx, vec2 uv, float lod) {
  uv = clamp(uv, 0.0, 1.0);
  int cols = int(uAtlasInfo.x);
  vec2 cell = vec2(float(idx % cols), float(idx / cols));
  vec2 inCell = 0.5 + (uv - 0.5) * uAtlasInfo.zw;
  return textureLod(uAtlas, (cell + inCell) / uAtlasInfo.xy, lod).r;
}

float thresholdAt(ivec2 c) {
  if (uDitherMode == 0) return 0.5;
  vec2 pc = floor(vec2(c) / uDitherScale);
  if (uDitherMode == 1) {
    vec2 shift = uTemporal == 1 ? vec2(floor(uDitherFrame * 7.0), floor(uDitherFrame * 3.0)) : vec2(0.0);
    ivec2 tc = ivec2(mod(pc + shift, float(uThreshSize)));
    float t = texelFetch(uThresh, tc, 0).r;
    if (uTemporal == 1) t = fract(t + uDitherFrame * 0.61803398);
    return t;
  }
  if (uDitherMode == 2) return hash12(pc + uDitherFrame * vec2(17.31, 51.73) + 0.5);
  vec2 q = pc + (uTemporal == 1 ? vec2(uDitherFrame * 5.588238) : vec2(0.0));
  return fract(52.9829189 * fract(0.06711056 * q.x + 0.00583715 * q.y));
}

float levelAt(ivec2 c, vec4 V) {
  if (uUseIndex == 1) return floor(texelFetch(uIndex, c, 0).r * 255.0 + 0.5);
  float L = float(uLevels - 1);
  float s = uDitherStrength * (1.0 - uAdaptive * V.g);
  return clamp(floor(V.r * L + (thresholdAt(c) - 0.5) * s + 0.5), 0.0, L);
}

vec3 chroma(vec3 rgb) {
  float m = max(max(rgb.r, rgb.g), rgb.b);
  vec3 c = m > 1e-4 ? rgb / m : vec3(0.0);
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  return mix(vec3(l), c, uSaturation);
}

vec3 inkColor(float v, vec3 src) {
  vec3 base = uColorMode == 0 ? uFg : uColorMode == 1 ? chroma(src) : mix(uLow, uFg, v);
  return base * mix(1.0, 0.25 + 0.75 * v, uValueTint);
}

vec3 cellBackground(float v, vec3 src) {
  vec3 base = uColorMode == 1 ? chroma(src) : uColorMode == 2 ? mix(uLow, uFg, v) : uFg;
  return mix(uBg, base * v * 0.45, uBgFill);
}

void main() {
  vec2 px = gl_FragCoord.xy - uGrid.xy;
  vec2 gridSize = vec2(uCells) * uGrid.zw;
  if (uMode != 3 && (px.x < 0.0 || px.y < 0.0 || px.x >= gridSize.x || px.y >= gridSize.y)) {
    outColor = vec4(uBg, 1.0);
    return;
  }
  vec3 color = uBg;
  if (uMode == 0) {
    // ---- ASCII glyphs
    ivec2 cell = ivec2(floor(px / uGrid.zw));
    vec2 local = fract(px / uGrid.zw);
    vec4 V = texelFetch(uValue, cell, 0);
    vec3 src = texelFetch(uF0, cell, 0).rgb;
    float L = float(uLevels - 1);
    float ratio = uAtlasCell * uAtlasInfo.w / uGrid.w;
    float lod = clamp(log2(max(ratio, 1.0)), 0.0, 2.5);
    vec2 guv = vec2(local.x, 1.0 - local.y);
    float sd;
    float lv = V.r;
    if (uEdges == 1 && V.g > uEdgeThreshold) {
      sd = glyphSample(uEdgeGlyphs[int(V.b * 3.0 + 0.5)], guv, lod);
    } else if (uGlyphMorph == 1 && uUseIndex == 0 && uDitherMode == 0) {
      float fi = V.r * L;
      int i0 = int(floor(fi));
      sd = mix(glyphSample(lut(i0), guv, lod), glyphSample(lut(min(i0 + 1, uLevels - 1)), guv, lod), fract(fi));
    } else {
      float lvl = levelAt(cell, V);
      lv = lvl / max(L, 1.0);
      sd = glyphSample(lut(int(lvl)), guv, lod);
    }
    if (uScramble > 0.0) {
      float h = hash12(vec2(cell) + uScrambleSeed);
      if (h < uScramble) {
        int r = 1 + int(hash12(vec2(cell) * 1.7 + uScrambleSeed * 3.1) * L);
        sd = glyphSample(lut(min(r, uLevels - 1)), guv, lod);
      }
    }
    float aa = max(ratio / (2.0 * uSpread), 1e-3);
    float a = clamp((sd - 0.5 + uWeight) / aa + 0.5, 0.0, 1.0);
    color = mix(cellBackground(V.r, src), inkColor(max(lv, V.r * 0.5), src), a);
  } else if (uMode == 1 || uMode == 2) {
    // ---- Braille (2×4 dots) / quadrant blocks (2×2)
    ivec2 cell = ivec2(floor(px / uGrid.zw));
    vec2 local = fract(px / uGrid.zw);
    int sx = local.x < 0.5 ? 0 : 1;
    ivec2 sub;
    float a;
    if (uMode == 1) {
      int syTop = clamp(int(floor((1.0 - local.y) * 4.0)), 0, 3);
      sub = ivec2(cell.x * 2 + sx, cell.y * 4 + (3 - syTop));
      vec2 center = vec2((float(sx) + 0.5) / 2.0, (float(syTop) + 0.5) / 4.0);
      vec2 d = (vec2(local.x, 1.0 - local.y) - center) * uGrid.zw;
      float radius = uDotSize * 0.5 * min(uGrid.z * 0.5, uGrid.w * 0.25);
      a = clamp(radius - length(d) + 0.5, 0.0, 1.0);
    } else {
      sub = ivec2(cell.x * 2 + sx, cell.y * 2 + (local.y >= 0.5 ? 1 : 0));
      a = 1.0;
    }
    vec4 V = texelFetch(uValue, sub, 0);
    vec3 src = texelFetch(uF0, sub, 0).rgb;
    float on = levelAt(sub, V) >= 1.0 ? 1.0 : 0.0;
    color = mix(cellBackground(V.r, src), inkColor(max(V.r, 0.6), src), a * on);
  } else if (uMode == 3) {
    // ---- Halftone screen (rotated grid, AM dots/lines/squares)
    float ang = radians(uHalftoneAngle);
    mat2 R = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
    vec2 pr = R * px;
    float cs = uGrid.w;
    vec2 centerR = (floor(pr / cs) + 0.5) * cs;
    vec2 center = transpose(R) * centerR;
    vec2 fsz = vec2(textureSize(uValue, 0));
    vec2 fuv = center / gridSize;
    vec4 V = vec4(0.0);
    vec3 src = vec3(0.0);
    if (fuv.x >= 0.0 && fuv.y >= 0.0 && fuv.x < 1.0 && fuv.y < 1.0) {
      ivec2 fc = ivec2(fuv * fsz);
      V = texelFetch(uValue, fc, 0);
      src = texelFetch(uF0, fc, 0).rgb;
    }
    vec2 q = pr - centerR;
    float v = V.r, a;
    if (uHalftoneShape == 0) a = clamp(sqrt(v) * cs * 0.7071 * uHalftoneScale - length(q) + 0.5, 0.0, 1.0);
    else if (uHalftoneShape == 1) a = clamp(v * cs * 0.5 * uHalftoneScale - abs(q.y) + 0.5, 0.0, 1.0);
    else a = clamp(sqrt(v) * cs * 0.5 * uHalftoneScale - max(abs(q.x), abs(q.y)) + 0.5, 0.0, 1.0);
    color = mix(cellBackground(v, src), inkColor(max(v, 0.6), src), a);
  } else {
    // ---- Pixel dither with palette
    ivec2 cell = ivec2(floor(px / uGrid.zw));
    vec4 V = texelFetch(uValue, cell, 0);
    vec3 src = texelFetch(uF0, cell, 0).rgb;
    float L = float(uLevels - 1);
    if (uPaletteMode == 1 && uUseIndex == 0) {
      vec3 c = chroma(src) * V.r;
      float t = thresholdAt(cell);
      float s = uDitherStrength * (1.0 - uAdaptive * V.g);
      color = clamp(floor(c * L + (t - 0.5) * s + 0.5), 0.0, L) / L;
    } else {
      float lvl = levelAt(cell, V);
      if (uPaletteMode == 2) color = uPalette[int(lvl)];
      else if (uPaletteMode == 1) color = chroma(src) * (lvl / L);
      else color = mix(uBg, uFg, lvl / L);
    }
  }
  outColor = vec4(color, 1.0);
}`;
