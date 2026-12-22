/**
 * Glyph atlas: rasterizes glyphs with Canvas2D, measures their real ink coverage and
 * stores a signed distance field per glyph (R8, mipmapped). SDF glyphs scale cleanly,
 * support weight changes (iso-level shift) and morphing (blend two fields).
 */
import { signedDistance } from './edt';

export interface AtlasData {
  chars: string[];
  index: Map<string, number>;
  coverage: Float32Array; // mean ink in the glyph box, per glyph
  pixels: Uint8Array; // R8 SDF, width*height
  width: number;
  height: number;
  cols: number;
  rows: number;
  cell: number; // atlas cell size in px (square)
  boxW: number; // glyph advance box, fraction of the cell
  boxH: number;
  spread: number; // SDF spread in atlas px (value 0.5 = edge, ±spread maps to 0/1)
  font: string;
}

export const ATLAS_CELL = 64;
const SPREAD = 6;

export async function ensureFont(family: string, sample: string): Promise<boolean> {
  if (typeof document === 'undefined' || !document.fonts) return false;
  try {
    const faces = await document.fonts.load(`48px "${family}"`, sample);
    return faces.length > 0;
  } catch {
    return false;
  }
}

export function buildAtlas(chars: string[], family: string): AtlasData {
  const cell = ATLAS_CELL;
  const cols = 16;
  const rows = Math.max(1, Math.ceil(chars.length / cols));
  const width = cols * cell;
  const height = rows * cell;
  const canvas = document.createElement('canvas');
  canvas.width = cell;
  canvas.height = cell;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas2D unavailable for glyph rasterization');
  const fontPx = Math.floor((cell - 2 * SPREAD - 2) / 1.2);
  const font = `${fontPx}px "${family}", ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
  ctx.font = font;
  const advance = Math.min(cell - 2, ctx.measureText('M').width);
  const lineH = fontPx * 1.2;
  const boxW = advance / cell;
  const boxH = lineH / cell;
  const bx0 = Math.floor((cell - advance) / 2), bx1 = Math.ceil((cell + advance) / 2);
  const by0 = Math.floor((cell - lineH) / 2), by1 = Math.ceil((cell + lineH) / 2);

  const pixels = new Uint8Array(width * height);
  const coverage = new Float32Array(chars.length);
  const alpha = new Float32Array(cell * cell);
  const index = new Map<string, number>();

  chars.forEach((ch, gi) => {
    index.set(ch, gi);
    ctx.clearRect(0, 0, cell, cell);
    ctx.fillStyle = '#fff';
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ch, cell / 2, cell / 2 + fontPx * 0.04);
    const img = ctx.getImageData(0, 0, cell, cell).data;
    let ink = 0;
    for (let i = 0; i < cell * cell; i++) {
      alpha[i] = img[i * 4 + 3] / 255;
      const x = i % cell, y = (i / cell) | 0;
      if (x >= bx0 && x < bx1 && y >= by0 && y < by1) ink += alpha[i];
    }
    coverage[gi] = ink / Math.max(1, (bx1 - bx0) * (by1 - by0));
    const sd = signedDistance(alpha, cell, cell);
    const ox = (gi % cols) * cell, oy = Math.floor(gi / cols) * cell;
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const s = 0.5 + sd[y * cell + x] / (2 * SPREAD);
        pixels[(oy + y) * width + ox + x] = Math.max(0, Math.min(255, Math.round(s * 255)));
      }
    }
  });

  return { chars, index, coverage, pixels, width, height, cols, rows, cell, boxW, boxH, spread: SPREAD, font: family };
}
