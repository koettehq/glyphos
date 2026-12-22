/**
 * Parametric surfaces and volumetric distributions evaluated entirely on the GPU from
 * gl_VertexID: no vertex buffers, no per-frame CPU→GPU transfer, any point count.
 * Each surface maps (uv ∈ [0,1]², rnd ∈ [0,1), k: vec4) → position, and has a normal rule.
 */
import { num, type NumberParam } from '../scene/params';

export interface SurfaceDef {
  id: string;
  index: number; // GLSL switch id — stable, part of the file format semantics
  label: string;
  kind: 'surface' | 'volume' | 'curve';
  params: NumberParam[]; // key without prefix, max 4
}

const p = (key: string, label: string, def: number, min: number, max: number, step = 0.01): NumberParam =>
  num(key, label, def, min, max, { step });

export const SURFACES: SurfaceDef[] = [
  { id: 'sphere', index: 0, label: 'Sphere', kind: 'surface', params: [p('radius', 'Radius', 1, 0.05, 20)] },
  { id: 'torus', index: 1, label: 'Torus', kind: 'surface', params: [p('major', 'Major radius', 1, 0.1, 10), p('minor', 'Minor radius', 0.35, 0.01, 5)] },
  {
    id: 'torusknot',
    index: 2,
    label: 'Torus knot',
    kind: 'curve',
    params: [p('p', 'P', 2, 1, 9, 1), p('q', 'Q', 3, 1, 9, 1), p('radius', 'Radius', 1.1, 0.1, 10), p('tube', 'Tube', 0.18, 0.005, 2)],
  },
  {
    id: 'supershape',
    index: 3,
    label: 'Supershape',
    kind: 'surface',
    params: [p('m', 'Symmetry m', 6, 0, 20, 0.1), p('n1', 'n1', 0.8, 0.05, 10), p('n2', 'n2', 1.2, 0.05, 10), p('n3', 'n3', 1.2, 0.05, 10)],
  },
  { id: 'mobius', index: 4, label: 'Möbius strip', kind: 'surface', params: [p('radius', 'Radius', 1, 0.1, 10), p('width', 'Width', 0.7, 0.05, 5)] },
  { id: 'klein', index: 5, label: 'Klein bottle (fig-8)', kind: 'surface', params: [p('radius', 'Radius', 1.6, 0.5, 10)] },
  {
    id: 'galaxy',
    index: 6,
    label: 'Spiral galaxy (artistic)',
    kind: 'volume',
    params: [p('arms', 'Arms', 3, 1, 8, 1), p('twist', 'Twist', 3.2, 0, 12), p('radius', 'Radius', 3, 0.2, 30), p('thick', 'Thickness', 0.35, 0, 3)],
  },
  { id: 'ball', index: 7, label: 'Ball (volume)', kind: 'volume', params: [p('radius', 'Radius', 1, 0.05, 50)] },
  { id: 'plane', index: 8, label: 'Plane', kind: 'surface', params: [p('size', 'Size', 6, 0.1, 50)] },
  {
    id: 'spiral',
    index: 9,
    label: 'Helix strands',
    kind: 'curve',
    params: [p('strands', 'Strands', 2, 1, 8, 1), p('turns', 'Turns', 3, 0.2, 20, 0.1), p('radius', 'Radius', 0.6, 0.05, 5), p('height', 'Height', 3, 0.1, 20)],
  },
];

export const SURFACE_MAP: Record<string, SurfaceDef> = Object.fromEntries(SURFACES.map((s) => [s.id, s]));

export function surfaceDef(id: string): SurfaceDef {
  return SURFACE_MAP[id] ?? SURFACE_MAP.sphere;
}

