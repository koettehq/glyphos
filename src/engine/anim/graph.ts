/**
 * Signal node graph. Typed nodes (time, input, generators, math, vectors, temporal) produce
 * values that drive any animatable parameter of the scene (objects, sections, effects).
 *
 *  - Ports are typed (float, vec3, color, bool) with explicit, documented conversions.
 *  - The graph must be acyclic except through `delay` nodes, which output the previous step's
 *    value of their input: feedback loops are explicit and deterministic.
 *  - Evaluation runs once per fixed simulation step (120 Hz) in topological order, so stateful
 *    nodes (smooth, spring, integrate, envelope, random) are frame-rate independent.
 */
import { P, bool, enm, num, type ParamDef, type ParamValue, type ParamValues } from '../scene/params';
import type { SceneDocument } from '../scene/document';
import { snoise3 } from '../sim/noise';
import { hashString } from '../core/rng';
import type { GraphDoc, GraphEdge, GraphNode } from './types';
import { isSinkKey, sinkParamDef } from './types';

export type PortType = 'float' | 'vec3' | 'color' | 'bool';
export type Value = number | number[] | boolean;

export interface PortDef {
  key: string;
  label: string;
  type: PortType;
  default?: Value;
  min?: number;
  max?: number;
}

export interface GraphCtx {
  t: number;
  dt: number;
  step: number;
  seed: number;
  pointer: { x: number; y: number; active: boolean; down: boolean; focus: number[] };
  audio: { level: number; bass: number; mid: number; treble: number; beat: number };
  keys: ReadonlySet<string>;
  /** Value of a free timeline track (by id) at the current animation time. */
  track(id: string): number;
}

type State = Record<string, number>;
type In = Record<string, Value>;

export interface NodeDef {
  type: string;
  label: string;
  category: 'Input' | 'Generator' | 'Math' | 'Vector' | 'Temporal' | 'Animation';
  inputs: PortDef[];
  outputs: PortDef[];
  settings?: ParamDef[];
  /** Delay nodes break cycles: their output is last step's input. */
  temporal?: boolean;
  eval(i: In, p: ParamValues, s: State, c: GraphCtx, nodeId: string): Record<string, Value>;
}

const f = (key: string, label: string, def = 0, min = -1000, max = 1000): PortDef => ({ key, label, type: 'float', default: def, min, max });
const out = (key: string, label: string, type: PortType = 'float'): PortDef => ({ key, label, type });
const n = (v: Value | undefined, d = 0): number => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : Array.isArray(v) ? v[0] ?? d : d);
const v3 = (v: Value | undefined): number[] => (Array.isArray(v) ? v : typeof v === 'number' ? [v, v, v] : [0, 0, 0]);
const b = (v: Value | undefined): boolean => (typeof v === 'boolean' ? v : n(v) > 0.5);

function hsv(h: number, s: number, v: number): number[] {
  const i = Math.floor(((h % 1) + 1) % 1 * 6), fr = (((h % 1) + 1) % 1) * 6 - i;
  const p = v * (1 - s), q = v * (1 - fr * s), t = v * (1 - (1 - fr) * s);
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
}

