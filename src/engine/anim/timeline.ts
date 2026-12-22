/** Timeline evaluation: animation time, keyframe interpolation, blending modes. */
import type { ParamValue } from '../scene/params';
import { ease } from './easing';
import type { AnimationDoc, KeyValue, Track } from './types';

/** Map simulation time to animation time according to the loop mode. */
export function animationTime(anim: AnimationDoc, t: number): number {
  const d = Math.max(1e-3, anim.duration);
  if (anim.loop === 'once') return Math.min(Math.max(t, 0), d);
  if (anim.loop === 'pingpong') {
    const p = ((t % (2 * d)) + 2 * d) % (2 * d);
    return p <= d ? p : 2 * d - p;
  }
  return ((t % d) + d) % d;
}

function lerpValue(a: KeyValue, b: KeyValue, e: number): KeyValue {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * e;
  if (Array.isArray(a) && Array.isArray(b)) return a.map((x, i) => x + ((b[i] ?? x) - x) * e);
  return e < 1 ? a : b;
}

/** Value of a track at animation time `at` (undefined for an empty track). */
export function evaluateTrack(track: Track, at: number): KeyValue | undefined {
  const k = track.keys;
  if (!k.length) return undefined;
  if (at <= k[0].t) return k[0].v;
  const last = k[k.length - 1];
  if (at >= last.t) return last.v;
  let i = 0;
  while (i < k.length - 2 && k[i + 1].t <= at) i++;
  const a = k[i], b = k[i + 1];
  const u = (at - a.t) / Math.max(1e-9, b.t - a.t);
  return lerpValue(a.v, b.v, ease(a.ease, u, a.bezier));
}

/** Combine a track value with the base value using the track's mode and weight. */
export function blendTrack(track: Track, base: ParamValue | undefined, value: KeyValue): ParamValue {
  const w = Math.min(1, Math.max(0, track.weight));
  if (typeof value === 'boolean' || typeof base === 'boolean' || base === undefined || typeof base === 'string') {
    return w >= 0.5 || base === undefined ? (value as ParamValue) : base;
  }
  const combine = (b: number, v: number) => (track.mode === 'add' ? b + v : track.mode === 'multiply' ? b * v : v);
  if (typeof base === 'number' && typeof value === 'number') return base + (combine(base, value) - base) * w;
  if (Array.isArray(base) && Array.isArray(value)) return base.map((b, i) => b + (combine(b, value[i] ?? b) - b) * w);
  return value as ParamValue;
}

/** Keep keys sorted and unique in time (later insert wins). */
export function sortKeys(track: Track): Track {
  const keys = [...track.keys].sort((a, b) => a.t - b.t);
  const out: typeof keys = [];
  for (const k of keys) {
    if (out.length && Math.abs(out[out.length - 1].t - k.t) < 1e-6) out[out.length - 1] = k;
    else out.push(k);
  }
  return { ...track, keys: out };
}
