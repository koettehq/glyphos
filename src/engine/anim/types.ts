/**
 * Animation and node-graph data (document v3). Both are plain JSON inside the SceneDocument, so
 * undo/redo, autosave, projects and export cover them automatically.
 */
import type { ParamDef, ParamValue, ParamValues } from '../scene/params';
import { CAMERA_SCHEMA, DITHER_SCHEMA, EFFECT_SCHEMAS, FORCES_SCHEMA, LIGHTING_SCHEMA, RENDER_SCHEMA, objectSchema } from '../scene/schema';
import type { SceneDocument } from '../scene/document';

export type KeyValue = number | number[] | boolean;

export interface Keyframe {
  t: number;
  v: KeyValue;
  /** Easing from this key to the next one. */
  ease: string;
  /** Control points [x1, y1, x2, y2] when ease === 'bezier'. */
  bezier?: number[];
}

export type TrackMode = 'replace' | 'add' | 'multiply';

export interface Track {
  id: string;
  /** Sink key ('obj:<id>', 'sec:<section>', 'fx:<id>') or 'none' for a free curve used by graph nodes. */
  target: string;
  param: string;
  name: string;
  keys: Keyframe[];
  mode: TrackMode;
  weight: number;
  enabled: boolean;
}

export type EventAction = 'burst' | 'toggleVisible' | 'setParam' | 'log';

export interface TimelineEvent {
  id: string;
  t: number;
  action: EventAction;
  target: string;
  param: string;
  value: ParamValue | null;
  label: string;
}

export interface AnimationDoc {
  enabled: boolean;
  duration: number;
  loop: 'loop' | 'pingpong' | 'once';
  tracks: Track[];
  events: TimelineEvent[];
}

export interface GraphNode {
  id: string;
  type: string;
  params: ParamValues;
}

export interface PortRef {
  node: string;
  port: string;
}

export interface GraphEdge {
  id: string;
  from: PortRef;
  to: PortRef;
}

export interface GraphDoc {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Editor positions for every node (signal nodes and scene/pipeline nodes). */
  layout: Record<string, [number, number]>;
  /** Parameter ports shown on scene nodes (sink key → param keys). */
  exposed: Record<string, string[]>;
}

export const emptyAnimation = (): AnimationDoc => ({ enabled: true, duration: 10, loop: 'loop', tracks: [], events: [] });
export const emptyGraph = (): GraphDoc => ({ nodes: [], edges: [], layout: {}, exposed: {} });

// ------------------------------------------------------------------ sinks (animatable targets)

export const SECTION_SCHEMAS: Record<string, ParamDef[]> = {
  camera: CAMERA_SCHEMA,
  lighting: LIGHTING_SCHEMA,
  render: RENDER_SCHEMA,
  dither: DITHER_SCHEMA,
  forces: FORCES_SCHEMA,
};

/** Params whose change restarts a simulation: never animatable. */
const NON_ANIMATABLE = new Set(['c.limbLength', 'c.branchAngle', 'c.height', 'c.density', 'c.angle1', 'c.angle2']);

export function isAnimatable(def: ParamDef): boolean {
  if (def.structural || NON_ANIMATABLE.has(def.key)) return false;
  return def.kind === 'number' || def.kind === 'vec3' || def.kind === 'color' || def.kind === 'bool';
}

export function isSinkKey(key: string): boolean {
  return key.startsWith('obj:') || key.startsWith('sec:') || key.startsWith('fx:');
}

/** Schema of a sink (scene object, document section or effect); null if it does not exist. */
export function sinkSchema(doc: SceneDocument, sink: string): ParamDef[] | null {
  if (sink.startsWith('obj:')) {
    const o = doc.objects.find((x) => x.id === sink.slice(4));
    return o ? objectSchema(o.type, o.params) : null;
  }
  if (sink.startsWith('sec:')) return SECTION_SCHEMAS[sink.slice(4)] ?? null;
  if (sink.startsWith('fx:')) {
    const e = doc.effects.find((x) => x.id === sink.slice(3));
    return e ? EFFECT_SCHEMAS[e.type]?.params ?? null : null;
  }
  return null;
}

export function sinkParamDef(doc: SceneDocument, sink: string, param: string): ParamDef | null {
  const d = sinkSchema(doc, sink)?.find((p) => p.key === param);
  return d && isAnimatable(d) ? d : null;
}

/** Current (base) value of a sink parameter in the document. */
export function sinkBaseValue(doc: SceneDocument, sink: string, param: string): ParamValue | undefined {
  if (sink.startsWith('obj:')) return doc.objects.find((x) => x.id === sink.slice(4))?.params[param];
  if (sink.startsWith('sec:')) return (doc as unknown as Record<string, ParamValues>)[sink.slice(4)]?.[param];
  if (sink.startsWith('fx:')) return doc.effects.find((x) => x.id === sink.slice(3))?.params[param];
  return undefined;
}

export function sinkLabel(doc: SceneDocument, sink: string): string {
  if (sink === 'none') return 'Free curve';
  if (sink.startsWith('obj:')) return doc.objects.find((x) => x.id === sink.slice(4))?.name ?? '(missing)';
  if (sink.startsWith('sec:')) return sink.slice(4)[0].toUpperCase() + sink.slice(5);
  if (sink.startsWith('fx:')) {
    const e = doc.effects.find((x) => x.id === sink.slice(3));
    return e ? EFFECT_SCHEMAS[e.type]?.label ?? e.type : '(missing)';
  }
  return sink;
}
