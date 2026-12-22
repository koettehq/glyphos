/** Easing functions (u ∈ [0,1] → [0,1], overshoot allowed for back/elastic) and cubic-bézier. */

export const EASES = [
  'linear',
  'step',
  'easeIn',
  'easeOut',
  'easeInOut',
  'expoIn',
  'expoOut',
  'backOut',
  'elasticOut',
  'bounceOut',
  'bezier',
] as const;
export type EaseId = (typeof EASES)[number];

const bounceOut = (u: number): number => {
  const n = 7.5625, d = 2.75;
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u -= 1.5 / d) * u + 0.75;
  if (u < 2.5 / d) return n * (u -= 2.25 / d) * u + 0.9375;
  return n * (u -= 2.625 / d) * u + 0.984375;
};

/**
 * CSS-style cubic bézier timing function through (0,0), (x1,y1), (x2,y2), (1,1).
 * Solves x(s) = u with Newton iterations and bisection fallback, returns y(s).
 */
export function cubicBezier(u: number, x1: number, y1: number, x2: number, y2: number): number {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (s: number) => ((ax * s + bx) * s + cx) * s;
  const Y = (s: number) => ((ay * s + by) * s + cy) * s;
  const dX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  let s = u;
  for (let i = 0; i < 8; i++) {
    const e = X(s) - u;
    if (Math.abs(e) < 1e-7) return Y(s);
    const d = dX(s);
    if (Math.abs(d) < 1e-6) break;
    s -= e / d;
  }
  let lo = 0, hi = 1;
  s = u;
  for (let i = 0; i < 40; i++) {
    const x = X(s);
    if (Math.abs(x - u) < 1e-7) break;
    if (x < u) lo = s;
    else hi = s;
    s = (lo + hi) / 2;
  }
  return Y(s);
}

export function ease(id: string, u: number, bezier?: number[]): number {
  const t = Math.min(1, Math.max(0, u));
  switch (id as EaseId) {
    case 'step':
      return t < 1 ? 0 : 1;
    case 'easeIn':
      return t * t * t;
    case 'easeOut':
      return 1 - Math.pow(1 - t, 3);
    case 'easeInOut':
      return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 'expoIn':
      return t === 0 ? 0 : Math.pow(2, 10 * t - 10);
    case 'expoOut':
      return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    case 'backOut': {
      const c1 = 1.70158, c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    case 'elasticOut':
      return t === 0 || t === 1 ? t : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;
    case 'bounceOut':
      return bounceOut(t);
    case 'bezier': {
      const b = bezier && bezier.length === 4 ? bezier : [0.25, 0.1, 0.25, 1];
      return cubicBezier(t, b[0], b[1], b[2], b[3]);
    }
    default:
      return t;
  }
}
