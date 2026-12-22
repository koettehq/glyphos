/**
 * SDF scene compiler: turns the ordered list of visible SDF objects into GLSL.
 *
 *  - Structural params (shape, operator) are baked into code.
 *  - Everything else is a per-object uniform block (no recompilation on slider changes):
 *      uInv{i}  mat4  world → local (rigid part)
 *      uA{i}    vec4  (scale, blend k, emissive, specular)
 *      uB{i}    vec4  (displace amount, displace freq, displace speed, twist)
 *      uK{i}    vec4  shape parameters
 *      uC{i}    vec4  (color.rgb, color mode)
 *      uE{i}    vec4  (color2.rgb, color scale)
 *  - Output is deterministic: identical structure ⇒ identical source ⇒ program cache hit.
 */
import { SDF_HELPERS, shapeDef } from './sdf-library';
import { P } from '../scene/params';
import type { SceneObject } from '../scene/document';

export interface CompiledSdf {
  /** GLSL declarations + mapD/mapM, to be embedded in the raymarch shader. */
  glsl: string;
  /** Object ids in evaluation order (index i ↔ uniforms with suffix i). */
  objectIds: string[];
  structuralKey: string;
}

export const SDF_OPS_GLSL = /* glsl */ `
struct Mat { vec3 col; float em; float spec; float id; };

float opAdd(float d, float o, float k) {
  if (k <= 0.0) return min(d, o);
  float h = clamp(0.5 + 0.5 * (o - d) / k, 0.0, 1.0);
  return mix(o, d, h) - k * h * (1.0 - h);
}
float opSub(float d, float o, float k) {
  if (k <= 0.0) return max(d, -o);
  float h = clamp(0.5 - 0.5 * (d + o) / k, 0.0, 1.0);
  return mix(d, -o, h) + k * h * (1.0 - h);
}
float opInt(float d, float o, float k) {
  if (k <= 0.0) return max(d, o);
  float h = clamp(0.5 - 0.5 * (o - d) / k, 0.0, 1.0);
  return mix(o, d, h) + k * h * (1.0 - h);
}
void matAdd(inout float d, inout Mat m, float o, Mat mo, float k) {
  if (k <= 0.0) { if (o < d) { d = o; m = mo; } return; }
  float h = clamp(0.5 + 0.5 * (o - d) / k, 0.0, 1.0);
  d = mix(o, d, h) - k * h * (1.0 - h);
  m.col = mix(mo.col, m.col, h);
  m.em = mix(mo.em, m.em, h);
  m.spec = mix(mo.spec, m.spec, h);
  m.id = h > 0.5 ? m.id : mo.id;
}
vec3 objLocal(vec3 p, mat4 inv, float twist) {
  vec3 q = (inv * vec4(p, 1.0)).xyz;
  if (twist != 0.0) q.xz = rot2(q.y * twist) * q.xz;
  return q;
}
float displaceN(vec3 q, vec4 b) {
  if (b.x == 0.0) return 0.0;
  return b.x * snoise(q * b.y + vec3(0.0, uTime * b.z, 0.0) + uSeedV);
}
// Round cone (tapered capsule) — Inigo Quilez (MIT).
float sdRoundCone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a;
  float l2 = dot(ba, ba);
  float rr = r1 - r2;
  float a2 = l2 - rr * rr;
  if (l2 < 1e-8 || a2 <= 1e-8) return min(length(p - a) - r1, length(p - b) - r2);
  float il2 = 1.0 / l2;
  vec3 pa = p - a;
  float y = dot(pa, ba);
  float z = y - l2;
  vec3 xv = pa * l2 - ba * y;
  float x2 = dot(xv, xv);
  float y2 = y * y * l2;
  float z2 = z * z * l2;
  float k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
  if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

// Capsule sets (creatures): row 0 = segments (3 texels), row 1 = groups (bound, range).
// Groups whose bound cannot affect the smooth union are skipped.
float capDist(sampler2D tex, int groups, vec4 B, float k, vec3 p) {
  float bd = length(p - B.xyz) - B.w;
  if (bd > 0.3 + k) return bd;
  float d = 1e10;
  for (int g = 0; g < 96; g++) {
    if (g >= groups) break;
    vec4 gb = texelFetch(tex, ivec2(g * 2, 1), 0);
    if (length(p - gb.xyz) - gb.w > d + k) continue;
    vec4 gr = texelFetch(tex, ivec2(g * 2 + 1, 1), 0);
    int s1 = int(gr.y + 0.5);
    for (int s = int(gr.x + 0.5); s < s1; s++) {
      vec4 a = texelFetch(tex, ivec2(s * 3, 0), 0);
      vec4 b = texelFetch(tex, ivec2(s * 3 + 1, 0), 0);
      d = opAdd(d, sdRoundCone(p, a.xyz, b.xyz, a.w, b.w), k);
    }
  }
  return d;
}
float capMat(sampler2D tex, int groups, vec4 B, vec4 A, vec3 C, vec3 E, float id, vec3 p, out Mat m) {
  m = Mat(C, 0.0, A.z, id);
  float bd = length(p - B.xyz) - B.w;
  if (bd > 0.3 + A.x) return bd;
  float d = 1e10;
  for (int g = 0; g < 96; g++) {
    if (g >= groups) break;
    vec4 gb = texelFetch(tex, ivec2(g * 2, 1), 0);
    if (length(p - gb.xyz) - gb.w > d + A.x) continue;
    vec4 gr = texelFetch(tex, ivec2(g * 2 + 1, 1), 0);
    int s1 = int(gr.y + 0.5);
    for (int s = int(gr.x + 0.5); s < s1; s++) {
      vec4 a = texelFetch(tex, ivec2(s * 3, 0), 0);
      vec4 b = texelFetch(tex, ivec2(s * 3 + 1, 0), 0);
      vec4 t = texelFetch(tex, ivec2(s * 3 + 2, 0), 0);
      Mat ms = Mat(A.w > 0.5 ? mix(E, C, t.x) : C, A.y * t.y, A.z, id);
      matAdd(d, m, sdRoundCone(p, a.xyz, b.xyz, a.w, b.w), ms, A.x);
    }
  }
  return d;
}

vec3 objColor(vec3 q, float s, vec4 C, vec4 E, vec4 K) {
  int mode = int(C.w + 0.5);
  if (mode == 0) return C.rgb;
  float f;
  if (mode == 1) f = q.y / s * 0.5 * E.w + 0.5;
  else if (mode == 2) f = ((length(q) / s - K.x) / max(K.y, 1e-3) - 0.5) * E.w + 0.5;
  else if (mode == 4) {
    // Lit windows on facades: a grid of cells, randomly on.
    vec3 w = q * E.w;
    vec3 id = floor(w);
    float facade = step(0.15, fract(w.y)) * step(0.2, fract(w.x + w.z));
    f = facade * step(0.55, hash12(id.xy + id.zy * 3.1));
  } else f = snoise(q * E.w + uSeedV) * 0.5 + 0.5;
  return mix(E.rgb, C.rgb, clamp(f, 0.0, 1.0));
}
`;