export const GLSL_SURFACES = /* glsl */ `
const float TAU = 6.28318530718;

vec3 knotCurve(float t, vec4 k) {
  float r = cos(k.y * t) + 2.0;
  return vec3(r * cos(k.x * t), -sin(k.y * t), r * sin(k.x * t)) * (k.z / 3.0);
}
float superR(float a, float m, float n1, float n2, float n3) {
  float t1 = pow(abs(cos(m * a * 0.25)), n2);
  float t2 = pow(abs(sin(m * a * 0.25)), n3);
  return pow(max(t1 + t2, 1e-6), -1.0 / n1);
}

// Returns position; 'center' receives the tube/core centre used for analytic normals.
vec3 surfPos(int id, vec2 uv, float rnd, vec4 k, out vec3 center) {
  center = vec3(0.0);
  if (id == 0) {
    float th = TAU * uv.x, z = 2.0 * uv.y - 1.0, r = sqrt(max(0.0, 1.0 - z * z));
    return vec3(r * cos(th), z, r * sin(th)) * k.x;
  } else if (id == 1) {
    float th = TAU * uv.x, ph = TAU * uv.y;
    center = vec3(cos(th), 0.0, sin(th)) * k.x;
    return vec3((k.x + k.y * cos(ph)) * cos(th), k.y * sin(ph), (k.x + k.y * cos(ph)) * sin(th));
  } else if (id == 2) {
    float t = TAU * uv.x, ph = TAU * uv.y;
    vec3 c = knotCurve(t, k);
    vec3 T = normalize(knotCurve(t + 1e-3, k) - knotCurve(t - 1e-3, k));
    vec3 N = c - dot(c, T) * T;
    N = length(N) > 1e-5 ? normalize(N) : vec3(0.0, 1.0, 0.0);
    vec3 B = cross(T, N);
    center = c;
    return c + k.w * (cos(ph) * N + sin(ph) * B);
  } else if (id == 3) {
    float th = (uv.x * 2.0 - 1.0) * 3.14159265, ph = (uv.y - 0.5) * 3.14159265;
    float r1 = superR(th, k.x, k.y, k.z, k.w);
    float r2 = superR(ph, k.x, k.y, k.z, k.w);
    return vec3(r1 * cos(th) * r2 * cos(ph), r2 * sin(ph), r1 * sin(th) * r2 * cos(ph)) * 0.8;
  } else if (id == 4) {
    float u = TAU * uv.x, v = (uv.y - 0.5) * k.y;
    float s = k.x + v * cos(u * 0.5);
    return vec3(s * cos(u), v * sin(u * 0.5), s * sin(u));
  } else if (id == 5) {
    float u = TAU * uv.x, v = TAU * uv.y;
    float a = k.x + cos(u * 0.5) * sin(v) - sin(u * 0.5) * sin(2.0 * v);
    return vec3(a * cos(u), sin(u * 0.5) * sin(v) + cos(u * 0.5) * sin(2.0 * v), a * sin(u)) * 0.6;
  } else if (id == 6) {
    if (fract(rnd * 5.31) < 0.16) {
      vec3 d = normalize(hash33(vec3(rnd * 91.0, uv * 37.0)) - 0.5 + 1e-4);
      return d * k.z * 0.16 * sqrt(hash11(rnd * 313.7)) * vec3(1.0, 0.55, 1.0);
    }
    float arms = max(1.0, floor(k.x + 0.5));
    float r = k.z * pow(uv.y, 1.6) + 0.02;
    float arm = floor(uv.x * arms);
    float ang = arm / arms * TAU + k.y * log(1.0 + r * 3.0 / k.z);
    ang += (rnd - 0.5) * 1.1 / (1.0 + r * 1.2) + (hash11(rnd * 91.7) - 0.5) * 0.35;
    float rr = r * (1.0 + (hash11(rnd * 13.1) - 0.5) * 0.18);
    float y = (hash11(rnd * 7.7) - 0.5) * k.w * exp(-r * 1.6 / k.z);
    return vec3(cos(ang) * rr, y, sin(ang) * rr);
  } else if (id == 7) {
    float th = TAU * uv.x, z = 2.0 * uv.y - 1.0, r = sqrt(max(0.0, 1.0 - z * z));
    return vec3(r * cos(th), z, r * sin(th)) * k.x * pow(rnd, 0.3333);
  } else if (id == 8) {
    return vec3((uv.x - 0.5) * k.x, 0.0, (uv.y - 0.5) * k.x);
  } else {
    float strands = max(1.0, floor(k.x + 0.5));
    float sx = uv.x * strands;
    float strand = floor(sx);
    float tube = fract(sx) * TAU;
    float a = TAU * (k.y * uv.y + strand / strands);
    vec3 radial = vec3(cos(a), 0.0, sin(a));
    center = radial * k.z + vec3(0.0, (uv.y - 0.5) * k.w, 0.0);
    float tr = 0.035 * k.w;
    return center + tr * (cos(tube) * radial + sin(tube) * vec3(0.0, 1.0, 0.0));
  }
}

vec3 surfNormal(int id, vec2 uv, float rnd, vec4 k, vec3 pos, vec3 center) {
  if (id == 0 || id == 7) return normalize(pos + 1e-6);
  if (id == 1 || id == 2 || id == 9) return normalize(pos - center + 1e-6);
  if (id == 6 || id == 8) return vec3(0.0, 1.0, 0.0);
  vec3 c;
  const float e = 1e-3;
  vec3 du = surfPos(id, uv + vec2(e, 0.0), rnd, k, c) - pos;
  vec3 dv = surfPos(id, uv + vec2(0.0, e), rnd, k, c) - pos;
  vec3 n = cross(dv, du);
  float l = length(n);
  if (l < 1e-10) return normalize(pos + 1e-6);
  n /= l;
  if (id == 3 && dot(n, pos) < 0.0) n = -n;
  return n;
}
`;
