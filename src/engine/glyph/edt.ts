/**
 * Exact Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012), O(n) per row/column.
 * Used to turn rasterized glyph coverage into signed distance fields.
 */
const INF = 1e20;

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** Squared distance from every pixel to the nearest pixel where `seed[i]` is true. */
export function squaredDistanceTransform(seed: (i: number) => boolean, w: number, h: number): Float64Array {
  const n = Math.max(w, h);
  const grid = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = seed(i) ? 0 : INF;
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
  return grid;
}

/**
 * Signed distance (pixels) from coverage alpha in [0,1]: positive inside, negative outside.
 * Inside = alpha ≥ 0.5. Half-pixel offset keeps the iso-line on the pixel boundary.
 */
export function signedDistance(alpha: Float32Array, w: number, h: number): Float32Array {
  const inside = (i: number) => alpha[i] >= 0.5;
  const toInside = squaredDistanceTransform(inside, w, h);
  const toOutside = squaredDistanceTransform((i) => !inside(i), w, h);
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = inside(i) ? Math.sqrt(toOutside[i]) - 0.5 : -(Math.sqrt(toInside[i]) - 0.5);
  }
  return out;
}
