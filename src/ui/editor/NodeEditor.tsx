import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import {
  EFFECT_SCHEMAS,
  NODE_DEFS,
  NODE_MAP,
  animOps,
  isAnimatable,
  nodeSchema,
  sinkLabel,
  sinkParamDef,
  sinkSchema,
  type PortType,
  type SceneDocument,
} from '../../engine';
import { useEditor } from '../store';
import { getEditorEngine } from '../engine-host';
import { ParamControl } from './ParamControl';

const W = 196;
const HEAD = 24;
const ROW = 20;
const VIEW_KEY = 'glyphos.nodeview.v1';

type PipeType = 'geometry' | 'scene' | 'image';
type AnyType = PortType | PipeType;

interface UiPort {
  key: string;
  label: string;
  type: AnyType;
  pipeline?: boolean;
}

interface UiNode {
  id: string;
  title: string;
  kind: 'signal' | 'object' | 'section' | 'effect' | 'scene' | 'output';
  category: string;
  inputs: UiPort[];
  outputs: UiPort[];
  sink: boolean;
  dim?: boolean;
}

const TYPE_COLOR: Record<AnyType, string> = {
  float: '#e9b52f',
  vec3: '#5b9be0',
  color: '#d77fb0',
  bool: '#7fc28a',
  geometry: '#cfccc4',
  scene: '#cfccc4',
  image: '#cfccc4',
};

const paramType = (k: string): PortType => (k === 'vec3' ? 'vec3' : k === 'color' ? 'color' : k === 'bool' ? 'bool' : 'float');

function sinkPorts(doc: SceneDocument, sink: string): UiPort[] {
  const keys = new Set([...(doc.graph.exposed[sink] ?? []), ...doc.graph.edges.filter((e) => e.to.node === sink).map((e) => e.to.port)]);
  return [...keys]
    .map((k) => sinkParamDef(doc, sink, k))
    .filter((d): d is NonNullable<typeof d> => !!d)
    .map((d) => ({ key: d.key, label: d.label, type: paramType(d.kind) }));
}

function buildNodes(doc: SceneDocument): UiNode[] {
  const nodes: UiNode[] = [];
  for (const n of doc.graph.nodes) {
    const def = NODE_MAP[n.type];
    if (!def) continue;
    nodes.push({ id: n.id, title: def.label, kind: 'signal', category: def.category, sink: false, inputs: def.inputs.map((p) => ({ key: p.key, label: p.label, type: p.type })), outputs: def.outputs.map((p) => ({ key: p.key, label: p.label, type: p.type })) });
  }
  for (const o of doc.objects) {
    nodes.push({ id: `obj:${o.id}`, title: o.name, kind: 'object', category: o.type, sink: true, dim: !o.visible, inputs: sinkPorts(doc, `obj:${o.id}`), outputs: [{ key: 'out', label: 'geometry', type: 'geometry', pipeline: true }] });
  }
  nodes.push({ id: 'scene', title: 'Scene', kind: 'scene', category: 'pipeline', sink: false, inputs: [{ key: 'in', label: 'objects', type: 'geometry', pipeline: true }], outputs: [{ key: 'out', label: 'scene', type: 'scene', pipeline: true }] });
  nodes.push({ id: 'sec:render', title: 'Renderer', kind: 'section', category: 'pipeline', sink: true, inputs: [{ key: 'scene', label: 'scene', type: 'scene', pipeline: true }, ...sinkPorts(doc, 'sec:render')], outputs: [{ key: 'image', label: 'image', type: 'image', pipeline: true }] });
  for (const e of doc.effects) {
    nodes.push({ id: `fx:${e.id}`, title: EFFECT_SCHEMAS[e.type]?.label ?? e.type, kind: 'effect', category: 'post', sink: true, dim: !e.enabled, inputs: [{ key: 'in', label: 'image', type: 'image', pipeline: true }, ...sinkPorts(doc, `fx:${e.id}`)], outputs: [{ key: 'out', label: 'image', type: 'image', pipeline: true }] });
  }
  nodes.push({ id: 'output', title: 'Output', kind: 'output', category: 'pipeline', sink: false, inputs: [{ key: 'in', label: 'image', type: 'image', pipeline: true }], outputs: [] });
  for (const s of ['camera', 'lighting', 'dither', 'forces']) {
    nodes.push({ id: `sec:${s}`, title: s[0].toUpperCase() + s.slice(1), kind: 'section', category: 'section', sink: true, inputs: sinkPorts(doc, `sec:${s}`), outputs: [] });
  }
  return nodes;
}