export function sdfStructuralKey(objects: SceneObject[], capsuleSets = 0): string {
  return objects.map((o) => `${P.str(o.params, 'shape')}:${P.str(o.params, 'op')}`).join('|') + `#caps${capsuleSets}`;
}

/**
 * @param capsuleSets number of creature capsule sets rendered as solids. Set i uses uniforms
 *   uCap{i} (sampler), uCapG{i} (group count), uCapB{i} (bound), uCapA{i} (k, emissive, specular,
 *   gradient flag), uCapC{i}/uCapE{i} (colors); it is hard-unioned with the scene.
 */
export function compileSdfScene(objects: SceneObject[], capsuleSets = 0): CompiledSdf {
  const shapes = new Set<string>();
  const decl: string[] = [];
  const dBody: string[] = [];
  const mBody: string[] = [];
  objects.forEach((o, i) => {
    const shape = shapeDef(P.str(o.params, 'shape', 'sphere'));
    shapes.add(shape.id);
    const op = P.str(o.params, 'op', 'add');
    decl.push(`uniform mat4 uInv${i}; uniform vec4 uA${i}; uniform vec4 uB${i}; uniform vec4 uK${i}; uniform vec4 uC${i}; uniform vec4 uE${i};`);
    const eval_ = `vec3 q = objLocal(p, uInv${i}, uB${i}.w); float o = sd_${shape.id}(q / uA${i}.x, uK${i}) * uA${i}.x + displaceN(q, uB${i});`;
    const dOp = op === 'subtract' ? 'opSub' : op === 'intersect' ? 'opInt' : 'opAdd';
    dBody.push(`  { ${eval_} d = ${dOp}(d, o, uA${i}.y); }`);
    if (op === 'add') {
      mBody.push(
        `  { ${eval_} Mat mo = Mat(objColor(q, uA${i}.x, uC${i}, uE${i}, uK${i}), uA${i}.z, uA${i}.w, ${i}.0); matAdd(d, m, o, mo, uA${i}.y); }`,
      );
    } else {
      mBody.push(`  { ${eval_} d = ${dOp}(d, o, uA${i}.y); }`);
    }
  });
  for (let i = 0; i < capsuleSets; i++) {
    decl.push(`uniform sampler2D uCap${i}; uniform int uCapG${i}; uniform vec4 uCapB${i}; uniform vec4 uCapA${i}; uniform vec3 uCapC${i}; uniform vec3 uCapE${i};`);
    dBody.push(`  d = min(d, capDist(uCap${i}, uCapG${i}, uCapB${i}, uCapA${i}.x, p));`);
    mBody.push(`  { Mat mc; float dc = capMat(uCap${i}, uCapG${i}, uCapB${i}, uCapA${i}, uCapC${i}, uCapE${i}, ${100 + i}.0, p, mc); if (dc < d) { d = dc; m = mc; } }`);
  }
  const shapeFns = [...shapes].map((id) => shapeDef(id).glsl).join('\n');
  const glsl = [
    SDF_HELPERS,
    shapeFns,
    SDF_OPS_GLSL,
    decl.join('\n'),
    'float mapD(vec3 p) {',
    '  float d = 1e10;',
    ...dBody,
    '  return d;',
    '}',
    'float mapM(vec3 p, out Mat m) {',
    '  float d = 1e10;',
    '  m = Mat(vec3(0.8), 0.0, 0.3, 0.0);',
    ...mBody,
    '  return d;',
    '}',
  ].join('\n');
  return { glsl, objectIds: objects.map((o) => o.id), structuralKey: sdfStructuralKey(objects, capsuleSets) };
}
