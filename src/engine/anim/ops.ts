/**
 * Pure document operations for the timeline and the node graph (doc → new doc). Used by the
 * editor (each op is one undoable commit) and usable by any other client of the engine.
 */
import type { ParamValue } from '../scene/params';
import { uid, type SceneDocument } from '../scene/document';
import { NODE_MAP, nodeSchema, validateConnection } from './graph';
import { defaultsOf } from '../scene/params';
import { sortKeys } from './timeline';
import { isSinkKey, sinkSchema, type AnimationDoc, type GraphEdge, type Keyframe, type PortRef, type TimelineEvent, type Track } from './types';

const withAnim = (doc: SceneDocument, a: Partial<AnimationDoc>): SceneDocument => ({ ...doc, animation: { ...doc.animation, ...a } });
const mapTrack = (doc: SceneDocument, id: string, fn: (t: Track) => Track): SceneDocument =>
  withAnim(doc, { tracks: doc.animation.tracks.map((t) => (t.id === id ? fn(t) : t)) });

export function findTrack(doc: SceneDocument, target: string, param: string): Track | undefined {
  return doc.animation.tracks.find((t) => t.target === target && t.param === param);
}

export function addTrack(doc: SceneDocument, target: string, param: string, name = ''): { doc: SceneDocument; id: string } {
  const id = uid('tr');
  const track: Track = { id, target, param, name, keys: [], mode: 'replace', weight: 1, enabled: true };
  return { doc: withAnim(doc, { tracks: [...doc.animation.tracks, track] }), id };
}

/** Add a key at time t (or update the key already there). Creates the track if needed. */
export function setKey(doc: SceneDocument, target: string, param: string, t: number, v: Keyframe['v'], easeId = 'easeInOut'): SceneDocument {
  let d = doc;
  let tr = findTrack(d, target, param);
  if (!tr) {
    const r = addTrack(d, target, param);
    d = r.doc;
    tr = findTrack(d, target, param)!;
  }
  const time = Math.max(0, Math.min(d.animation.duration, t));
  const existing = tr.keys.findIndex((k) => Math.abs(k.t - time) < 1e-3);
  const keys = [...tr.keys];
  if (existing >= 0) keys[existing] = { ...keys[existing], v };
  else keys.push({ t: time, v, ease: easeId });
  return mapTrack(d, tr.id, (x) => sortKeys({ ...x, keys }));
}

export function updateKey(doc: SceneDocument, trackId: string, index: number, patch: Partial<Keyframe>): SceneDocument {
  return mapTrack(doc, trackId, (t) => {
    const keys = t.keys.map((k, i) => (i === index ? { ...k, ...patch, t: patch.t !== undefined ? Math.max(0, patch.t) : k.t } : k));
    return { ...t, keys: [...keys].sort((a, b) => a.t - b.t) };
  });
}

export function removeKey(doc: SceneDocument, trackId: string, index: number): SceneDocument {
  return mapTrack(doc, trackId, (t) => ({ ...t, keys: t.keys.filter((_, i) => i !== index) }));
}

export function updateTrack(doc: SceneDocument, trackId: string, patch: Partial<Omit<Track, 'id' | 'keys'>>): SceneDocument {
  return mapTrack(doc, trackId, (t) => ({ ...t, ...patch }));
}

export function removeTrack(doc: SceneDocument, trackId: string): SceneDocument {
  return withAnim(doc, { tracks: doc.animation.tracks.filter((t) => t.id !== trackId) });
}

export function setAnimation(doc: SceneDocument, patch: Partial<Pick<AnimationDoc, 'enabled' | 'duration' | 'loop'>>): SceneDocument {
  const d = withAnim(doc, patch);
  if (patch.duration !== undefined) d.animation.duration = Math.min(3600, Math.max(0.1, patch.duration));
  return d;
}

export function addEvent(doc: SceneDocument, ev: Omit<TimelineEvent, 'id'>): { doc: SceneDocument; id: string } {
  const id = uid('ev');
  return { doc: withAnim(doc, { events: [...doc.animation.events, { ...ev, id }] }), id };
}

export function updateEvent(doc: SceneDocument, id: string, patch: Partial<TimelineEvent>): SceneDocument {
  return withAnim(doc, { events: doc.animation.events.map((e) => (e.id === id ? { ...e, ...patch, t: Math.max(0, patch.t ?? e.t) } : e)) });
}

export function removeEvent(doc: SceneDocument, id: string): SceneDocument {
  return withAnim(doc, { events: doc.animation.events.filter((e) => e.id !== id) });
}

// ------------------------------------------------------------------ graph

