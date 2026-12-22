/** Post-processing shaders (non-destructive stack). All run as fullscreen passes. */
import { GLSL_HASH } from '../gpu/glsl-common';

const H = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSrc;
uniform vec2 uRes;
uniform float uTime;
`;

export const COPY_FS = `${H}
void main() { outColor = vec4(texture(uSrc, vUv).rgb, 1.0); }`;

export const FEEDBACK_FS = `${H}
uniform sampler2D uHist;
uniform float uDecay, uZoom, uRotate;
uniform int uBlend;
void main() {
  vec2 c = vUv - 0.5;
  float a = radians(uRotate);
  c = mat2(cos(a), sin(a), -sin(a), cos(a)) * c * (1.0 - uZoom);
  vec3 prev = texture(uHist, c + 0.5).rgb * uDecay;
  vec3 cur = texture(uSrc, vUv).rgb;
  outColor = vec4(uBlend == 0 ? max(cur, prev) : mix(cur, max(cur, prev), uDecay), 1.0);
}`;

export const BRIGHT_FS = `${H}
uniform float uThreshold;
void main() {
  vec2 px = 1.0 / uRes;
  vec3 c = (texture(uSrc, vUv + px * vec2(-0.5, -0.5)).rgb + texture(uSrc, vUv + px * vec2(0.5, -0.5)).rgb +
            texture(uSrc, vUv + px * vec2(-0.5, 0.5)).rgb + texture(uSrc, vUv + px * vec2(0.5, 0.5)).rgb) * 0.25;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  outColor = vec4(c * smoothstep(uThreshold, uThreshold + 0.25, l), 1.0);
}`;

export const BLUR_FS = `${H}
uniform vec2 uDir;
void main() {
  vec2 d = uDir / uRes;
  vec3 s = texture(uSrc, vUv).rgb * 0.227027;
  s += (texture(uSrc, vUv + d * 1.3846154).rgb + texture(uSrc, vUv - d * 1.3846154).rgb) * 0.3162162;
  s += (texture(uSrc, vUv + d * 3.2307692).rgb + texture(uSrc, vUv - d * 3.2307692).rgb) * 0.0702703;
  outColor = vec4(s, 1.0);
}`;

export const BLOOM_COMBINE_FS = `${H}
uniform sampler2D uBloom;
uniform float uIntensity;
void main() { outColor = vec4(texture(uSrc, vUv).rgb + texture(uBloom, vUv).rgb * uIntensity, 1.0); }`;

export const CHROMATIC_FS = `${H}
uniform float uAmount;
void main() {
  vec2 o = (vUv - 0.5) * uAmount;
  outColor = vec4(texture(uSrc, vUv + o).r, texture(uSrc, vUv).g, texture(uSrc, vUv - o).b, 1.0);
}`;

export const CRT_FS = `${H}
uniform float uScan, uCurv, uVig, uFlicker, uNoise;
${GLSL_HASH}
void main() {
  vec2 c = vUv * 2.0 - 1.0;
  c *= 1.0 + uCurv * dot(c.yx, c.yx);
  vec2 uv = c * 0.5 + 0.5;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { outColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  vec3 col = texture(uSrc, uv).rgb;
  float sl = 0.5 + 0.5 * cos(gl_FragCoord.y * 3.14159265);
  col *= 1.0 - uScan * 0.6 * sl;
  col *= 1.0 - uVig * dot(c, c) * 0.35;
  col *= 1.0 - uFlicker * hash11(floor(uTime * 60.0));
  col += (hash12(gl_FragCoord.xy + fract(uTime) * 917.0) - 0.5) * uNoise;
  outColor = vec4(col, 1.0);
}`;

export const GLITCH_FS = `${H}
uniform float uAmount, uRate, uBlock;
${GLSL_HASH}
void main() {
  float t = floor(uTime * uRate);
  float row = floor(gl_FragCoord.y / uBlock);
  float r = hash12(vec2(row, t));
  vec2 uv = vUv;
  float glitchOn = step(1.0 - uAmount * 0.35, r);
  float shift = (hash12(vec2(t, row * 1.3)) - 0.5) * 0.12 * uAmount * glitchOn;
  uv.x = fract(uv.x + shift);
  vec3 col = texture(uSrc, uv).rgb;
  if (glitchOn > 0.5) {
    col.r = texture(uSrc, uv + vec2(0.006 * uAmount, 0.0)).r;
    col.b = texture(uSrc, uv - vec2(0.006 * uAmount, 0.0)).b;
  }
  outColor = vec4(col, 1.0);
}`;