export const NODE_DEFS: NodeDef[] = [
  // ---------------------------------------------------------------- input
  { type: 'time', label: 'Time', category: 'Input', inputs: [f('speed', 'Speed', 1)], outputs: [out('t', 'Seconds'), out('phase', 'Phase 0–1')],
    settings: [num('period', 'Phase period', 1, 0.01, 600, { step: 0.01 })],
    eval: (i, p, _s, c) => ({ t: c.t * n(i.speed, 1), phase: ((c.t * n(i.speed, 1)) / Math.max(0.01, P.num(p, 'period', 1))) % 1 }) },
  { type: 'pointer', label: 'Pointer', category: 'Input', inputs: [], outputs: [out('x', 'X (−1…1)'), out('y', 'Y (−1…1)'), out('active', 'Over viewport', 'bool'), out('down', 'Pressed', 'bool'), out('focus', 'World point', 'vec3')],
    eval: (_i, _p, _s, c) => ({ x: c.pointer.active ? c.pointer.x : 0, y: c.pointer.active ? c.pointer.y : 0, active: c.pointer.active, down: c.pointer.down, focus: c.pointer.focus }) },
  { type: 'audio', label: 'Audio', category: 'Input', inputs: [f('gain', 'Gain', 1, 0, 20)], outputs: [out('level', 'Level'), out('bass', 'Bass'), out('mid', 'Mid'), out('treble', 'Treble'), out('beat', 'Beat')],
    eval: (i, _p, _s, c) => { const g = n(i.gain, 1); return { level: c.audio.level * g, bass: c.audio.bass * g, mid: c.audio.mid * g, treble: c.audio.treble * g, beat: c.audio.beat }; } },
  { type: 'key', label: 'Key', category: 'Input', inputs: [], outputs: [out('down', 'Down', 'bool'), out('value', '0 / 1')],
    settings: [enm('code', 'Key', 'Space', [['Space', 'Space'], ['KeyW', 'W'], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyQ', 'Q'], ['KeyE', 'E'], ['ArrowUp', '↑'], ['ArrowDown', '↓'], ['ArrowLeft', '←'], ['ArrowRight', '→']])],
    eval: (_i, p, _s, c) => { const d = c.keys.has(P.str(p, 'code', 'Space')); return { down: d, value: d ? 1 : 0 }; } },
  // ---------------------------------------------------------------- generators
  { type: 'constant', label: 'Constant', category: 'Generator', inputs: [f('value', 'Value', 1)], outputs: [out('out', 'Value')], eval: (i) => ({ out: n(i.value) }) },
  { type: 'lfo', label: 'LFO', category: 'Generator', inputs: [f('freq', 'Frequency (Hz)', 0.5, 0, 100), f('amp', 'Amplitude', 1), f('offset', 'Offset', 0), f('phase', 'Phase', 0, 0, 1)],
    settings: [enm('shape', 'Shape', 'sine', [['sine', 'Sine'], ['triangle', 'Triangle'], ['saw', 'Saw'], ['square', 'Square']])],
    outputs: [out('out', 'Value')],
    eval: (i, p, _s, c) => {
      const x = c.t * n(i.freq, 0.5) + n(i.phase);
      const fr = x - Math.floor(x);
      const shape = P.str(p, 'shape', 'sine');
      const w = shape === 'triangle' ? 1 - 4 * Math.abs(fr - 0.5) : shape === 'saw' ? fr * 2 - 1 : shape === 'square' ? (fr < 0.5 ? 1 : -1) : Math.sin(x * Math.PI * 2);
      return { out: n(i.offset) + w * n(i.amp, 1) };
    } },
  { type: 'noise', label: 'Noise 1D', category: 'Generator', inputs: [f('speed', 'Speed', 0.5, 0, 50), f('amp', 'Amplitude', 1), f('offset', 'Offset', 0)], outputs: [out('out', 'Value')],
    eval: (i, _p, _s, c, id) => ({ out: n(i.offset) + snoise3(c.t * n(i.speed, 0.5), (hashString(id) % 997) * 0.37 + c.seed * 0.01, 3.7) * n(i.amp, 1) }) },
  { type: 'random', label: 'Random (sample & hold)', category: 'Generator', inputs: [f('rate', 'Rate (Hz)', 1, 0, 120), f('min', 'Min', 0), f('max', 'Max', 1)], outputs: [out('out', 'Value')],
    eval: (i, _p, s, c, id) => {
      const k = Math.floor(c.t * n(i.rate, 1));
      if (s.k !== k || s.v === undefined) {
        s.k = k;
        let h = hashString(`${id}:${k}:${c.seed}`);
        h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
        s.v = h / 4294967296;
      }
      return { out: n(i.min) + (n(i.max, 1) - n(i.min)) * s.v };
    } },
  // ---------------------------------------------------------------- math
  { type: 'add', label: 'Add', category: 'Math', inputs: [f('a', 'A'), f('b', 'B')], outputs: [out('out', 'A + B')], eval: (i) => ({ out: n(i.a) + n(i.b) }) },
  { type: 'subtract', label: 'Subtract', category: 'Math', inputs: [f('a', 'A'), f('b', 'B')], outputs: [out('out', 'A − B')], eval: (i) => ({ out: n(i.a) - n(i.b) }) },
  { type: 'multiply', label: 'Multiply', category: 'Math', inputs: [f('a', 'A', 1), f('b', 'B', 1)], outputs: [out('out', 'A × B')], eval: (i) => ({ out: n(i.a, 1) * n(i.b, 1) }) },
  { type: 'mapRange', label: 'Map range', category: 'Math', inputs: [f('in', 'In'), f('inMin', 'In min', -1), f('inMax', 'In max', 1), f('outMin', 'Out min', 0), f('outMax', 'Out max', 1)],
    settings: [bool('clamp', 'Clamp', true)], outputs: [out('out', 'Out')],
    eval: (i, p) => {
      let u = (n(i.in) - n(i.inMin, -1)) / ((n(i.inMax, 1) - n(i.inMin, -1)) || 1e-9);
      if (P.bool(p, 'clamp')) u = Math.min(1, Math.max(0, u));
      return { out: n(i.outMin) + (n(i.outMax, 1) - n(i.outMin)) * u };
    } },
  { type: 'clamp', label: 'Clamp', category: 'Math', inputs: [f('in', 'In'), f('min', 'Min', 0), f('max', 'Max', 1)], outputs: [out('out', 'Out')], eval: (i) => ({ out: Math.min(n(i.max, 1), Math.max(n(i.min), n(i.in))) }) },
  { type: 'abs', label: 'Abs', category: 'Math', inputs: [f('in', 'In')], outputs: [out('out', '|In|')], eval: (i) => ({ out: Math.abs(n(i.in)) }) },
  { type: 'pow', label: 'Power', category: 'Math', inputs: [f('base', 'Base', 1), f('exp', 'Exponent', 2)], outputs: [out('out', 'Out')], eval: (i) => ({ out: Math.pow(Math.abs(n(i.base, 1)), n(i.exp, 2)) * Math.sign(n(i.base, 1)) }) },
  { type: 'mix', label: 'Mix', category: 'Math', inputs: [f('a', 'A'), f('b', 'B', 1), f('t', 'T', 0.5)], outputs: [out('out', 'Out')], eval: (i) => ({ out: n(i.a) + (n(i.b, 1) - n(i.a)) * n(i.t, 0.5) }) },
  { type: 'greater', label: 'Greater than', category: 'Math', inputs: [f('a', 'A'), f('b', 'B')], outputs: [out('out', 'A > B', 'bool')], eval: (i) => ({ out: n(i.a) > n(i.b) }) },
  { type: 'select', label: 'Select', category: 'Math', inputs: [{ key: 'cond', label: 'Condition', type: 'bool', default: false }, f('a', 'If true', 1), f('b', 'If false', 0)], outputs: [out('out', 'Out')],
    eval: (i) => ({ out: b(i.cond) ? n(i.a, 1) : n(i.b) }) },
  // ---------------------------------------------------------------- vectors / color
  { type: 'vec3', label: 'Compose vec3', category: 'Vector', inputs: [f('x', 'X'), f('y', 'Y'), f('z', 'Z')], outputs: [out('out', 'Vector', 'vec3')], eval: (i) => ({ out: [n(i.x), n(i.y), n(i.z)] }) },
  { type: 'split', label: 'Split vec3', category: 'Vector', inputs: [{ key: 'v', label: 'Vector', type: 'vec3', default: [0, 0, 0] }], outputs: [out('x', 'X'), out('y', 'Y'), out('z', 'Z')],
    eval: (i) => { const a = v3(i.v); return { x: a[0], y: a[1], z: a[2] }; } },
  { type: 'orbit', label: 'Orbit', category: 'Vector', inputs: [f('angle', 'Angle (turns)'), f('radius', 'Radius', 3, 0, 1000), f('height', 'Height', 0)], outputs: [out('out', 'Position', 'vec3')],
    eval: (i) => { const a = n(i.angle) * Math.PI * 2, r = n(i.radius, 3); return { out: [Math.cos(a) * r, n(i.height), Math.sin(a) * r] }; } },
  { type: 'hsv', label: 'HSV color', category: 'Vector', inputs: [f('h', 'Hue (0–1)', 0.1, -100, 100), f('s', 'Saturation', 0.7, 0, 1), f('v', 'Value', 1, 0, 4)], outputs: [out('out', 'Color', 'color')],
    eval: (i) => ({ out: hsv(n(i.h, 0.1), Math.min(1, Math.max(0, n(i.s, 0.7))), Math.max(0, n(i.v, 1))) }) },
  { type: 'mixColor', label: 'Mix colors', category: 'Vector', inputs: [{ key: 'a', label: 'A', type: 'color', default: [0, 0, 0] }, { key: 'b', label: 'B', type: 'color', default: [1, 1, 1] }, f('t', 'T', 0.5)], outputs: [out('out', 'Color', 'color')],
    eval: (i) => { const a = v3(i.a), bb = v3(i.b), t = n(i.t, 0.5); return { out: a.map((x, k) => x + (bb[k] - x) * t) }; } },
  // ---------------------------------------------------------------- temporal
  { type: 'smooth', label: 'Smooth', category: 'Temporal', inputs: [f('in', 'In'), f('rate', 'Rate (1/s)', 4, 0, 200)], outputs: [out('out', 'Out')],
    eval: (i, _p, s, c) => { const x = n(i.in); if (s.y === undefined) s.y = x; s.y += (x - s.y) * (1 - Math.exp(-n(i.rate, 4) * c.dt)); return { out: s.y }; } },
  { type: 'spring', label: 'Spring', category: 'Temporal', inputs: [f('in', 'Target'), f('stiffness', 'Stiffness', 40, 0, 2000), f('damping', 'Damping', 4, 0, 200)], outputs: [out('out', 'Out')],
    eval: (i, _p, s, c) => {
      if (s.x === undefined) { s.x = n(i.in); s.v = 0; }
      s.v += ((n(i.in) - s.x) * n(i.stiffness, 40) - s.v * n(i.damping, 4)) * c.dt;
      s.x += s.v * c.dt;
      return { out: s.x };
    } },
  { type: 'integrate', label: 'Integrate', category: 'Temporal', inputs: [f('in', 'Rate'), f('reset', 'Wrap at (0 = never)', 0, 0, 1e6)], outputs: [out('out', 'Sum')],
    eval: (i, _p, s, c) => { s.y = (s.y ?? 0) + n(i.in) * c.dt; const w = n(i.reset); if (w > 0) s.y = ((s.y % w) + w) % w; return { out: s.y }; } },
  { type: 'envelope', label: 'Envelope', category: 'Temporal', inputs: [{ key: 'trigger', label: 'Trigger', type: 'bool', default: false }, f('attack', 'Attack (s)', 0.05, 0, 30), f('decay', 'Decay (s)', 0.6, 0, 60)], outputs: [out('out', 'Envelope')],
    eval: (i, _p, s, c) => {
      const tr = b(i.trigger);
      if (tr && !s.prev) s.phase = 1; // rising edge → attack
      s.prev = tr ? 1 : 0;
      s.y = s.y ?? 0;
      if (s.phase === 1) {
        s.y += c.dt / Math.max(1e-3, n(i.attack, 0.05));
        if (s.y >= 1) { s.y = 1; s.phase = 2; }
      } else s.y = Math.max(0, s.y - c.dt / Math.max(1e-3, n(i.decay, 0.6)));
      return { out: s.y };
    } },
  { type: 'delay', label: 'Delay (feedback)', category: 'Temporal', temporal: true, inputs: [f('in', 'In'), f('initial', 'Initial', 0)], outputs: [out('out', 'Previous step')],
    eval: (i, _p, s) => ({ out: s.y ?? n(i.initial) }) },
  // ---------------------------------------------------------------- animation
  { type: 'track', label: 'Timeline curve', category: 'Animation', inputs: [f('scale', 'Scale', 1), f('offset', 'Offset', 0)], settings: [{ kind: 'text', key: 'trackId', label: 'Track id', default: '', maxLength: 64 }], outputs: [out('out', 'Value')],
    eval: (i, p, _s, c) => ({ out: c.track(P.str(p, 'trackId')) * n(i.scale, 1) + n(i.offset) }) },
];

export const NODE_MAP: Record<string, NodeDef> = Object.fromEntries(NODE_DEFS.map((d) => [d.type, d]));

/** Parameter schema of a node: unconnected input defaults + settings. */
export function nodeSchema(def: NodeDef): ParamDef[] {
  const ports: ParamDef[] = def.inputs.map((p) => {
    if (p.type === 'float') return num(p.key, p.label, n(p.default), p.min ?? -1000, p.max ?? 1000, { step: 0.001, group: 'Inputs' });
    if (p.type === 'bool') return bool(p.key, p.label, b(p.default), { group: 'Inputs' });
    if (p.type === 'color') return { kind: 'color', key: p.key, label: p.label, default: v3(p.default) as [number, number, number], group: 'Inputs' };
    return { kind: 'vec3', key: p.key, label: p.label, default: v3(p.default) as [number, number, number], min: -1000, max: 1000, step: 0.01, group: 'Inputs' };
  });
  return [...ports, ...(def.settings ?? []).map((d) => ({ ...d, group: 'Settings' }))];
}

// ------------------------------------------------------------------ types & conversions

export function paramPortType(def: ParamDef): PortType | null {
  if (def.kind === 'number') return 'float';
  if (def.kind === 'vec3') return 'vec3';
  if (def.kind === 'color') return 'color';
  if (def.kind === 'bool') return 'bool';
  return null;
}

/** Allowed implicit conversions (documented in ENGINE.md). */
export function canConvert(from: PortType, to: PortType): boolean {
  if (from === to) return true;
  if (from === 'float') return true; // broadcast to vec3/color, > 0.5 for bool
  if (from === 'bool') return to === 'float';
  return (from === 'vec3' && to === 'color') || (from === 'color' && to === 'vec3');
}

export function convert(v: Value, from: PortType, to: PortType): Value {
  if (from === to) return v;
  if (to === 'float') return n(v);
  if (to === 'bool') return b(v);
  return v3(v);
}

export function outputType(doc: SceneDocument, ref: { node: string; port: string }): PortType | null {
  const node = doc.graph.nodes.find((x) => x.id === ref.node);
  const def = node && NODE_MAP[node.type];
  return def?.outputs.find((o) => o.key === ref.port)?.type ?? null;
}

export function inputType(doc: SceneDocument, ref: { node: string; port: string }): PortType | null {
  if (isSinkKey(ref.node)) {
    const d = sinkParamDef(doc, ref.node, ref.port);
    return d ? paramPortType(d) : null;
  }
  const node = doc.graph.nodes.find((x) => x.id === ref.node);
  const def = node && NODE_MAP[node.type];
  return def?.inputs.find((o) => o.key === ref.port)?.type ?? null;
}

/**
 * Topological order of signal nodes. Edges into `delay` nodes are not dependencies (the delay
 * outputs its stored state), so any cycle must pass through a delay. Returns null on a cycle.
 */
export function signalOrder(graph: GraphDoc): string[] | null {
  const ids = graph.nodes.map((x) => x.id);
  const temporal = new Set(graph.nodes.filter((x) => NODE_MAP[x.type]?.temporal).map((x) => x.id));
  const indeg = new Map(ids.map((id) => [id, 0]));
  const adj = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of graph.edges) {
    if (!indeg.has(e.from.node) || !indeg.has(e.to.node) || temporal.has(e.to.node)) continue;
    adj.get(e.from.node)!.push(e.to.node);
    indeg.set(e.to.node, indeg.get(e.to.node)! + 1);
  }
  const queue = ids.filter((id) => indeg.get(id) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const t of adj.get(id)!) {
      indeg.set(t, indeg.get(t)! - 1);
      if (indeg.get(t) === 0) queue.push(t);
    }
  }
  return order.length === ids.length ? order : null;
}

/** Validate a prospective connection. Returns an error message or null if valid. */
export function validateConnection(doc: SceneDocument, edge: Omit<GraphEdge, 'id'>): string | null {
  if (edge.from.node === edge.to.node) return 'A node cannot connect to itself.';
  const ft = outputType(doc, edge.from);
  if (!ft) return 'Unknown output port.';
  const tt = inputType(doc, edge.to);
  if (!tt) return isSinkKey(edge.to.node) ? 'This parameter cannot be driven (structural or not numeric).' : 'Unknown input port.';
  if (!canConvert(ft, tt)) return `Type mismatch: ${ft} → ${tt}.`;
  if (!isSinkKey(edge.to.node)) {
    const trial: GraphDoc = { ...doc.graph, edges: [...doc.graph.edges.filter((e) => !(e.to.node === edge.to.node && e.to.port === edge.to.port)), { ...edge, id: 'trial' }] };
    if (!signalOrder(trial)) return 'This connection creates a cycle. Route feedback through a Delay node.';
  }
  return null;
}

// ------------------------------------------------------------------ runtime

/** Evaluates the graph once per fixed step and reports values for parameter sinks. */
export class GraphRuntime {
  private state = new Map<string, State>();
  private outputs = new Map<string, Record<string, Value>>();
  private orderKey = '';
  private order: string[] = [];
  error: string | null = null;

  reset(): void {
    this.state.clear();
    this.outputs.clear();
  }

  /** Last computed outputs (for the editor's live port readouts). */
  outputOf(nodeId: string): Record<string, Value> | undefined {
    return this.outputs.get(nodeId);
  }

  step(doc: SceneDocument, ctx: GraphCtx): Map<string, Value> {
    const g = doc.graph;
    const sinks = new Map<string, Value>();
    if (!g.nodes.length) return sinks;
    const key = g.nodes.map((x) => x.id).join(',') + '|' + g.edges.map((e) => `${e.from.node}>${e.to.node}`).join(',');
    if (key !== this.orderKey) {
      const o = signalOrder(g);
      this.order = o ?? [];
      this.error = o ? null : 'Graph contains a cycle without a Delay node: evaluation stopped.';
      this.orderKey = key;
    }
    const byId = new Map(g.nodes.map((x) => [x.id, x]));
    const incoming = new Map<string, GraphEdge>();
    for (const e of g.edges) incoming.set(`${e.to.node}.${e.to.port}`, e);
    const read = (node: GraphNode, port: { key: string; type: PortType; default?: Value }): Value => {
      const e = incoming.get(`${node.id}.${port.key}`);
      if (e) {
        const src = this.outputs.get(e.from.node)?.[e.from.port];
        const ft = outputType(doc, e.from);
        if (src !== undefined && ft) return convert(src, ft, port.type);
      }
      const pv = node.params[port.key];
      return (pv as Value | undefined) ?? port.default ?? 0;
    };
    for (const id of this.order) {
      const node = byId.get(id);
      const def = node && NODE_MAP[node.type];
      if (!node || !def) continue;
      const inputs: In = {};
      if (!def.temporal) for (const p of def.inputs) inputs[p.key] = read(node, p);
      else inputs.initial = read(node, def.inputs[1]);
      let st = this.state.get(id);
      if (!st) this.state.set(id, (st = {}));
      this.outputs.set(id, def.eval(inputs, node.params, st, ctx, id));
    }
    // Delays latch their current input for the next step.
    for (const id of this.order) {
      const node = byId.get(id)!;
      if (!NODE_MAP[node.type]?.temporal) continue;
      this.state.get(id)!.y = n(read(node, NODE_MAP[node.type].inputs[0]));
    }
    for (const e of g.edges) {
      if (!isSinkKey(e.to.node)) continue;
      const src = this.outputs.get(e.from.node)?.[e.from.port];
      const ft = outputType(doc, e.from);
      const tt = inputType(doc, e.to);
      if (src === undefined || !ft || !tt) continue;
      sinks.set(`${e.to.node}|${e.to.port}`, convert(src, ft, tt));
    }
    return sinks;
  }
}

/** Clamp a value to a parameter definition. */
export function clampToParam(def: ParamDef, v: Value): ParamValue {
  if (def.kind === 'number') return Math.min(def.max, Math.max(def.min, n(v)));
  if (def.kind === 'bool') return b(v);
  if (def.kind === 'color') return v3(v).map((x) => Math.min(1, Math.max(0, x)));
  if (def.kind === 'vec3') return v3(v).map((x) => Math.min(def.max, Math.max(def.min, x)));
  return v as ParamValue;
}