export function addNode(doc: SceneDocument, type: string, pos: [number, number]): { doc: SceneDocument; id: string } {
  const def = NODE_MAP[type];
  if (!def) throw new Error(`Unknown node type ${type}`);
  const id = uid('n');
  return {
    doc: { ...doc, graph: { ...doc.graph, nodes: [...doc.graph.nodes, { id, type, params: defaultsOf(nodeSchema(def)) }], layout: { ...doc.graph.layout, [id]: pos } } },
    id,
  };
}

export function removeNode(doc: SceneDocument, id: string): SceneDocument {
  const layout = { ...doc.graph.layout };
  delete layout[id];
  return {
    ...doc,
    graph: {
      ...doc.graph,
      nodes: doc.graph.nodes.filter((n) => n.id !== id),
      edges: doc.graph.edges.filter((e) => e.from.node !== id && e.to.node !== id),
      layout,
    },
  };
}

export function setNodeParam(doc: SceneDocument, id: string, key: string, value: ParamValue): SceneDocument {
  return { ...doc, graph: { ...doc.graph, nodes: doc.graph.nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, [key]: value } } : n)) } };
}

export function moveNode(doc: SceneDocument, key: string, pos: [number, number]): SceneDocument {
  return { ...doc, graph: { ...doc.graph, layout: { ...doc.graph.layout, [key]: [Math.round(pos[0]), Math.round(pos[1])] } } };
}

/** Connect an output to an input. Replaces any edge already feeding that input. */
export function connect(doc: SceneDocument, from: PortRef, to: PortRef): { doc: SceneDocument; error: string | null } {
  const error = validateConnection(doc, { from, to });
  if (error) return { doc, error };
  const edges: GraphEdge[] = [...doc.graph.edges.filter((e) => !(e.to.node === to.node && e.to.port === to.port)), { id: uid('e'), from, to }];
  let exposed = doc.graph.exposed;
  if (isSinkKey(to.node) && !(exposed[to.node] ?? []).includes(to.port)) exposed = { ...exposed, [to.node]: [...(exposed[to.node] ?? []), to.port] };
  return { doc: { ...doc, graph: { ...doc.graph, edges, exposed } }, error: null };
}

export function disconnect(doc: SceneDocument, edgeId: string): SceneDocument {
  return { ...doc, graph: { ...doc.graph, edges: doc.graph.edges.filter((e) => e.id !== edgeId) } };
}

export function exposePort(doc: SceneDocument, sink: string, param: string, on: boolean): SceneDocument {
  const cur = doc.graph.exposed[sink] ?? [];
  const next = on ? (cur.includes(param) ? cur : [...cur, param]) : cur.filter((p) => p !== param);
  const edges = on ? doc.graph.edges : doc.graph.edges.filter((e) => !(e.to.node === sink && e.to.port === param));
  return { ...doc, graph: { ...doc.graph, edges, exposed: { ...doc.graph.exposed, [sink]: next } } };
}

/**
 * Pipeline wiring: put effect `fxId` right after `after` ('renderer' = first in the chain,
 * 'output' = last, or another effect id) and enable it.
 */
export function placeEffect(doc: SceneDocument, fxId: string, after: string): SceneDocument {
  const fx = doc.effects.find((e) => e.id === fxId);
  if (!fx) return doc;
  const rest = doc.effects.filter((e) => e.id !== fxId);
  const enabled = { ...fx, enabled: true };
  let index: number;
  if (after === 'renderer') index = 0;
  else if (after === 'output') index = rest.length;
  else index = Math.max(0, rest.findIndex((e) => e.id === after) + 1);
  return { ...doc, effects: [...rest.slice(0, index), enabled, ...rest.slice(index)] };
}

/** Drop tracks, events, edges and layout entries that point to objects/effects that no longer exist. */
export function cleanupRefs(doc: SceneDocument): SceneDocument {
  const alive = (k: string) => !isSinkKey(k) || sinkSchema(doc, k) !== null;
  const nodeIds = new Set(doc.graph.nodes.map((n) => n.id));
  const okNode = (k: string) => (isSinkKey(k) ? alive(k) : nodeIds.has(k));
  return {
    ...doc,
    animation: {
      ...doc.animation,
      tracks: doc.animation.tracks.filter((t) => t.target === 'none' || alive(t.target)),
      events: doc.animation.events.filter((e) => !e.target || alive(e.target)),
    },
    graph: {
      ...doc.graph,
      edges: doc.graph.edges.filter((e) => okNode(e.from.node) && okNode(e.to.node)),
      layout: Object.fromEntries(Object.entries(doc.graph.layout).filter(([k]) => !isSinkKey(k) || alive(k))),
      exposed: Object.fromEntries(Object.entries(doc.graph.exposed).filter(([k]) => alive(k))),
    },
  };
}
