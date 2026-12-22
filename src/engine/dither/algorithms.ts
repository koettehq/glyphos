/** Dithering algorithm registry: where each one runs and why. */
export type DitherBackend = 'none' | 'gpu-texture' | 'gpu-procedural' | 'cpu-diffusion';

export interface DitherAlgo {
  id: string;
  label: string;
  backend: DitherBackend;
  note: string;
}

export const DITHER_ALGOS: DitherAlgo[] = [
  { id: 'none', label: 'None (round)', backend: 'none', note: 'Nearest level.' },
  { id: 'bayer2', label: 'Bayer 2×2', backend: 'gpu-texture', note: 'Ordered, per-texel lookup: fully parallel.' },
  { id: 'bayer4', label: 'Bayer 4×4', backend: 'gpu-texture', note: 'Ordered, per-texel lookup: fully parallel.' },
  { id: 'bayer8', label: 'Bayer 8×8', backend: 'gpu-texture', note: 'Ordered, per-texel lookup: fully parallel.' },
  { id: 'bluenoise', label: 'Blue noise 64×64', backend: 'gpu-texture', note: 'Void-and-cluster mask generated at startup (CPU), sampled on GPU.' },
  { id: 'clustered', label: 'Clustered dot', backend: 'gpu-texture', note: 'Halftone-like ordered pattern (8×8).' },
  { id: 'lines', label: 'Line pattern', backend: 'gpu-texture', note: 'Ordered horizontal line screen (8×8).' },
  { id: 'white', label: 'Random (white)', backend: 'gpu-procedural', note: 'Per-texel hash.' },
  { id: 'ign', label: 'Interleaved gradient', backend: 'gpu-procedural', note: 'Jimenez IGN, low-discrepancy, cheap.' },
  { id: 'fs', label: 'Floyd–Steinberg', backend: 'cpu-diffusion', note: 'Error diffusion is sequential: readback + CPU pass.' },
  { id: 'atkinson', label: 'Atkinson', backend: 'cpu-diffusion', note: 'Diffuses 6/8 of the error (higher contrast).' },
  { id: 'burkes', label: 'Burkes', backend: 'cpu-diffusion', note: 'Two-row kernel.' },
  { id: 'stucki', label: 'Stucki', backend: 'cpu-diffusion', note: 'Three-row kernel.' },
  { id: 'sierra3', label: 'Sierra', backend: 'cpu-diffusion', note: 'Three-row kernel.' },
  { id: 'sierra2', label: 'Sierra two-row', backend: 'cpu-diffusion', note: 'Two-row kernel.' },
  { id: 'sierralite', label: 'Sierra Lite', backend: 'cpu-diffusion', note: 'Minimal kernel.' },
  { id: 'jjn', label: 'Jarvis–Judice–Ninke', backend: 'cpu-diffusion', note: 'Three-row, 48 divisor.' },
];

export const DITHER_MAP: Record<string, DitherAlgo> = Object.fromEntries(DITHER_ALGOS.map((a) => [a.id, a]));
