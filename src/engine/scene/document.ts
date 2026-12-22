/**
 * SceneDocument: the versioned, serializable description of a scene.
 */
import { normalizeParams, defaultsOf, type ParamIssue, type ParamValues, type ParamValue } from './params';
import { emptyAnimation, emptyGraph, isSinkKey, sinkParamDef, type AnimationDoc, type GraphDoc, type Keyframe, type Track, type TimelineEvent, type GraphEdge } from '../anim/types';
import { EASES } from '../anim/easing';
import { NODE_MAP, nodeSchema, validateConnection } from '../anim/graph';
import { CAMERA_SCHEMA, DITHER_SCHEMA, EFFECT_SCHEMAS, FORCES_SCHEMA, LIGHTING_SCHEMA, LIMITS, RENDER_SCHEMA, objectSchema } from './schema';

export const SCENE_FORMAT = 'glyphos.scene';
export const SCENE_VERSION = 3;

export type ObjectType = 'sdf' | 'points' | 'group' | 'particles' | 'creature' | 'flock' | 'automaton' | 'nbody';
export const OBJECT_TYPE_IDS: readonly ObjectType[] = ['sdf', 'points', 'group', 'particles', 'creature', 'flock', 'automaton', 'nbody'];

export interface SceneObject {
  id: string;
  type: ObjectType;
  name: string;
  parent: string | null;
  visible: boolean;
  params: ParamValues;
}

export interface EffectInstance {
  id: string;
  type: string;
  enabled: boolean;
  params: ParamValues;
}

export interface SceneMeta {
  name: string;
  description: string;
  /** Honesty flag: artistic approximation vs physically motivated simulation. */
  nature: 'artistic' | 'physical' | 'mixed';
  tags: string[];
}

export interface SceneDocument {
  format: typeof SCENE_FORMAT;
  version: number;
  meta: SceneMeta;
  seed: number;
  camera: ParamValues;
  lighting: ParamValues;
  render: ParamValues;
  dither: ParamValues;
  /** v2: scene-wide forces (gravity, wind, currents), time scale and audio input. */
  forces: ParamValues;
  effects: EffectInstance[];
  objects: SceneObject[];
  /** v3: timeline (tracks, keyframes, events). */
  animation: AnimationDoc;
  /** v3: signal node graph driving parameters. */
  graph: GraphDoc;
}

