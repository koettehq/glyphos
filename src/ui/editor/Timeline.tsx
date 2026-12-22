import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import {
  EASES,
  animOps,
  evaluateTrack,
  isAnimatable,
  sinkLabel,
  sinkParamDef,
  sinkSchema,
  type EventAction,
  type Keyframe,
  type ParamDef,
  type SceneDocument,
  type Track,
} from '../../engine';
import { useEditor } from '../store';
import { getEditorEngine } from '../engine-host';
import { ParamControl } from './ParamControl';

const ROW = 22;
const LEFT = 230;

function sinkOptions(doc: SceneDocument): [string, string][] {
  return [
    ...doc.objects.map((o): [string, string] => [`obj:${o.id}`, `● ${o.name}`]),
    ...['camera', 'lighting', 'render', 'dither', 'forces'].map((s): [string, string] => [`sec:${s}`, `◇ ${s[0].toUpperCase()}${s.slice(1)}`]),
    ...doc.effects.map((e): [string, string] => [`fx:${e.id}`, `≋ ${sinkLabel(doc, `fx:${e.id}`)}`]),
  ];
}

function paramOptions(doc: SceneDocument, sink: string): ParamDef[] {
  return (sinkSchema(doc, sink) ?? []).filter(isAnimatable);
}

const fmtV = (v: Keyframe['v'] | undefined) =>
  v === undefined ? '—' : typeof v === 'number' ? v.toFixed(3) : typeof v === 'boolean' ? (v ? 'on' : 'off') : `[${v.map((x) => x.toFixed(2)).join(', ')}]`;

/** Seek the engine (throttled to one seek per animation frame) and pause playback. */
function useScrub() {
  const pending = useRef<number | null>(null);
  return (t: number) => {
    const st = useEditor.getState();
    if (st.playing) st.setPlaying(false);
    const first = pending.current === null;
    pending.current = t;
    if (first) {
      requestAnimationFrame(() => {
        const v = pending.current;
        pending.current = null;
        if (v !== null) getEditorEngine()?.seek(v);
      });
    }
  };
}

function CurveEditor({ track, doc, selKey, onSelectKey }: { track: Track; doc: SceneDocument; selKey: number | null; onSelectKey: (i: number | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dur = doc.animation.duration;
  const numeric = track.keys.every((k) => typeof k.v === 'number');
  const range = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i <= 200; i++) {
      const v = evaluateTrack(track, (i / 200) * dur);
      const arr = typeof v === 'number' ? [v] : Array.isArray(v) ? v : typeof v === 'boolean' ? [v ? 1 : 0] : [];
      for (const x of arr) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
    const pad = (hi - lo) * 0.12;
    return [lo - pad, hi + pad];
  }, [track, dur]);
  const geo = () => {
    const c = ref.current!;
    const W = c.clientWidth, H = c.clientHeight;
    return { W, H, x: (t: number) => (t / dur) * W, y: (v: number) => H - ((v - range[0]) / (range[1] - range[0])) * H, t: (x: number) => (x / W) * dur, v: (y: number) => range[0] + (1 - y / H) * (range[1] - range[0]) };
  };
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { W, H, x, y } = geo();
    g.clearRect(0, 0, W, H);
    g.strokeStyle = '#1c1c1f';
    for (let i = 0; i <= 10; i++) {
      g.beginPath();
      g.moveTo((i / 10) * W, 0);
      g.lineTo((i / 10) * W, H);
      g.stroke();
    }
    g.fillStyle = '#4a4946';
    g.font = '10px JetBrains Mono, monospace';
    g.fillText(range[1].toFixed(2), 4, 11);
    g.fillText(range[0].toFixed(2), 4, H - 4);
    const comps = track.keys.length && Array.isArray(track.keys[0].v) ? (track.keys[0].v as number[]).length : 1;
    const colors = comps === 1 ? ['#e9b52f'] : ['#e2574c', '#7fc28a', '#5b9be0'];
    for (let c2 = 0; c2 < comps; c2++) {
      g.strokeStyle = colors[c2];
      g.beginPath();
      for (let i = 0; i <= 300; i++) {
        const t = (i / 300) * dur;
        const v = evaluateTrack(track, t);
        const val = typeof v === 'number' ? v : Array.isArray(v) ? v[c2] : v ? 1 : 0;
        if (i === 0) g.moveTo(x(t), y(val));
        else g.lineTo(x(t), y(val));
      }
      g.stroke();
    }
    track.keys.forEach((k, i) => {
      const val = typeof k.v === 'number' ? k.v : Array.isArray(k.v) ? k.v[0] : k.v ? 1 : 0;
      g.fillStyle = i === selKey ? '#ffd35c' : '#cfccc4';
      g.fillRect(x(k.t) - 4, y(val) - 4, 8, 8);
    });
  });
  const down = (e: RPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const { x, y } = geo();
    const hit = track.keys.findIndex((k) => {
      const val = typeof k.v === 'number' ? k.v : Array.isArray(k.v) ? k.v[0] : k.v ? 1 : 0;
      return Math.abs(x(k.t) - px) < 7 && Math.abs(y(val) - py) < 7;
    });
    onSelectKey(hit >= 0 ? hit : null);
    if (hit < 0 || !numeric) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const g2 = geo();
      const t = Math.max(0, Math.min(dur, g2.t(ev.clientX - r.left)));
      const v = g2.v(ev.clientY - r.top);
      const st = useEditor.getState();
      const def = sinkParamDef(st.doc, track.target, track.param);
      const clamped = def && def.kind === 'number' ? Math.min(def.max, Math.max(def.min, v)) : v;
      st.commit(animOps.updateKey(st.doc, track.id, hit, { t: ev.shiftKey ? Math.round(t * 10) / 10 : t, v: clamped }), `curve:${track.id}`);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  return <canvas ref={ref} className="curve" onPointerDown={down} title="Drag keys (Shift snaps time to 0.1 s)" />;
}