/** Pipeline edges derived from the document (object visibility, effect order/enabled). */
function pipelineEdges(doc: SceneDocument): { id: string; from: [string, string]; to: [string, string] }[] {
  const out: { id: string; from: [string, string]; to: [string, string] }[] = [];
  for (const o of doc.objects) if (o.visible) out.push({ id: `p:obj:${o.id}`, from: [`obj:${o.id}`, 'out'], to: ['scene', 'in'] });
  out.push({ id: 'p:scene', from: ['scene', 'out'], to: ['sec:render', 'scene'] });
  let prev: [string, string] = ['sec:render', 'image'];
  for (const e of doc.effects.filter((x) => x.enabled)) {
    out.push({ id: `p:fx:${e.id}`, from: prev, to: [`fx:${e.id}`, 'in'] });
    prev = [`fx:${e.id}`, 'out'];
  }
  out.push({ id: 'p:out', from: prev, to: ['output', 'in'] });
  return out;
}

function defaultLayout(doc: SceneDocument, nodes: UiNode[]): Record<string, [number, number]> {
  const pos: Record<string, [number, number]> = {};
  let oy = 20, sy = 20;
  const enabledFx = doc.effects.filter((e) => e.enabled);
  for (const n of nodes) {
    const h = HEAD + (n.inputs.length + n.outputs.length) * ROW + (n.sink ? ROW : 0) + 8;
    if (n.kind === 'signal') { pos[n.id] = [20, sy]; sy += h + 16; }
    else if (n.kind === 'object') { pos[n.id] = [300, oy]; oy += h + 14; }
    else if (n.id === 'scene') pos[n.id] = [560, 20];
    else if (n.id === 'sec:render') pos[n.id] = [560, 120];
    else if (n.kind === 'effect') {
      const i = enabledFx.findIndex((e) => `fx:${e.id}` === n.id);
      pos[n.id] = i >= 0 ? [820 + i * 230, 120] : [820, 320 + doc.effects.findIndex((e) => `fx:${e.id}` === n.id) * 90];
    } else if (n.id === 'output') pos[n.id] = [820 + enabledFx.length * 230, 120];
    else { pos[n.id] = [300, oy]; oy += h + 14; }
  }
  return pos;
}