let uidCounter = 0;
export function uid(prefix = 'o'): string {
  uidCounter = (uidCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 1e6).toString(36)}${uidCounter.toString(36)}`;
}

export function emptyDocument(name = 'Untitled'): SceneDocument {
  return {
    format: SCENE_FORMAT,
    version: SCENE_VERSION,
    meta: { name, description: '', nature: 'artistic', tags: [] },
    seed: 1,
    camera: defaultsOf(CAMERA_SCHEMA),
    lighting: defaultsOf(LIGHTING_SCHEMA),
    render: defaultsOf(RENDER_SCHEMA),
    dither: defaultsOf(DITHER_SCHEMA),
    forces: defaultsOf(FORCES_SCHEMA),
    effects: [],
    objects: [],
    animation: emptyAnimation(),
    graph: emptyGraph(),
  };
}

export function createObject(type: ObjectType, name: string, params: ParamValues = {}, parent: string | null = null): SceneObject {
  const issues: ParamIssue[] = [];
  const merged = { ...params };
  const full = normalizeParams(objectSchema(type, merged), merged, '', issues);
  return { id: uid(type[0]), type, name, parent, visible: true, params: full };
}

export function createEffect(type: string, params: ParamValues = {}, enabled = true): EffectInstance {
  const schema = EFFECT_SCHEMAS[type];
  if (!schema) throw new Error(`Unknown effect type "${type}"`);
  return { id: uid('fx'), type, enabled, params: normalizeParams(schema.params, params) };
}

/** Re-normalize one object (e.g. after its shape/surface changed, so new params get defaults). */
export function normalizeObject(o: SceneObject, issues: ParamIssue[] = [], path = ''): SceneObject {
  return { ...o, params: normalizeParams(objectSchema(o.type, o.params), o.params, path, issues) };
}

/**
 * Upgrade older documents step by step.
 *   v1 → v2: adds the `forces` section (gravity, wind, currents, time scale, audio) with defaults.
 */
export function migrateDocument(raw: Record<string, unknown>, issues: ParamIssue[]): Record<string, unknown> {
  let v = typeof raw.version === 'number' ? raw.version : 1;
  let out = raw;
  if (v > SCENE_VERSION) issues.push({ path: 'version', message: `document version ${v} is newer than engine (${SCENE_VERSION})` });
  if (v < 2) {
    out = { ...out, forces: defaultsOf(FORCES_SCHEMA), version: 2 };
    v = 2;
  }
  if (v < 3) {
    out = { ...out, animation: emptyAnimation(), graph: emptyGraph(), version: 3 };
    v = 3;
  }
  return out;
}

const num = (x: unknown, d: number) => (typeof x === 'number' && Number.isFinite(x) ? x : d);

function coerceKeyValue(v: unknown, kind: string): Keyframe['v'] | null {
  if (kind === 'bool') return typeof v === 'boolean' ? v : typeof v === 'number' ? v > 0.5 : null;
  if (kind === 'number') return typeof v === 'number' && Number.isFinite(v) ? v : null;
  if (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) return v as number[];
  return null;
}

/** Validate animation + graph against the (already validated) document content. */
function validateAnimationAndGraph(doc: SceneDocument, r: Record<string, unknown>, issues: ParamIssue[]): void {
  const ar = (r.animation && typeof r.animation === 'object' ? r.animation : {}) as Record<string, unknown>;
  const anim: AnimationDoc = {
    enabled: ar.enabled !== false,
    duration: Math.min(3600, Math.max(0.1, num(ar.duration, 10))),
    loop: ar.loop === 'once' || ar.loop === 'pingpong' ? ar.loop : 'loop',
    tracks: [],
    events: [],
  };
  if (Array.isArray(ar.tracks)) {
    ar.tracks.forEach((tr, i) => {
      const t = (tr ?? {}) as Record<string, unknown>;
      const target = typeof t.target === 'string' ? t.target : '';
      const param = typeof t.param === 'string' ? t.param : '';
      const def = target === 'none' ? null : sinkParamDef(doc, target, param);
      if (target !== 'none' && !def) {
        issues.push({ path: `animation.tracks[${i}]`, message: `target ${target}.${param} is not animatable (dropped)` });
        return;
      }
      const kind = def ? def.kind : 'number';
      const keys: Keyframe[] = [];
      if (Array.isArray(t.keys)) {
        for (const k of t.keys as Record<string, unknown>[]) {
          const v = coerceKeyValue(k?.v, kind);
          if (v === null) continue;
          const easeId = typeof k.ease === 'string' && (EASES as readonly string[]).includes(k.ease) ? k.ease : 'linear';
          const key: Keyframe = { t: Math.max(0, num(k.t, 0)), v, ease: easeId };
          if (easeId === 'bezier' && Array.isArray(k.bezier) && k.bezier.length === 4) key.bezier = (k.bezier as unknown[]).map((x) => num(x, 0.5));
          keys.push(key);
        }
      }
      keys.sort((a, b) => a.t - b.t);
      const track: Track = {
        id: typeof t.id === 'string' && t.id ? t.id : uid('tr'),
        target,
        param,
        name: typeof t.name === 'string' ? t.name.slice(0, 60) : '',
        keys,
        mode: t.mode === 'add' || t.mode === 'multiply' ? t.mode : 'replace',
        weight: Math.min(1, Math.max(0, num(t.weight, 1))),
        enabled: t.enabled !== false,
      };
      anim.tracks.push(track);
    });
  }
  if (Array.isArray(ar.events)) {
    for (const e of ar.events as Record<string, unknown>[]) {
      const action = e?.action;
      if (action !== 'burst' && action !== 'toggleVisible' && action !== 'setParam' && action !== 'log') continue;
      const ev: TimelineEvent = {
        id: typeof e.id === 'string' && e.id ? e.id : uid('ev'),
        t: Math.max(0, num(e.t, 0)),
        action,
        target: typeof e.target === 'string' ? e.target : '',
        param: typeof e.param === 'string' ? e.param : '',
        value: (e.value ?? null) as ParamValue | null,
        label: typeof e.label === 'string' ? e.label.slice(0, 60) : '',
      };
      anim.events.push(ev);
    }
  }
  doc.animation = anim;

  const gr = (r.graph && typeof r.graph === 'object' ? r.graph : {}) as Record<string, unknown>;
  const graph: GraphDoc = emptyGraph();
  if (Array.isArray(gr.nodes)) {
    for (const nd of gr.nodes as Record<string, unknown>[]) {
      const def = NODE_MAP[String(nd?.type)];
      if (!def) {
        issues.push({ path: 'graph.nodes', message: `unknown node type "${String(nd?.type)}" (dropped)` });
        continue;
      }
      const id = typeof nd.id === 'string' && nd.id && !isSinkKey(nd.id) ? nd.id : uid('n');
      graph.nodes.push({ id, type: def.type, params: normalizeParams(nodeSchema(def), nd.params, `graph.${id}.`, issues) });
    }
  }
  if (gr.layout && typeof gr.layout === 'object') {
    for (const [k, v] of Object.entries(gr.layout as Record<string, unknown>)) {
      if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) graph.layout[k] = [v[0], v[1]];
    }
  }
  if (gr.exposed && typeof gr.exposed === 'object') {
    for (const [k, v] of Object.entries(gr.exposed as Record<string, unknown>)) {
      if (Array.isArray(v)) graph.exposed[k] = v.filter((x): x is string => typeof x === 'string' && !!sinkParamDef(doc, k, x));
    }
  }
  doc.graph = graph;
  if (Array.isArray(gr.edges)) {
    for (const ed of gr.edges as Record<string, unknown>[]) {
      const from = ed?.from as { node?: unknown; port?: unknown } | undefined;
      const to = ed?.to as { node?: unknown; port?: unknown } | undefined;
      if (!from || !to || typeof from.node !== 'string' || typeof from.port !== 'string' || typeof to.node !== 'string' || typeof to.port !== 'string') continue;
      const edge: GraphEdge = { id: typeof ed.id === 'string' && ed.id ? ed.id : uid('e'), from: { node: from.node, port: from.port }, to: { node: to.node, port: to.port } };
      const err = validateConnection(doc, edge);
      if (err) {
        issues.push({ path: `graph.edges.${edge.id}`, message: `${err} (dropped)` });
        continue;
      }
      graph.edges = graph.edges.filter((e) => !(e.to.node === edge.to.node && e.to.port === edge.to.port));
      graph.edges.push(edge);
    }
  }
}

/**
 * Validate + normalize any JSON value into a well-formed document. Never throws for content
 * problems: everything is repaired and reported. Throws only if `raw` is not an object.
 */
export function validateDocument(raw: unknown): { doc: SceneDocument; issues: ParamIssue[] } {
  if (!raw || typeof raw !== 'object') throw new Error('Scene must be a JSON object');
  const issues: ParamIssue[] = [];
  const r = migrateDocument(raw as Record<string, unknown>, issues);
  if (r.format !== SCENE_FORMAT) issues.push({ path: 'format', message: `expected "${SCENE_FORMAT}"` });
  const metaRaw = (r.meta && typeof r.meta === 'object' ? r.meta : {}) as Record<string, unknown>;
  const nature = metaRaw.nature === 'physical' || metaRaw.nature === 'mixed' ? metaRaw.nature : 'artistic';
  const meta: SceneMeta = {
    name: typeof metaRaw.name === 'string' ? metaRaw.name.slice(0, 80) : 'Untitled',
    description: typeof metaRaw.description === 'string' ? metaRaw.description.slice(0, 600) : '',
    nature,
    tags: Array.isArray(metaRaw.tags) ? metaRaw.tags.filter((t): t is string => typeof t === 'string').slice(0, 12) : [],
  };
  const seed = typeof r.seed === 'number' && Number.isFinite(r.seed) ? Math.floor(Math.abs(r.seed)) % 2 ** 31 : 1;

  const effects: EffectInstance[] = [];
  if (Array.isArray(r.effects)) {
    r.effects.forEach((e, i) => {
      const er = (e ?? {}) as Record<string, unknown>;
      const type = String(er.type);
      const schema = EFFECT_SCHEMAS[type];
      if (!schema) {
        issues.push({ path: `effects[${i}]`, message: `unknown effect "${type}" (dropped)` });
        return;
      }
      effects.push({
        id: typeof er.id === 'string' ? er.id : uid('fx'),
        type,
        enabled: er.enabled !== false,
        params: normalizeParams(schema.params, er.params, `effects[${i}].`, issues),
      });
    });
  }

  const objects: SceneObject[] = [];
  const ids = new Set<string>();
  if (Array.isArray(r.objects)) {
    r.objects.slice(0, LIMITS.maxObjects).forEach((o, i) => {
      const or = (o ?? {}) as Record<string, unknown>;
      const type = (OBJECT_TYPE_IDS as readonly unknown[]).includes(or.type) ? (or.type as ObjectType) : null;
      if (!type) {
        issues.push({ path: `objects[${i}]`, message: `unknown object type "${String(or.type)}" (dropped)` });
        return;
      }
      let id = typeof or.id === 'string' && or.id ? or.id : uid(type[0]);
      if (ids.has(id)) id = uid(type[0]);
      ids.add(id);
      const params = (or.params && typeof or.params === 'object' ? or.params : {}) as ParamValues;
      objects.push(
        normalizeObject(
          {
            id,
            type,
            name: typeof or.name === 'string' ? or.name.slice(0, 60) : type,
            parent: typeof or.parent === 'string' ? or.parent : null,
            visible: or.visible !== false,
            params,
          },
          issues,
          `objects[${i}].params.`,
        ),
      );
    });
  }
  // Parent references must exist and be acyclic.
  const byId = new Map(objects.map((o) => [o.id, o]));
  for (const o of objects) {
    if (o.parent && !byId.has(o.parent)) {
      issues.push({ path: `objects.${o.id}.parent`, message: 'missing parent (detached)' });
      o.parent = null;
    }
  }
  for (const o of objects) {
    const seen = new Set<string>([o.id]);
    let p = o.parent;
    while (p) {
      if (seen.has(p)) {
        issues.push({ path: `objects.${o.id}.parent`, message: 'cycle in hierarchy (detached)' });
        o.parent = null;
        break;
      }
      seen.add(p);
      p = byId.get(p)?.parent ?? null;
    }
  }
  const solidCreatures = objects.filter((o) => o.type === 'creature' && o.params.render === 'solid').length;
  if (solidCreatures > LIMITS.maxSolidCreatures) issues.push({ path: 'objects', message: `more than ${LIMITS.maxSolidCreatures} solid creatures: extra ones are not rendered as solids` });
  const sdfCount = objects.filter((o) => o.type === 'sdf').length;
  if (sdfCount > LIMITS.maxSdfObjects) issues.push({ path: 'objects', message: `more than ${LIMITS.maxSdfObjects} SDF objects: extra ones are not rendered` });

  const doc: SceneDocument = {
    format: SCENE_FORMAT,
    version: SCENE_VERSION,
    meta,
    seed,
    camera: normalizeParams(CAMERA_SCHEMA, r.camera, 'camera.', issues),
    lighting: normalizeParams(LIGHTING_SCHEMA, r.lighting, 'lighting.', issues),
    render: normalizeParams(RENDER_SCHEMA, r.render, 'render.', issues),
    dither: normalizeParams(DITHER_SCHEMA, r.dither, 'dither.', issues),
    forces: normalizeParams(FORCES_SCHEMA, r.forces, 'forces.', issues),
    effects,
    objects,
    animation: emptyAnimation(),
    graph: emptyGraph(),
  };
  validateAnimationAndGraph(doc, r, issues);
  return { doc, issues };
}

export function serializeDocument(doc: SceneDocument): string {
  return JSON.stringify(doc, null, 2);
}

/** Depth-first order with parents before children (stable). */
export function hierarchyOrder(objects: SceneObject[]): { obj: SceneObject; depth: number }[] {
  const children = new Map<string | null, SceneObject[]>();
  for (const o of objects) {
    const k = o.parent;
    if (!children.has(k)) children.set(k, []);
    children.get(k)!.push(o);
  }
  const out: { obj: SceneObject; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const o of children.get(parent) ?? []) {
      out.push({ obj: o, depth });
      walk(o.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}
