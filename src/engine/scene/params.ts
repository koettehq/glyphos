/**
 * Typed parameter system. Every tweakable value in the engine is declared by a ParamDef.
 * Schemas drive: inspector generation, validation/normalization, serialization and
 * (future) node sockets and the AI scene schema.
 */
import type { Vec3 } from '../core/math';

export type ParamValue = number | boolean | string | number[];
export type ParamValues = Record<string, ParamValue>;

interface Base {
  key: string;
  label: string;
  group?: string;
  /** Changing it requires recompiling generated shaders. */
  structural?: boolean;
  hint?: string;
}

export interface NumberParam extends Base {
  kind: 'number';
  min: number;
  max: number;
  step?: number;
  default: number;
  unit?: string;
  /** Slider uses a logarithmic scale. */
  log?: boolean;
}
export interface IntParam extends Base {
  kind: 'int';
  min: number;
  max: number;
  default: number;
  log?: boolean;
}
export interface BoolParam extends Base {
  kind: 'bool';
  default: boolean;
}
export interface EnumParam extends Base {
  kind: 'enum';
  options: { value: string; label: string }[];
  default: string;
}
export interface ColorParam extends Base {
  kind: 'color';
  default: Vec3;
}
export interface Vec3Param extends Base {
  kind: 'vec3';
  min: number;
  max: number;
  step?: number;
  default: Vec3;
}
export interface TextParam extends Base {
  kind: 'text';
  default: string;
  maxLength: number;
}

export type ParamDef = NumberParam | IntParam | BoolParam | EnumParam | ColorParam | Vec3Param | TextParam;

export interface ParamIssue {
  path: string;
  message: string;
}

export function defaultsOf(defs: readonly ParamDef[]): ParamValues {
  const out: ParamValues = {};
  for (const d of defs) out[d.key] = cloneValue(d.default);
  return out;
}

function cloneValue(v: ParamValue): ParamValue {
  return Array.isArray(v) ? [...v] : v;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Coerce a single value to its definition. Returns [value, issue?]. */
export function coerceParam(def: ParamDef, v: unknown): [ParamValue, string | null] {
  switch (def.kind) {
    case 'number': {
      if (!isNum(v)) return [def.default, `expected number`];
      const c = clamp(v, def.min, def.max);
      return [c, c !== v ? `clamped to [${def.min}, ${def.max}]` : null];
    }
    case 'int': {
      if (!isNum(v)) return [def.default, `expected integer`];
      const c = clamp(Math.round(v), def.min, def.max);
      return [c, c !== v ? `clamped/rounded to integer in [${def.min}, ${def.max}]` : null];
    }
    case 'bool':
      return typeof v === 'boolean' ? [v, null] : [def.default, 'expected boolean'];
    case 'enum':
      return typeof v === 'string' && def.options.some((o) => o.value === v)
        ? [v, null]
        : [def.default, `unknown option "${String(v)}"`];
    case 'color': {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(isNum)) return [[...def.default], 'expected [r,g,b]'];
      return [v.map((x) => clamp(x, 0, 1)), null];
    }
    case 'vec3': {
      if (!Array.isArray(v) || v.length !== 3 || !v.every(isNum)) return [[...def.default], 'expected [x,y,z]'];
      return [v.map((x) => clamp(x, def.min, def.max)), null];
    }
    case 'text': {
      if (typeof v !== 'string') return [def.default, 'expected string'];
      return [v.slice(0, def.maxLength), v.length > def.maxLength ? 'truncated' : null];
    }
  }
}

/**
 * Normalize a value map against a schema: fills defaults, clamps, drops unknown keys.
 * Issues are reported (with path) but never thrown: a document always loads.
 */
export function normalizeParams(
  defs: readonly ParamDef[],
  values: unknown,
  path = '',
  issues: ParamIssue[] = [],
): ParamValues {
  const src = (values && typeof values === 'object' ? values : {}) as Record<string, unknown>;
  const out: ParamValues = {};
  for (const d of defs) {
    if (!(d.key in src)) {
      out[d.key] = cloneValue(d.default);
      continue;
    }
    const [v, issue] = coerceParam(d, src[d.key]);
    out[d.key] = v;
    if (issue) issues.push({ path: `${path}${d.key}`, message: issue });
  }
  for (const k of Object.keys(src)) {
    if (!defs.some((d) => d.key === k)) issues.push({ path: `${path}${k}`, message: 'unknown parameter (dropped)' });
  }
  return out;
}

/** Typed accessors (values are normalized, so these never fail at runtime). */
export const P = {
  num: (v: ParamValues, k: string, fallback = 0): number => (typeof v[k] === 'number' ? (v[k] as number) : fallback),
  bool: (v: ParamValues, k: string): boolean => v[k] === true,
  str: (v: ParamValues, k: string, fallback = ''): string => (typeof v[k] === 'string' ? (v[k] as string) : fallback),
  vec3: (v: ParamValues, k: string): Vec3 => {
    const a = v[k];
    return Array.isArray(a) && a.length === 3 ? [a[0], a[1], a[2]] : [0, 0, 0];
  },
};

// ---- schema builders (concise declarations) -------------------------------------------

export const num = (
  key: string,
  label: string,
  def: number,
  min: number,
  max: number,
  extra: Partial<NumberParam> = {},
): NumberParam => ({ kind: 'number', key, label, default: def, min, max, ...extra });
export const int = (key: string, label: string, def: number, min: number, max: number, extra: Partial<IntParam> = {}): IntParam => ({
  kind: 'int',
  key,
  label,
  default: def,
  min,
  max,
  ...extra,
});
export const bool = (key: string, label: string, def: boolean, extra: Partial<BoolParam> = {}): BoolParam => ({
  kind: 'bool',
  key,
  label,
  default: def,
  ...extra,
});
export const enm = (
  key: string,
  label: string,
  def: string,
  options: [string, string][],
  extra: Partial<EnumParam> = {},
): EnumParam => ({ kind: 'enum', key, label, default: def, options: options.map(([value, l]) => ({ value, label: l })), ...extra });
export const color = (key: string, label: string, def: Vec3, extra: Partial<ColorParam> = {}): ColorParam => ({
  kind: 'color',
  key,
  label,
  default: def,
  ...extra,
});
export const vec3 = (
  key: string,
  label: string,
  def: Vec3,
  min: number,
  max: number,
  extra: Partial<Vec3Param> = {},
): Vec3Param => ({ kind: 'vec3', key, label, default: def, min, max, ...extra });
export const text = (key: string, label: string, def: string, maxLength: number, extra: Partial<TextParam> = {}): TextParam => ({
  kind: 'text',
  key,
  label,
  default: def,
  maxLength,
  ...extra,
});

/** Apply a group name to a list of defs. */
export const grouped = (group: string, defs: ParamDef[]): ParamDef[] => defs.map((d) => ({ ...d, group }));
