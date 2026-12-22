/**
 * CPU port of the GLSL simplex noise (Ashima Arts / Stefan Gustavson, webgl-noise, MIT) with
 * analytic gradient, and the matching divergence-free curl noise. CPU simulations (creatures,
 * flocks) and GPU particles therefore read the same flow field.
 */
import type { Vec3 } from '../core/math';

const mod289 = (x: number) => x - Math.floor(x * (1 / 289)) * 289;
const permute = (x: number) => mod289((x * 34 + 1) * x);
const taylorInvSqrt = (r: number) => 1.79284291400159 - 0.85373472095314 * r;
const C0 = 1 / 6;
const C1 = 1 / 3;
const NS_X = 2 / 7;
const NS_Y = 0.5 / 7 - 1;
const NS_Z = 1 / 7;

const cx = new Float64Array(4), cy = new Float64Array(4), cz = new Float64Array(4);
const ox = new Float64Array(4), oy = new Float64Array(4), oz = new Float64Array(4);

/** 3D simplex noise in ~[-1, 1]. If `grad` is given it receives the analytic gradient. */
export function snoise3(x: number, y: number, z: number, grad?: Vec3): number {
  const s = (x + y + z) * C1;
  let ix = Math.floor(x + s), iy = Math.floor(y + s), iz = Math.floor(z + s);
  const t = (ix + iy + iz) * C0;
  const x0 = x - ix + t, y0 = y - iy + t, z0 = z - iz + t;
  const gx = x0 >= y0 ? 1 : 0, gy = y0 >= z0 ? 1 : 0, gz = z0 >= x0 ? 1 : 0;
  const lx = 1 - gx, ly = 1 - gy, lz = 1 - gz;
  const i1x = Math.min(gx, lz), i1y = Math.min(gy, lx), i1z = Math.min(gz, ly);
  const i2x = Math.max(gx, lz), i2y = Math.max(gy, lx), i2z = Math.max(gz, ly);
  cx[0] = x0; cy[0] = y0; cz[0] = z0;
  cx[1] = x0 - i1x + C0; cy[1] = y0 - i1y + C0; cz[1] = z0 - i1z + C0;
  cx[2] = x0 - i2x + C1; cy[2] = y0 - i2y + C1; cz[2] = z0 - i2z + C1;
  cx[3] = x0 - 0.5; cy[3] = y0 - 0.5; cz[3] = z0 - 0.5;
  ox[0] = 0; oy[0] = 0; oz[0] = 0;
  ox[1] = i1x; oy[1] = i1y; oz[1] = i1z;
  ox[2] = i2x; oy[2] = i2y; oz[2] = i2z;
  ox[3] = 1; oy[3] = 1; oz[3] = 1;
  ix = mod289(ix); iy = mod289(iy); iz = mod289(iz);
  let value = 0, gX = 0, gY = 0, gZ = 0;
  for (let k = 0; k < 4; k++) {
    const p = permute(permute(permute(iz + oz[k]) + iy + oy[k]) + ix + ox[k]);
    const j = p - 49 * Math.floor(p * NS_Z * NS_Z);
    const xq = Math.floor(j * NS_Z);
    const yq = Math.floor(j - 7 * xq);
    const xx = xq * NS_X + NS_Y;
    const yy = yq * NS_X + NS_Y;
    const h = 1 - Math.abs(xx) - Math.abs(yy);
    const sh = h <= 0 ? -1 : 0;
    let px = xx + (Math.floor(xx) * 2 + 1) * sh;
    let py = yy + (Math.floor(yy) * 2 + 1) * sh;
    let pz = h;
    const nrm = taylorInvSqrt(px * px + py * py + pz * pz);
    px *= nrm; py *= nrm; pz *= nrm;
    const m = Math.max(0.6 - (cx[k] * cx[k] + cy[k] * cy[k] + cz[k] * cz[k]), 0);
    if (m === 0) continue;
    const m2 = m * m, m4 = m2 * m2;
    const pdx = px * cx[k] + py * cy[k] + pz * cz[k];
    value += m4 * pdx;
    if (grad) {
      const t3 = m2 * m * pdx;
      gX += -8 * t3 * cx[k] + m4 * px;
      gY += -8 * t3 * cy[k] + m4 * py;
      gZ += -8 * t3 * cz[k] + m4 * pz;
    }
  }
  if (grad) {
    grad[0] = 42 * gX;
    grad[1] = 42 * gY;
    grad[2] = 42 * gZ;
  }
  return 42 * value;
}

const g1: Vec3 = [0, 0, 0], g2: Vec3 = [0, 0, 0];

/** Divergence-free curl noise, identical in formulation to GLSL `curlNoise`. */
export function curlNoise(x: number, y: number, z: number, out: Vec3): Vec3 {
  snoise3(x, y, z, g1);
  snoise3(x + 31.416, y - 47.853, z + 12.793, g2);
  out[0] = (g1[1] * g2[2] - g1[2] * g2[1]) * 0.25;
  out[1] = (g1[2] * g2[0] - g1[0] * g2[2]) * 0.25;
  out[2] = (g1[0] * g2[1] - g1[1] * g2[0]) * 0.25;
  return out;
}