export function Timeline() {
  const doc = useEditor((s) => s.doc);
  const playing = useEditor((s) => s.playing);
  const anim = doc.animation;
  const [selTrack, setSelTrack] = useState<string | null>(null);
  const [selKey, setSelKey] = useState<number | null>(null);
  const [selEvent, setSelEvent] = useState<string | null>(null);
  const [addSink, setAddSink] = useState('');
  const laneRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [laneW, setLaneW] = useState(600);
  const scrub = useScrub();
  const st = useEditor.getState();
  const dur = anim.duration;

  useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setLaneW(el.clientWidth));
    ro.observe(el);
    setLaneW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Playhead follows the engine every frame without re-rendering React.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const e = getEditorEngine();
      if (!e) return;
      const t = e.animationTime;
      if (headRef.current) headRef.current.style.transform = `translateX(${(t / Math.max(1e-3, useEditor.getState().doc.animation.duration)) * (laneRef.current?.clientWidth ?? 0)}px)`;
      if (timeRef.current) timeRef.current.textContent = `${t.toFixed(2)} / ${useEditor.getState().doc.animation.duration.toFixed(2)} s`;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const tAtClient = (clientX: number) => {
    const r = laneRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - r.left) / r.width) * dur));
  };
  const nowT = () => getEditorEngine()?.animationTime ?? 0;

  const rulerDown = (e: RPointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    scrub(tAtClient(e.clientX));
    const move = (ev: PointerEvent) => scrub(tAtClient(ev.clientX));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const keyDown = (e: RPointerEvent<HTMLDivElement>, track: Track, index: number) => {
    e.stopPropagation();
    setSelTrack(track.id);
    setSelKey(index);
    setSelEvent(null);
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let cur = index;
    const move = (ev: PointerEvent) => {
      let t = tAtClient(ev.clientX);
      if (ev.shiftKey) t = Math.round(t * 10) / 10;
      const s = useEditor.getState();
      const before = s.doc.animation.tracks.find((x) => x.id === track.id)!;
      const movedT = before.keys[cur]?.t;
      const next = animOps.updateKey(s.doc, track.id, cur, { t });
      s.commit(next, `keymove:${track.id}`);
      const after = next.animation.tracks.find((x) => x.id === track.id)!;
      cur = after.keys.findIndex((k) => Math.abs(k.t - t) < 1e-9 && movedT !== undefined);
      if (cur < 0) cur = 0;
      setSelKey(cur);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  const addKeyAt = (track: Track, t: number) => {
    const s = useEditor.getState();
    const def = sinkParamDef(s.doc, track.target, track.param);
    const cur = evaluateTrack(track, t);
    const base = track.target === 'none' ? 0 : (s.doc as unknown as Record<string, Record<string, unknown>>)[track.target.slice(4)]?.[track.param];
    const objVal = track.target.startsWith('obj:') ? s.doc.objects.find((o) => `obj:${o.id}` === track.target)?.params[track.param] : undefined;
    const fxVal = track.target.startsWith('fx:') ? s.doc.effects.find((x) => `fx:${x.id}` === track.target)?.params[track.param] : undefined;
    const v = (cur ?? objVal ?? fxVal ?? base ?? (def?.kind === 'bool' ? false : 0)) as Keyframe['v'];
    s.commit(animOps.setKey(s.doc, track.target, track.param, t, v));
  };

  const track = anim.tracks.find((t) => t.id === selTrack) ?? null;
  const key = track && selKey !== null ? track.keys[selKey] : null;
  const keyDef = track ? sinkParamDef(doc, track.target, track.param) : null;
  const event = anim.events.find((e) => e.id === selEvent) ?? null;
  const ticks = Math.min(40, Math.max(4, Math.floor(laneW / 70)));

  return (
    <div className="timeline">
      <div className="tl-bar">
        <button className={`btn${playing ? '' : ' on'}`} onClick={() => st.setPlaying(!playing)}>{playing ? '❚❚' : '▶'}</button>
        <button className="btn ghost" title="Go to start" onClick={() => scrub(0)}>⏮</button>
        <button className="btn ghost" title="Step 1/60 s" onClick={() => getEditorEngine()?.stepFrame()}>▸|</button>
        <span ref={timeRef} className="hi" style={{ minWidth: 120 }}>0.00 s</span>
        <span className="dim">duration</span>
        <input type="number" style={{ width: 64 }} value={dur} step={0.5} min={0.1} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => st.commit(animOps.setAnimation(doc, { duration: Number(e.target.value) || 1 }), 'anim.duration')} />
        <select value={anim.loop} onChange={(e) => st.commit(animOps.setAnimation(doc, { loop: e.target.value as 'loop' }))}>
          <option value="loop">Loop</option>
          <option value="pingpong">Ping-pong</option>
          <option value="once">Once</option>
        </select>
        <button className={`toggle${anim.enabled ? ' on' : ''}`} onClick={() => st.commit(animOps.setAnimation(doc, { enabled: !anim.enabled }))}>{anim.enabled ? 'ANIM ON' : 'ANIM OFF'}</button>
        <span className="sep" />
        <select value={addSink} onChange={(e) => setAddSink(e.target.value)} style={{ maxWidth: 150 }}>
          <option value="">+ Track for…</option>
          <option value="none">Free curve (graph)</option>
          {sinkOptions(doc).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        {addSink && addSink !== 'none' && (
          <select value="" onChange={(e) => {
            if (!e.target.value) return;
            const r = animOps.addTrack(doc, addSink, e.target.value);
            st.commit(r.doc);
            setSelTrack(r.id);
            setAddSink('');
          }} style={{ maxWidth: 160 }}>
            <option value="">parameter…</option>
            {paramOptions(doc, addSink).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
        )}
        {addSink === 'none' && (
          <button className="btn" onClick={() => {
            const r = animOps.addTrack(doc, 'none', '', `curve ${anim.tracks.filter((t) => t.target === 'none').length + 1}`);
            let d = r.doc;
            d = animOps.setKey(d, 'none', '', 0, 0);
            st.commit(d);
            setSelTrack(r.id);
            setAddSink('');
          }}>Create</button>
        )}
        <button className="btn" onClick={() => {
          const r = animOps.addEvent(doc, { t: nowT(), action: 'log', target: '', param: '', value: null, label: 'marker' });
          st.commit(r.doc);
          setSelEvent(r.id);
          setSelTrack(null);
        }}>+ Event</button>
      </div>
      <div className="tl-grid" style={{ gridTemplateColumns: `${LEFT}px minmax(0,1fr)` }}>
        <div className="tl-head dim">{anim.tracks.length} track{anim.tracks.length === 1 ? '' : 's'} · {anim.events.length} event{anim.events.length === 1 ? '' : 's'}</div>
        <div className="tl-ruler" ref={laneRef} onPointerDown={rulerDown}>
          {Array.from({ length: ticks + 1 }, (_, i) => (
            <span key={i} className="tick" style={{ left: `${(i / ticks) * 100}%` }}>{((i / ticks) * dur).toFixed(dur < 10 ? 1 : 0)}</span>
          ))}
          {anim.events.map((ev) => (
            <span
              key={ev.id}
              className={`ev${ev.id === selEvent ? ' sel' : ''}`}
              style={{ left: `${(ev.t / dur) * 100}%` }}
              title={`${ev.action} ${ev.label}`}
              onPointerDown={(e) => {
                e.stopPropagation();
                setSelEvent(ev.id);
                setSelTrack(null);
                const el = e.currentTarget;
                el.setPointerCapture(e.pointerId);
                const move = (pe: PointerEvent) => {
                  const s = useEditor.getState();
                  s.commit(animOps.updateEvent(s.doc, ev.id, { t: tAtClient(pe.clientX) }), `evmove:${ev.id}`);
                };
                const up = () => {
                  el.removeEventListener('pointermove', move);
                  el.removeEventListener('pointerup', up);
                };
                el.addEventListener('pointermove', move);
                el.addEventListener('pointerup', up);
              }}
            >
              ▼
            </span>
          ))}
          <div className="playhead" ref={headRef} />
        </div>
        <div className="tl-tracks-left">
          {anim.tracks.map((tr) => {
            const def = sinkParamDef(doc, tr.target, tr.param);
            return (
              <div key={tr.id} className={`tl-track-h${tr.id === selTrack ? ' sel' : ''}${tr.enabled ? '' : ' off'}`} style={{ height: ROW }} onClick={() => { setSelTrack(tr.id); setSelEvent(null); setSelKey(null); }}>
                <span className="name" title={tr.target === 'none' ? `id ${tr.id}` : ''}>{tr.target === 'none' ? `◌ ${tr.name || tr.id}` : `${sinkLabel(doc, tr.target)} · ${def?.label ?? tr.param}`}</span>
                {tr.mode !== 'replace' && <span className="tag">{tr.mode}</span>}
                <button className="btn ghost" title="Add key at playhead" onClick={(e) => (e.stopPropagation(), addKeyAt(tr, nowT()))}>◆</button>
              </div>
            );
          })}
        </div>
        <div className="tl-tracks-right">
          {anim.tracks.map((tr) => (
            <div key={tr.id} className={`tl-lane${tr.id === selTrack ? ' sel' : ''}`} style={{ height: ROW }} onDoubleClick={(e) => addKeyAt(tr, tAtClient(e.clientX))}>
              {tr.keys.map((k, i) => (
                <div
                  key={i}
                  className={`key${tr.id === selTrack && i === selKey ? ' sel' : ''}`}
                  style={{ left: `${(k.t / dur) * 100}%` }}
                  title={`${k.t.toFixed(2)}s · ${fmtV(k.v)} · ${k.ease}`}
                  onPointerDown={(e) => keyDown(e, tr, i)}
                />
              ))}
            </div>
          ))}
          {!anim.tracks.length && <div className="note">No tracks. Click ◇ next to any numeric, vector, color or toggle parameter in the inspector to key it at the playhead, or use “+ Track for…”. Double-click a lane to add a key.</div>}
        </div>
      </div>
      {track && (
        <div className="tl-detail">
          <div className="tl-detail-l">
            <div className="row">
              <label className="static">Mode</label>
              <div className="ctl">
                <select value={track.mode} onChange={(e) => st.commit(animOps.updateTrack(doc, track.id, { mode: e.target.value as Track['mode'] }))}>
                  <option value="replace">Replace</option>
                  <option value="add">Add to base</option>
                  <option value="multiply">Multiply base</option>
                </select>
              </div>
            </div>
            <ParamControl def={{ kind: 'number', key: 'weight', label: 'Weight', min: 0, max: 1, step: 0.01, default: 1 }} value={track.weight} onChange={(v) => st.commit(animOps.updateTrack(doc, track.id, { weight: v as number }), `tw:${track.id}`)} />
            <div className="row">
              <label className="static">Track</label>
              <div className="ctl">
                <button className={`toggle${track.enabled ? ' on' : ''}`} onClick={() => st.commit(animOps.updateTrack(doc, track.id, { enabled: !track.enabled }))}>{track.enabled ? 'ON' : 'OFF'}</button>
                {track.target === 'none' && <span className="dim" title="Use in a Timeline curve node">id: {track.id}</span>}
                <button className="btn danger" onClick={() => { st.commit(animOps.removeTrack(doc, track.id)); setSelTrack(null); }}>Delete track</button>
              </div>
            </div>
            {key && selKey !== null && (
              <>
                <div className="tree-group" style={{ padding: '6px 0 2px' }}>Key {selKey + 1} / {track.keys.length}</div>
                <ParamControl def={{ kind: 'number', key: 't', label: 'Time (s)', min: 0, max: dur, step: 0.001, default: 0 }} value={key.t} onChange={(v) => st.commit(animOps.updateKey(doc, track.id, selKey, { t: v as number }), `kt:${track.id}`)} />
                {keyDef ? (
                  <ParamControl def={{ ...keyDef, label: 'Value' }} value={key.v as never} onChange={(v) => st.commit(animOps.updateKey(doc, track.id, selKey, { v: v as Keyframe['v'] }), `kv:${track.id}`)} />
                ) : (
                  <ParamControl def={{ kind: 'number', key: 'v', label: 'Value', min: -1000, max: 1000, step: 0.001, default: 0 }} value={key.v as number} onChange={(v) => st.commit(animOps.updateKey(doc, track.id, selKey, { v: v as number }), `kv:${track.id}`)} />
                )}
                <div className="row">
                  <label className="static">Ease → next</label>
                  <div className="ctl">
                    <select value={key.ease} onChange={(e) => st.commit(animOps.updateKey(doc, track.id, selKey, { ease: e.target.value, bezier: e.target.value === 'bezier' ? key.bezier ?? [0.25, 0.1, 0.25, 1] : undefined }))}>
                      {EASES.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                    <button className="btn danger" onClick={() => { st.commit(animOps.removeKey(doc, track.id, selKey)); setSelKey(null); }}>Del key</button>
                  </div>
                </div>
                {key.ease === 'bezier' && (
                  <div className="row">
                    <label className="static">Bézier x1 y1 x2 y2</label>
                    <div className="vec3" style={{ gridTemplateColumns: 'repeat(4, minmax(0,1fr))' }}>
                      {[0, 1, 2, 3].map((i) => (
                        <input key={i} type="number" step={0.05} value={(key.bezier ?? [0.25, 0.1, 0.25, 1])[i]} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => {
                          const b = [...(key.bezier ?? [0.25, 0.1, 0.25, 1])];
                          b[i] = i % 2 === 0 ? Math.min(1, Math.max(0, Number(e.target.value))) : Number(e.target.value);
                          st.commit(animOps.updateKey(doc, track.id, selKey, { bezier: b }), `kb:${track.id}`);
                        }} />
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          <CurveEditor track={track} doc={doc} selKey={selKey} onSelectKey={setSelKey} />
        </div>
      )}
      {event && (
        <div className="tl-detail">
          <div className="tl-detail-l">
            <ParamControl def={{ kind: 'number', key: 't', label: 'Time (s)', min: 0, max: dur, step: 0.001, default: 0 }} value={event.t} onChange={(v) => st.commit(animOps.updateEvent(doc, event.id, { t: v as number }), `et:${event.id}`)} />
            <div className="row">
              <label className="static">Action</label>
              <div className="ctl">
                <select value={event.action} onChange={(e) => st.commit(animOps.updateEvent(doc, event.id, { action: e.target.value as EventAction }))}>
                  <option value="log">Log marker</option>
                  <option value="burst">Particle burst (click)</option>
                  <option value="toggleVisible">Toggle object visibility</option>
                  <option value="setParam">Set parameter</option>
                </select>
              </div>
            </div>
            {(event.action === 'toggleVisible' || event.action === 'setParam') && (
              <div className="row">
                <label className="static">Target</label>
                <div className="ctl">
                  <select value={event.target} onChange={(e) => st.commit(animOps.updateEvent(doc, event.id, { target: e.target.value, param: '', value: null }))}>
                    <option value="">—</option>
                    {sinkOptions(doc).filter(([k]) => event.action === 'setParam' || k.startsWith('obj:')).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </div>
              </div>
            )}
            {event.action === 'setParam' && event.target && (
              <div className="row">
                <label className="static">Parameter</label>
                <div className="ctl">
                  <select value={event.param} onChange={(e) => {
                    const d = sinkParamDef(doc, event.target, e.target.value);
                    st.commit(animOps.updateEvent(doc, event.id, { param: e.target.value, value: d ? (Array.isArray(d.default) ? [...d.default] : d.default) : null }));
                  }}>
                    <option value="">—</option>
                    {paramOptions(doc, event.target).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                  </select>
                </div>
              </div>
            )}
            {event.action === 'setParam' && event.param && sinkParamDef(doc, event.target, event.param) && (
              <ParamControl def={{ ...sinkParamDef(doc, event.target, event.param)!, label: 'Value' }} value={event.value ?? undefined} onChange={(v) => st.commit(animOps.updateEvent(doc, event.id, { value: v }), `ev:${event.id}`)} />
            )}
            <div className="row">
              <label className="static">Label</label>
              <div className="ctl">
                <input type="text" value={event.label} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => st.commit(animOps.updateEvent(doc, event.id, { label: e.target.value }), `el:${event.id}`)} />
                <button className="btn danger" onClick={() => { st.commit(animOps.removeEvent(doc, event.id)); setSelEvent(null); }}>Delete</button>
              </div>
            </div>
          </div>
          <div className="note" style={{ alignSelf: 'start' }}>
            Events fire once when the playhead crosses them (also across loop wraps) and are replayed deterministically on seek. Set-parameter and visibility changes persist until a seek/restart replays the timeline.
          </div>
        </div>
      )}
    </div>
  );
}