export function NodeEditor() {
  const doc = useEditor((s) => s.doc);
  const st = useEditor.getState();
  const nodes = useMemo(() => buildNodes(doc), [doc]);
  const defaults = useMemo(() => defaultLayout(doc, nodes), [doc, nodes]);
  const pos = (id: string): [number, number] => doc.graph.layout[id] ?? defaults[id] ?? [0, 0];
  const [view, setView] = useState<{ x: number; y: number; z: number }>(() => {
    try {
      return { x: 20, y: 10, z: 0.85, ...(JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as object) };
    } catch {
      return { x: 20, y: 10, z: 0.85 };
    }
  });
  const [selNode, setSelNode] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [wire, setWire] = useState<{ from: [string, string]; type: AnyType; pipeline: boolean; x: number; y: number } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [tick, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(view));
    } catch {
      /* ignore */
    }
  }, [view]);
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 200);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(null), 3500);
    return () => clearTimeout(id);
  }, [message]);

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const portXY = (nodeId: string, port: string, side: 'in' | 'out'): [number, number] => {
    const n = byId.get(nodeId);
    const [x, y] = pos(nodeId);
    if (!n) return [x, y];
    if (side === 'out') {
      const i = Math.max(0, n.outputs.findIndex((p) => p.key === port));
      return [x + W, y + HEAD + i * ROW + ROW / 2];
    }
    const i = Math.max(0, n.inputs.findIndex((p) => p.key === port));
    return [x, y + HEAD + (n.outputs.length + i) * ROW + ROW / 2];
  };
  const toGraph = (clientX: number, clientY: number): [number, number] => {
    const r = rootRef.current!.getBoundingClientRect();
    return [(clientX - r.left - view.x) / view.z, (clientY - r.top - view.y) / view.z];
  };

  const signalEdges = doc.graph.edges.map((e) => ({ id: e.id, from: [e.from.node, e.from.port] as [string, string], to: [e.to.node, e.to.port] as [string, string], pipeline: false }));
  const pipes = pipelineEdges(doc).map((e) => ({ ...e, pipeline: true }));

  const deleteEdge = (id: string) => {
    const s = useEditor.getState();
    if (!id.startsWith('p:')) {
      s.commit(animOps.disconnect(s.doc, id));
      return;
    }
    if (id.startsWith('p:obj:')) s.setObjectField(id.slice(6), 'visible', false);
    else if (id.startsWith('p:fx:')) {
      const fx = s.doc.effects.find((e) => e.id === id.slice(5));
      if (fx?.enabled) s.toggleEffect(fx.id);
    } else setMessage('The scene → renderer → output spine cannot be removed.');
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (!rootRef.current?.matches(':hover')) return;
      e.stopPropagation();
      e.preventDefault();
      const s = useEditor.getState();
      if (selEdge) {
        deleteEdge(selEdge);
        setSelEdge(null);
      } else if (selNode && !selNode.includes(':') && byId.get(selNode)?.kind === 'signal') {
        s.commit(animOps.removeNode(s.doc, selNode));
        setSelNode(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const connectTo = (toNode: string, toPort: string) => {
    if (!wire) return;
    const s = useEditor.getState();
    const target = byId.get(toNode);
    const tp = target?.inputs.find((p) => p.key === toPort);
    if (!target || !tp) return;
    if (wire.pipeline || tp.pipeline) {
      if (!wire.pipeline || !tp.pipeline || wire.type !== tp.type) {
        setMessage(`Type mismatch: ${wire.type} → ${tp.type}.`);
        return;
      }
      const [fromNode] = wire.from;
      if (wire.type === 'geometry' && fromNode.startsWith('obj:')) s.setObjectField(fromNode.slice(4), 'visible', true);
      else if (wire.type === 'image' && toNode.startsWith('fx:')) {
        if (toNode === fromNode) return setMessage('An effect cannot feed itself.');
        s.commit(animOps.placeEffect(s.doc, toNode.slice(3), fromNode === 'sec:render' ? 'renderer' : fromNode.slice(3)));
      } else if (wire.type === 'image' && toNode === 'output') {
        // Everything after the chosen source is bypassed.
        const order = s.doc.effects.filter((e) => e.enabled).map((e) => `fx:${e.id}`);
        const idx = fromNode === 'sec:render' ? -1 : order.indexOf(fromNode);
        if (fromNode !== 'sec:render' && idx < 0) s.commit(animOps.placeEffect(s.doc, fromNode.slice(3), 'output'));
        else {
          const drop = new Set(order.slice(idx + 1));
          s.commit({ ...s.doc, effects: s.doc.effects.map((e) => (drop.has(`fx:${e.id}`) ? { ...e, enabled: false } : e)) });
        }
      }
      return;
    }
    const r = animOps.connect(s.doc, { node: wire.from[0], port: wire.from[1] }, { node: toNode, port: toPort });
    if (r.error) setMessage(r.error);
    else s.commit(r.doc);
  };

  const startWire = (e: RPointerEvent, nodeId: string, port: UiPort) => {
    e.stopPropagation();
    const [x, y] = toGraph(e.clientX, e.clientY);
    setWire({ from: [nodeId, port.key], type: port.type, pipeline: !!port.pipeline, x, y });
    const el = rootRef.current!;
    const move = (ev: PointerEvent) => {
      const [gx, gy] = toGraph(ev.clientX, ev.clientY);
      setWire((w) => (w ? { ...w, x: gx, y: gy } : w));
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const t = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const portEl = t?.closest('[data-in-port]') as HTMLElement | null;
      if (portEl) connectTo(portEl.dataset.node!, portEl.dataset.inPort!);
      setWire(null);
    };
    el.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const startNodeDrag = (e: RPointerEvent<HTMLDivElement>, id: string) => {
    e.stopPropagation();
    setSelNode(id);
    setSelEdge(null);
    const start = pos(id);
    const sx = e.clientX, sy = e.clientY;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const s = useEditor.getState();
      s.commit(animOps.moveNode(s.doc, id, [start[0] + (ev.clientX - sx) / view.z, start[1] + (ev.clientY - sy) / view.z]), `move:${id}`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const bgDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('ne-svg')) return;
    setSelNode(null);
    setSelEdge(null);
    setPalette(false);
    const sx = e.clientX, sy = e.clientY, vx = view.x, vy = view.y;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setView((v) => ({ ...v, x: vx + ev.clientX - sx, y: vy + ev.clientY - sy }));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  useEffect(() => {
    const el = rootRef.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      setView((v) => {
        const z = Math.min(2, Math.max(0.3, v.z * Math.exp(-e.deltaY * 0.0015)));
        return { z, x: mx - ((mx - v.x) / v.z) * z, y: my - ((my - v.y) / v.z) * z };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const addNode = (type: string) => {
    const r = rootRef.current!.getBoundingClientRect();
    const [x, y] = toGraph(r.left + r.width * 0.35, r.top + r.height * 0.3);
    const res = animOps.addNode(st.doc, type, [x, y]);
    st.commit(res.doc);
    setSelNode(res.id);
    setPalette(false);
  };

  const curve = (a: [number, number], b: [number, number]) => {
    const dx = Math.max(40, Math.abs(b[0] - a[0]) * 0.5);
    return `M ${a[0]} ${a[1]} C ${a[0] + dx} ${a[1]}, ${b[0] - dx} ${b[1]}, ${b[0]} ${b[1]}`;
  };

  const engine = getEditorEngine();
  void tick;
  const live = (id: string, key: string) => {
    const v = engine?.animator.graph.outputOf(id)?.[key];
    if (v === undefined) return '';
    if (typeof v === 'number') return v.toFixed(2);
    if (typeof v === 'boolean') return v ? 'on' : 'off';
    return v.map((x) => x.toFixed(1)).join(',');
  };
  const selected = selNode ? byId.get(selNode) : undefined;
  const selSignal = selected?.kind === 'signal' ? doc.graph.nodes.find((n) => n.id === selNode) : undefined;
  const categories = [...new Set(NODE_DEFS.map((d) => d.category))];

  return (
    <div className="ne-wrap">
      <div className="ne" ref={rootRef} onPointerDown={bgDown}>
        <div className="ne-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
          <svg className="ne-svg" width={4000} height={3000} style={{ overflow: 'visible' }}>
            {[...pipes, ...signalEdges].map((e) => {
              const a = portXY(e.from[0], e.from[1], 'out');
              const b = portXY(e.to[0], e.to[1], 'in');
              const outPort = byId.get(e.from[0])?.outputs.find((p) => p.key === e.from[1]);
              const color = e.pipeline ? '#6e6c67' : TYPE_COLOR[outPort?.type ?? 'float'];
              return (
                <g key={e.id} onPointerDown={(ev) => { ev.stopPropagation(); setSelEdge(e.id); setSelNode(null); }}>
                  <path d={curve(a, b)} stroke="transparent" strokeWidth={10} fill="none" style={{ cursor: 'pointer' }} />
                  <path d={curve(a, b)} stroke={selEdge === e.id ? '#ffd35c' : color} strokeWidth={selEdge === e.id ? 2.5 : e.pipeline ? 2 : 1.5} strokeDasharray={e.pipeline ? '0' : '0'} fill="none" opacity={e.pipeline ? 0.7 : 0.95} />
                </g>
              );
            })}
            {wire && (() => {
              const a = portXY(wire.from[0], wire.from[1], 'out');
              return <path d={curve(a, [wire.x, wire.y])} stroke={TYPE_COLOR[wire.type]} strokeWidth={1.5} fill="none" strokeDasharray="4 3" />;
            })()}
          </svg>
          {nodes.map((n) => {
            const [x, y] = pos(n.id);
            const extras = n.sink ? (sinkSchema(doc, n.id) ?? []).filter((d) => isAnimatable(d) && !n.inputs.some((p) => p.key === d.key)) : [];
            return (
              <div key={n.id} className={`ne-node ${n.kind}${selNode === n.id ? ' sel' : ''}${n.dim ? ' dim' : ''}`} style={{ left: x, top: y, width: W }} onPointerDown={(e) => { e.stopPropagation(); setSelNode(n.id); setSelEdge(null); }}>
                <div className="ne-head" onPointerDown={(e) => startNodeDrag(e, n.id)}>
                  <span>{n.title}</span>
                  <span className="dim">{n.kind === 'signal' ? n.category : n.kind === 'object' ? n.category : ''}</span>
                </div>
                {n.outputs.map((p) => (
                  <div key={`o-${p.key}`} className="ne-row out" style={{ height: ROW }}>
                    {n.kind === 'signal' && <span className="live">{live(n.id, p.key)}</span>}
                    <span className="lbl">{p.label}</span>
                    <span className="dot" style={{ background: TYPE_COLOR[p.type] }} onPointerDown={(e) => startWire(e, n.id, p)} title={`${p.type} output — drag to connect`} />
                  </div>
                ))}
                {n.inputs.map((p) => {
                  const connected = doc.graph.edges.some((e) => e.to.node === n.id && e.to.port === p.key);
                  return (
                    <div key={`i-${p.key}`} className="ne-row in" style={{ height: ROW }} data-node={n.id} data-in-port={p.key}>
                      <span className="dot" style={{ background: TYPE_COLOR[p.type], outline: connected ? `1px solid ${TYPE_COLOR[p.type]}` : undefined }} data-node={n.id} data-in-port={p.key} />
                      <span className="lbl">{p.label}</span>
                      {n.sink && !p.pipeline && !connected && (
                        <button className="x" title="Hide port" onClick={(e) => { e.stopPropagation(); st.commit(animOps.exposePort(doc, n.id, p.key, false)); }}>×</button>
                      )}
                    </div>
                  );
                })}
                {n.sink && extras.length > 0 && (
                  <div className="ne-row" style={{ height: ROW }}>
                    <select className="ne-add" value="" onPointerDown={(e) => e.stopPropagation()} onChange={(e) => e.target.value && st.commit(animOps.exposePort(doc, n.id, e.target.value, true))}>
                      <option value="">+ parameter port</option>
                      {extras.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="ne-toolbar" onPointerDown={(e) => e.stopPropagation()}>
          <div className="menu">
            <button className={`btn${palette ? ' on' : ''}`} onClick={() => setPalette(!palette)}>+ Node ▾</button>
            {palette && (
              <div className="menu-pop" style={{ maxHeight: 320, overflow: 'auto' }}>
                {categories.map((c) => (
                  <div key={c}>
                    <div className="tree-group">{c}</div>
                    {NODE_DEFS.filter((d) => d.category === c).map((d) => (
                      <button key={d.type} onClick={() => addNode(d.type)}>{d.label}</button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          <button className="btn ghost" onClick={() => setView({ x: 20, y: 10, z: 0.85 })}>Reset view</button>
          {selEdge && <button className="btn danger" onClick={() => { deleteEdge(selEdge); setSelEdge(null); }}>Delete link</button>}
          {selSignal && <button className="btn danger" onClick={() => { st.commit(animOps.removeNode(doc, selSignal.id)); setSelNode(null); }}>Delete node</button>}
          {engine?.animator.graph.error && <span style={{ color: 'var(--danger)' }}>{engine.animator.graph.error}</span>}
          {message && <span className="ne-msg">{message}</span>}
        </div>
      </div>
      <div className="ne-side pscroll">
        {selSignal ? (
          <>
            <div className="insp-title"><div className="k">Node · {NODE_MAP[selSignal.type].category}</div><div className="v">{NODE_MAP[selSignal.type].label}</div></div>
            <div className="gb" style={{ padding: '6px 10px' }}>
              {nodeSchema(NODE_MAP[selSignal.type]).map((d) => {
                const connected = doc.graph.edges.some((e) => e.to.node === selSignal.id && e.to.port === d.key);
                return connected ? (
                  <div className="row" key={d.key}><label className="static">{d.label}</label><span className="dim">⇠ connected</span></div>
                ) : (
                  <ParamControl key={d.key} def={d} value={selSignal.params[d.key]} onChange={(v) => st.commit(animOps.setNodeParam(doc, selSignal.id, d.key, v), `np:${selSignal.id}.${d.key}`)} />
                );
              })}
            </div>
          </>
        ) : selected ? (
          <>
            <div className="insp-title"><div className="k">{selected.kind}</div><div className="v">{selected.id.includes(':') ? sinkLabel(doc, selected.id) : selected.title}</div></div>
            <div className="note">
              {selected.kind === 'object' && 'Connect “geometry” to Scene to render this object; delete the link to hide it. Expose parameter ports to drive them from signal nodes.'}
              {selected.kind === 'effect' && 'Wire image → effect to insert it in the chain; delete its incoming link to bypass it. Expose parameter ports to modulate it.'}
              {selected.kind === 'section' && 'Expose parameter ports (+ parameter port) and drive them from signal nodes.'}
              {(selected.kind === 'scene' || selected.kind === 'output') && 'Fixed spine of the render pipeline.'}
            </div>
          </>
        ) : (
          <div className="note">
            Drag from an output dot to an input dot. Types: <span style={{ color: TYPE_COLOR.float }}>float</span> · <span style={{ color: TYPE_COLOR.vec3 }}>vec3</span> · <span style={{ color: TYPE_COLOR.color }}>color</span> · <span style={{ color: TYPE_COLOR.bool }}>bool</span> · pipeline. Float broadcasts to vec3/color, bool ↔ float, vec3 ↔ color.
            Cycles are only allowed through a <b>Delay</b> node. Graph values override timeline and inspector values. Wheel zooms, drag the background to pan, Delete removes the selected link/node.
          </div>
        )}
      </div>
    </div>
  );
}
