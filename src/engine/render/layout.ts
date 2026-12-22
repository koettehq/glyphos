/**
 * Grid layout: how the canvas is divided into cells and how large the field buffer is
 * for the current render mode.
 */
import { P, type ParamValues } from '../scene/params';

export type RenderMode = 'ascii' | 'braille' | 'blocks' | 'halftone' | 'pixel';
export const MODE_INDEX: Record<RenderMode, number> = { ascii: 0, braille: 1, blocks: 2, halftone: 3, pixel: 4 };

export interface GridLayout {
  mode: RenderMode;
  canvasW: number;
  canvasH: number;
  cellW: number; // device px
  cellH: number;
  cols: number;
  rows: number;
  subX: number;
  subY: number;
  fieldW: number;
  fieldH: number;
  originX: number; // device px offset of the grid inside the canvas (centered)
  originY: number;
  gridW: number;
  gridH: number;
}

/** Field texel budget; beyond this the cell size is increased automatically. */
export const MAX_FIELD_TEXELS = 2_400_000;

export function computeLayout(canvasW: number, canvasH: number, dpr: number, render: ParamValues): GridLayout {
  const mode = (P.str(render, 'mode', 'ascii') as RenderMode) in MODE_INDEX ? (P.str(render, 'mode') as RenderMode) : 'ascii';
  const size = P.num(render, 'cellSize', 14) * dpr;
  const aspect = P.num(render, 'cellAspect', 0.6);
  let cellH = Math.max(2, size);
  let cellW = mode === 'pixel' || mode === 'halftone' ? cellH : Math.max(2, cellH * aspect);
  const [subX, subY] = mode === 'braille' ? [2, 4] : mode === 'blocks' ? [2, 2] : [1, 1];
  const fit = () => {
    const ceilMode = mode === 'halftone' || mode === 'pixel';
    const cols = Math.max(1, ceilMode ? Math.ceil(canvasW / cellW) : Math.floor(canvasW / cellW));
    const rows = Math.max(1, ceilMode ? Math.ceil(canvasH / cellH) : Math.floor(canvasH / cellH));
    return { cols, rows };
  };
  let { cols, rows } = fit();
  while (cols * subX * rows * subY > MAX_FIELD_TEXELS) {
    cellW *= 1.25;
    cellH *= 1.25;
    ({ cols, rows } = fit());
  }
  const gridW = cols * cellW;
  const gridH = rows * cellH;
  return {
    mode,
    canvasW,
    canvasH,
    cellW,
    cellH,
    cols,
    rows,
    subX,
    subY,
    fieldW: cols * subX,
    fieldH: rows * subY,
    originX: Math.floor((canvasW - gridW) / 2),
    originY: Math.floor((canvasH - gridH) / 2),
    gridW,
    gridH,
  };
}
