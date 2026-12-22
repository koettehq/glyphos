/** Deterministic random utilities. Same seed ⇒ same sequence on every platform. */

/** FNV-1a 32-bit hash of a string. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, good-quality 32-bit PRNG. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Rng {
  private readonly nextFn: () => number;
  constructor(seed: number) {
    this.nextFn = mulberry32(seed);
  }
  next(): number {
    return this.nextFn();
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.nextFn();
  }
  int(a: number, b: number): number {
    return a + Math.floor((b - a + 1) * this.nextFn());
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.nextFn() * arr.length)];
  }
}

/** Derives a stable 3D noise offset from a scene seed (keeps shader noise reproducible). */
export function seedOffset(seed: number): [number, number, number] {
  const r = mulberry32(seed ^ 0x9e3779b9);
  return [r() * 512 - 256, r() * 512 - 256, r() * 512 - 256];
}
