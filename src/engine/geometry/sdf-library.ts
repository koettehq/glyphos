/**
 * Signed distance primitives. Each shape declares up to 4 parameters (mapped to vec4 k)
 * and a GLSL function `float sd_<id>(vec3 p, vec4 k)` evaluated in object-local space.
 * `exact: false` marks bounds that are not true Euclidean distances (the raymarcher
 * relaxes its step for them).
 */
import { num, type NumberParam } from '../scene/params';

export interface SdfShapeDef {
  id: string;
  label: string;
  params: NumberParam[]; // max 4 → k.x..k.w
  glsl: string;
  exact: boolean;
  category: 'primitive' | 'fractal' | 'procedural';
}

const sp = (key: string, label: string, def: number, min: number, max: number, step = 0.01) =>
  num(`s.${key}`, label, def, min, max, { step, group: 'Shape' });

export const SDF_HELPERS = /* glsl */ `
float sdBox3(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
`;

export const SDF_SHAPES: SdfShapeDef[] = [
  {
    id: 'sphere',
    label: 'Sphere',
    category: 'primitive',
    exact: true,
    params: [sp('radius', 'Radius', 1, 0.05, 5)],
    glsl: `float sd_sphere(vec3 p, vec4 k) { return length(p) - k.x; }`,
  },
  {
    id: 'box',
    label: 'Box',
    category: 'primitive',
    exact: true,
    params: [sp('sx', 'Size X', 0.8, 0.02, 5), sp('sy', 'Size Y', 0.8, 0.02, 5), sp('sz', 'Size Z', 0.8, 0.02, 5), sp('round', 'Rounding', 0.05, 0, 1)],
    glsl: `float sd_box(vec3 p, vec4 k) { vec3 q = abs(p) - k.xyz + k.w; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - k.w; }`,
  },
  {
    id: 'torus',
    label: 'Torus',
    category: 'primitive',
    exact: true,
    params: [sp('major', 'Major radius', 1, 0.1, 5), sp('minor', 'Minor radius', 0.3, 0.02, 2)],
    glsl: `float sd_torus(vec3 p, vec4 k) { vec2 q = vec2(length(p.xz) - k.x, p.y); return length(q) - k.y; }`,
  },
  {
    id: 'octahedron',
    label: 'Octahedron',
    category: 'primitive',
    exact: false,
    params: [sp('size', 'Size', 1, 0.05, 5)],
    glsl: `float sd_octahedron(vec3 p, vec4 k) { p = abs(p); return (p.x + p.y + p.z - k.x) * 0.57735027; }`,
  },
  {
    id: 'capsule',
    label: 'Capsule',
    category: 'primitive',
    exact: true,
    params: [sp('half', 'Half height', 0.6, 0, 5), sp('radius', 'Radius', 0.35, 0.02, 3)],
    glsl: `float sd_capsule(vec3 p, vec4 k) { p.y -= clamp(p.y, -k.x, k.x); return length(p) - k.y; }`,
  },
  {
    id: 'plane',
    label: 'Ground plane',
    category: 'primitive',
    exact: true,
    params: [sp('height', 'Height', 0, -5, 5)],
    glsl: `float sd_plane(vec3 p, vec4 k) { return p.y - k.x; }`,
  },
  {
    id: 'hills',
    label: 'Hills (analytic ground)',
    category: 'procedural',
    exact: false,
    params: [sp('amp', 'Height', 0.4, 0, 4), sp('freq', 'Frequency', 0.6, 0.02, 4)],
    glsl: `float hillsH(vec2 x, vec4 k) {
  vec2 q = x * k.y;
  return k.x * (0.5 * sin(q.x) * cos(q.y * 0.8) + 0.25 * sin(q.x * 2.1 + 1.3) * sin(q.y * 1.7 + 0.4) + 0.125 * cos(q.x * 4.3 - 0.7) * cos(q.y * 3.9 + 2.1));
}
float sd_hills(vec3 p, vec4 k) { return (p.y - hillsH(p.xz, k)) * 0.6; }`,
  },
  {
    id: 'city',
    label: 'City blocks (repeated)',
    category: 'procedural',
    exact: false,
    params: [sp('block', 'Block size', 2, 0.4, 10), sp('height', 'Max height', 6, 0.2, 40, 0.05), sp('street', 'Street width', 0.35, 0.02, 2), sp('empty', 'Empty lots', 0.6, 0, 3)],
    glsl: `float sd_city(vec3 p, vec4 k) {
  vec2 cell = floor(p.xz / k.x);
  vec2 q = mod(p.xz, k.x) - 0.5 * k.x;
  float r = hash12(cell + uSeedV.xz * 0.013);
  float h = 0.25 + pow(r, 3.0) * k.y;
  if (hash12(cell * 1.731 + 7.3) < k.w * 0.25) h = 0.04;
  vec2 hb = vec2(0.5 * k.x - k.z);
  float tower = sdBox3(vec3(q.x, p.y - h, q.y), vec3(hb.x, h, hb.y));
  float spire = sdBox3(vec3(q.x, p.y - 2.0 * h - 0.3 * k.x * r, q.y), vec3(hb.x * 0.25 * step(0.75, r), 0.3 * k.x * r, hb.y * 0.25 * step(0.75, r)));
  float d = min(tower, spire);
  // Neighbour buildings are inset by the street width: never step past the cell border + street.
  float border = 0.5 * k.x - max(abs(q.x), abs(q.y));
  d = min(d, max(border, 0.0) + k.z);
  return min(d, p.y);
}`,
  },
  {
    id: 'gyroid',
    label: 'Gyroid shell',
    category: 'procedural',
    exact: false,
    params: [sp('freq', 'Frequency', 6, 1, 30, 0.1), sp('thick', 'Thickness', 0.04, 0.005, 0.5, 0.005), sp('bound', 'Bound radius', 1.2, 0.2, 5)],
    glsl: `float sd_gyroid(vec3 p, vec4 k) {
  vec3 q = p * k.x;
  float g = abs(dot(sin(q), cos(q.zxy))) / k.x - k.y;
  return max(g * 0.6, length(p) - k.z);
}`,
  },
  {
    id: 'mandelbulb',
    label: 'Mandelbulb',
    category: 'fractal',
    exact: false,
    params: [sp('power', 'Power', 8, 2, 16, 0.01), sp('iter', 'Iterations', 7, 2, 14, 1)],
    glsl: `float sd_mandelbulb(vec3 p, vec4 k) {
  float bound = length(p) - 1.25;
  if (bound > 0.1) return bound;
  vec3 z = p; float dr = 1.0; float r = 0.0;
  int iters = int(k.y);
  for (int i = 0; i < 14; i++) {
    if (i >= iters) break;
    r = length(z);
    if (r > 2.0) break;
    float theta = acos(clamp(z.z / max(r, 1e-6), -1.0, 1.0)) * k.x;
    float phi = atan(z.y, z.x) * k.x;
    dr = pow(r, k.x - 1.0) * k.x * dr + 1.0;
    float zr = pow(r, k.x);
    z = zr * vec3(sin(theta) * cos(phi), sin(phi) * sin(theta), cos(theta)) + p;
  }
  r = max(r, 1e-6);
  return 0.5 * log(r) * r / dr;
}`,
  },
  {
    id: 'menger',
    label: 'Menger sponge',
    category: 'fractal',
    exact: false,
    params: [sp('size', 'Size', 1, 0.1, 5), sp('iter', 'Iterations', 4, 1, 6, 1)],
    glsl: `float sd_menger(vec3 p, vec4 k) {
  vec3 q = p / k.x;
  float d = sdBox3(q, vec3(1.0));
  float sc = 1.0;
  int it = int(k.y);
  for (int m = 0; m < 6; m++) {
    if (m >= it) break;
    vec3 a = mod(q * sc, 2.0) - 1.0;
    sc *= 3.0;
    vec3 r = abs(1.0 - 3.0 * abs(a));
    float da = max(r.x, r.y), db = max(r.y, r.z), dc = max(r.z, r.x);
    float c = (min(da, min(db, dc)) - 1.0) / sc;
    d = max(d, c);
  }
  return d * k.x;
}`,
  },
  {
    id: 'planet',
    label: 'Planet (ridged terrain)',
    category: 'procedural',
    exact: false,
    params: [sp('radius', 'Radius', 1.2, 0.1, 5), sp('amp', 'Relief', 0.12, 0, 1, 0.005), sp('freq', 'Frequency', 2.2, 0.2, 10, 0.05), sp('sea', 'Sea level', 0.3, 0, 1)],
    glsl: `float sd_planet(vec3 p, vec4 k) {
  float r = length(p);
  float outer = k.x + k.y * 1.2;
  if (r > outer + 0.3) return r - outer;
  vec3 n = p / max(r, 1e-5);
  float h = max(ridged(n * k.z + uSeedV, 5), k.w);
  return (r - k.x - h * k.y) * 0.7;
}`,
  },
  {
    id: 'terrain',
    label: 'Terrain (heightfield)',
    category: 'procedural',
    exact: false,
    params: [sp('amp', 'Height', 1.4, 0, 6, 0.01), sp('freq', 'Frequency', 0.35, 0.02, 3, 0.01), sp('ridge', 'Ridged mix', 0.6, 0, 1), sp('water', 'Water level', 0.25, 0, 3)],
    glsl: `float sd_terrain(vec3 p, vec4 k) {
  vec3 q = vec3(p.x * k.y, 0.37, p.z * k.y) + uSeedV;
  // Evaluate only the noise families actually mixed in (each is 5 simplex octaves).
  float hf = k.z < 0.999 ? fbm(q, 5) * 0.5 + 0.5 : 0.0;
  float hr = k.z > 0.001 ? ridged(q * 0.8, 5) : 0.0;
  float h = mix(hf, hr, k.z) * k.x;
  h = max(h, k.w);
  return (p.y - h) * 0.45;
}`,
  },
  {
    id: 'tunnel',
    label: 'Tunnel (interior)',
    category: 'procedural',
    exact: false,
    params: [sp('radius', 'Radius', 1.4, 0.2, 5), sp('wobble', 'Wobble', 0.7, 0, 3), sp('ribs', 'Rib frequency', 2.5, 0, 10, 0.05), sp('speed', 'Flow speed', 3, -20, 20, 0.1)],
    glsl: `vec2 tunnelPath(float z) { return vec2(sin(z * 0.15) + 0.6 * sin(z * 0.071), cos(z * 0.11)); }
float sd_tunnel(vec3 p, vec4 k) {
  float zz = p.z - uTime * k.w;
  vec2 off = (tunnelPath(zz) - tunnelPath(-uTime * k.w)) * k.y;
  vec2 xy = p.xy - off;
  float r = length(xy);
  float ang = atan(xy.y, xy.x);
  float ribs = 0.12 * smoothstep(0.55, 1.0, sin(zz * k.z));
  float panels = 0.05 * smoothstep(0.3, 0.7, abs(sin(ang * 4.0)));
  return (k.x - ribs - panels) - r;
}`,
  },
];

export const SDF_SHAPE_MAP: Record<string, SdfShapeDef> = Object.fromEntries(SDF_SHAPES.map((s) => [s.id, s]));

export function shapeDef(id: string): SdfShapeDef {
  return SDF_SHAPE_MAP[id] ?? SDF_SHAPE_MAP.sphere;
}
