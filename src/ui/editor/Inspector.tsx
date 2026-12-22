import { useMemo, useState } from 'react';
import {
  CAMERA_SCHEMA,
  DITHER_MAP,
  DITHER_SCHEMA,
  EFFECT_SCHEMAS,
  FORCES_SCHEMA,
  LIGHTING_SCHEMA,
  RENDER_SCHEMA,
  objectSchema,
  animOps,
  animationTime,
  evaluateTrack,
  isAnimatable,
  type ParamDef,
  type ParamValue,
  type ParamValues,
} from '../../engine';
import { useEditor } from '../store';
import { getEditorEngine } from '../engine-host';
import { ParamControl } from './ParamControl';

/**
 * A parameter row that knows about animation: ◇/◆ keys the value at the playhead; when a
 * replace-mode track drives the parameter, the control shows the animated value and edits
 * write keys (auto-key); when a graph edge drives it, the control is locked.
 */
function AnimRow({ def, sink, value, onChange }: { def: ParamDef; sink: string; value: ParamValue | undefined; onChange: (v: ParamValue) => void }) {
  const doc = useEditor((s) => s.doc);
  useEditor((s) => s.stats?.simTime);
  const track = animOps.findTrack(doc, sink, def.key);
  const driven = doc.graph.edges.some((e) => e.to.node === sink && e.to.port === def.key);
  const at = getEditorEngine()?.animationTime ?? animationTime(doc.animation, 0);
  const keyed = !!track && track.keys.some((k) => Math.abs(k.t - at) < 1e-3);
  const autoKey = !!track && track.enabled && track.mode === 'replace' && doc.animation.enabled && track.keys.length > 0;
  const shown = autoKey ? ((evaluateTrack(track!, at) as ParamValue | undefined) ?? value) : value;
  // Read the playhead at edit time (the render-time value can be stale while paused/hidden).
  const setKeyAt = (v: ParamValue) => {
    const now = getEditorEngine()?.animationTime ?? at;
    const s = useEditor.getState();
    s.commit(animOps.setKey(s.doc, sink, def.key, now, v as never), `key:${sink}.${def.key}@${now.toFixed(3)}`);
  };
  return (
    <div className={`krow${driven ? ' driven' : ''}${track ? ' animated' : ''}`}>
      {driven ? (
        <div className="row">
          <label className="static" title={def.label}>{def.label}</label>
          <span className="dim">⇠ driven by node graph</span>
        </div>
      ) : (
        <ParamControl def={def} value={shown} onChange={(v) => (autoKey ? setKeyAt(v) : onChange(v))} />
      )}
      <button
        className={`kbtn${keyed ? ' on' : track ? ' has' : ''}`}
        title={track ? `Animated (${track.keys.length} keys) — click to key at ${at.toFixed(2)}s` : `Add keyframe at ${at.toFixed(2)}s`}
        onClick={() => setKeyAt((shown ?? def.default) as ParamValue)}
      >
        {track ? '◆' : '◇'}
      </button>
    </div>
  );
}

function Groups({ defs, values, onChange, hidden, sink }: { defs: ParamDef[]; values: ParamValues; onChange: (k: string, v: ParamValue) => void; hidden?: Set<string>; sink?: string }) {
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => {
    const m = new Map<string, ParamDef[]>();
    for (const d of defs) {
      if (hidden?.has(d.key)) continue;
      const g = d.group ?? 'Parameters';
      if (!m.has(g)) m.set(g, []);
      m.get(g)!.push(d);
    }
    return [...m.entries()];
  }, [defs, hidden]);
  return (
    <>
      {groups.map(([g, list]) => (
        <div className="group" key={g}>
          <div className="gh" onClick={() => setClosed((c) => ({ ...c, [g]: !c[g] }))}>
            <span>{closed[g] ? '▸' : '▾'}</span>
            {g}
          </div>
          {!closed[g] && (
            <div className="gb">
              {list.map((d) =>
                sink && isAnimatable(d) ? (
                  <AnimRow key={d.key} def={d} sink={sink} value={values[d.key]} onChange={(v) => onChange(d.key, v)} />
                ) : (
                  <ParamControl key={d.key} def={d} value={values[d.key]} onChange={(v) => onChange(d.key, v)} />
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </>
  );
}

const TYPE_LABEL: Record<string, string> = { sdf: 'SDF solid', points: 'Point cloud', group: 'Group', particles: 'GPU particles', creature: 'Creature', flock: 'Flock / school', automaton: 'Grid simulation', nbody: 'N-body gravity' };

function AudioPanel() {
  const [state, setState] = useState<string>(() => getEditorEngine()?.audio.source ?? 'none');
  const [err, setErr] = useState<string | null>(null);
  const stats = useEditor((s) => s.stats);
  const e = getEditorEngine();
  const lv = e?.audio.levels;
  const bar = (v: number) => '█'.repeat(Math.round(Math.min(1, v) * 16)).padEnd(16, '·');
  const run = async (fn: () => Promise<void>) => {
    setErr(null);
    try {
      await fn();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
    setState(getEditorEngine()?.audio.source ?? 'none');
  };
  void stats;
  return (
    <div className="group">
      <div className="gb" style={{ paddingTop: 8 }}>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <button className={`btn${state === 'mic' ? ' on' : ''}`} onClick={() => void run(async () => getEditorEngine()?.audio.enableMic())}>Microphone</button>
          <label className={`btn${state === 'file' ? ' on' : ''}`} style={{ display: 'inline-flex', alignItems: 'center' }}>
            Audio file…
            <input type="file" accept="audio/*" hidden onChange={(ev) => {
              const f = ev.target.files?.[0];
              if (f) void run(async () => getEditorEngine()?.audio.playFile(f));
              ev.target.value = '';
            }} />
          </label>
          <button className="btn" disabled={state === 'none'} onClick={() => (getEditorEngine()?.audio.stop(), setState('none'))}>Stop</button>
        </div>
        {err && <div className="hint" style={{ paddingLeft: 0, color: 'var(--danger)' }}>{err}</div>}
        {lv && state !== 'none' && (
          <pre style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--dim)' }}>
            {`bass   ${bar(lv.bass)}\nmid    ${bar(lv.mid)}\ntreble ${bar(lv.treble)}\nbeat   ${bar(lv.beat)}`}
          </pre>
        )}
        <div className="hint" style={{ paddingLeft: 0 }}>Audio drives: object “Audio pulse”, particle/creature/flock “Audio reaction”. Processed locally.</div>
      </div>
    </div>
  );
}

function Title({ k, v }: { k: string; v: string }) {
  return (
    <div className="insp-title">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
    </div>
  );
}

/** Hide controls that do not apply to the current render mode (they stay in the document). */
function renderHidden(values: ParamValues): Set<string> {
  const mode = values.mode as string;
  const h = new Set<string>();
  if (mode !== 'ascii') ['charset', 'customChars', 'sortByDensity', 'font', 'glyphWeight', 'glyphInterp', 'edges', 'edgeThreshold', 'edgeDepth', 'edgeNormal', 'scramble', 'scrambleRate'].forEach((k) => h.add(k));
  if (mode === 'ascii' && values.charset !== 'custom') h.add('customChars');
  if (mode !== 'halftone') ['halftoneShape', 'halftoneAngle', 'halftoneScale'].forEach((k) => h.add(k));
  if (mode !== 'pixel') ['palette', 'levels'].forEach((k) => h.add(k));
  if (mode !== 'braille') h.add('dotSize');
  if (mode === 'pixel' || mode === 'halftone') h.add('cellAspect');
  return h;
}

export function Inspector() {
  const sel = useEditor((s) => s.selection);
  const doc = useEditor((s) => s.doc);
  const st = useEditor.getState();

  if (sel.kind === 'object') {
    const o = doc.objects.find((x) => x.id === sel.id);
    if (!o) return <div className="note">Object not found.</div>;
    const defs = objectSchema(o.type, o.params);
    const descendants = new Set<string>();
    const collect = (id: string) => doc.objects.filter((c) => c.parent === id).forEach((c) => (descendants.add(c.id), collect(c.id)));
    collect(o.id);
    const hidden = new Set<string>();
    const glyphKeys = ['minPx', 'glyphCharset', 'glyphValue', 'glyphRotate', 'blend'];
    if ((o.type === 'points' || o.type === 'flock' || o.type === 'particles' || o.type === 'automaton' || o.type === 'nbody') && o.params.render !== 'glyph') glyphKeys.forEach((k) => hidden.add(k));
    if (o.type === 'particles' && o.params.render !== 'streak') hidden.add('streak');
    if (o.type === 'creature') {
      if (o.params.render === 'solid') ['pointRender', 'pointCount', 'size', 'brightness', ...glyphKeys].forEach((k) => hidden.add(k));
      else if (o.params.pointRender !== 'glyph') glyphKeys.forEach((k) => hidden.add(k));
      if (o.params.render !== 'solid') ['bodyBlend', 'specular'].forEach((k) => hidden.add(k));
    }
    return (
      <>
        <Title k={TYPE_LABEL[o.type] ?? o.type} v={o.name} />
        <div className="group">
          <div className="gb" style={{ paddingTop: 8 }}>
            <div className="row">
              <label className="static">Name</label>
              <div className="ctl">
                <input type="text" value={o.name} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => st.setObjectField(o.id, 'name', e.target.value)} />
              </div>
            </div>
            <div className="row">
              <label className="static">Parent</label>
              <div className="ctl">
                <select value={o.parent ?? ''} onChange={(e) => st.setObjectField(o.id, 'parent', e.target.value || null)}>
                  <option value="">— root —</option>
                  {doc.objects
                    .filter((p) => p.id !== o.id && !descendants.has(p.id))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="row">
              <label className="static">Object</label>
              <div className="ctl">
                <button className={`toggle${o.visible ? ' on' : ''}`} onClick={() => st.setObjectField(o.id, 'visible', !o.visible)}>
                  {o.visible ? 'VISIBLE' : 'HIDDEN'}
                </button>
                <button className="btn" title="Move up (evaluation order)" onClick={() => st.moveObject(o.id, -1)}>↑</button>
                <button className="btn" title="Move down" onClick={() => st.moveObject(o.id, 1)}>↓</button>
                <button className="btn" onClick={() => st.duplicateObject(o.id)}>Dup</button>
                <button className="btn danger" onClick={() => st.removeObject(o.id)}>Del</button>
              </div>
            </div>
          </div>
        </div>
        {o.type === 'creature' && (
          <div className="note">
            Simulated in world space at a fixed 120 Hz step; the transform is its home. Changing species or anatomy counts restarts the simulation. The same simulation can be shown as an SDF solid, surface points or skeleton points.
          </div>
        )}
        {o.type === 'particles' && (
          <div className="note">
            GPU state (RGBA32F ping-pong), one update pass per 120 Hz step. Collisions use the same SDF scene as the renderer. Click the viewport to burst when <b>Click burst</b> &gt; 0.
          </div>
        )}
        {o.type === 'automaton' && (
          <div className="note">
            GPU ping-pong grid (toroidal). Life-like rules run at the chosen generation rate; reaction–diffusion and crystal growth run several iterations per 120 Hz step. Press in the viewport over the plane to paint.
          </div>
        )}
        {o.type === 'nbody' && (
          <div className="note">
            <b>Physically motivated</b>: Newtonian gravity by direct summation with Plummer softening, symplectic Euler at 60 Hz. Units are arbitrary (G, masses, lengths); results are qualitative at this body count.
          </div>
        )}
        {o.type === 'flock' && (
          <div className="note">
            Boids on the CPU with a uniform-grid spatial hash. The pointer acts as a threat; enable a predator to watch the school split.
          </div>
        )}
        {o.type === 'sdf' && (
          <div className="note">
            Operators apply in hierarchy order. <b>Add</b> unions, <b>Subtract</b> carves from everything above, <b>Intersect</b> keeps the overlap. Blend &gt; 0 makes them smooth.
          </div>
        )}
        <Groups defs={defs} values={o.params} hidden={hidden} sink={`obj:${o.id}`} onChange={(k, v) => st.setObjectParam(o.id, k, v)} />
      </>
    );
  }

  const section = sel.section;
  if (section === 'scene') {
    return (
      <>
        <Title k="Scene" v={doc.meta.name} />
        <div className="group">
          <div className="gb" style={{ paddingTop: 8 }}>
            <div className="row">
              <label className="static">Name</label>
              <div className="ctl">
                <input type="text" value={doc.meta.name} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => st.setMeta('name', e.target.value)} />
              </div>
            </div>
            <div className="row">
              <label className="static">Seed</label>
              <div className="ctl">
                <input type="number" value={doc.seed} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => st.setSeed(Number(e.target.value) || 0)} />
                <button className="btn" onClick={() => st.setSeed(Math.floor(Math.random() * 1e6))}>Reroll</button>
              </div>
            </div>
            <div className="row">
              <label className="static">Nature</label>
              <div className="ctl">
                <span className={`tag${doc.meta.nature === 'physical' ? ' accent' : ''}`}>{doc.meta.nature}</span>
              </div>
            </div>
            <textarea
              rows={5}
              style={{ width: '100%', marginTop: 6 }}
              value={doc.meta.description}
              placeholder="Description"
              onKeyDown={(e) => e.stopPropagation()}
              onChange={(e) => st.setMeta('description', e.target.value)}
            />
          </div>
        </div>
        <div className="note">
          <b>Nature</b> marks whether a scene is an artistic approximation or a physically motivated simulation. All Phase 1 presets are artistic: no physics is simulated yet.
        </div>
      </>
    );
  }
  if (section === 'effects') {
    return (
      <>
        <Title k="Post-processing stack" v={`${doc.effects.length} effect${doc.effects.length === 1 ? '' : 's'}`} />
        <div className="group">
          <div className="gb" style={{ paddingTop: 8, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {Object.entries(EFFECT_SCHEMAS).map(([type, s]) => (
              <button key={type} className="btn" onClick={() => st.addEffect(type)}>
                + {s.label}
              </button>
            ))}
          </div>
        </div>
        {doc.effects.length === 0 && <div className="note">No effects. The stack runs top to bottom on the composed image.</div>}
        {doc.effects.map((fx) => {
          const schema = EFFECT_SCHEMAS[fx.type];
          return (
            <div className={`fx-card${fx.enabled ? '' : ' off'}`} key={fx.id}>
              <div className="fx-h">
                <button className={`toggle${fx.enabled ? ' on' : ''}`} onClick={() => st.toggleEffect(fx.id)}>
                  {fx.enabled ? 'ON' : 'OFF'}
                </button>
                <span className="n">{schema.label}</span>
                <button className="btn ghost" onClick={() => st.moveEffect(fx.id, -1)}>↑</button>
                <button className="btn ghost" onClick={() => st.moveEffect(fx.id, 1)}>↓</button>
                <button className="btn ghost danger" onClick={() => st.removeEffect(fx.id)}>×</button>
              </div>
              {fx.enabled && (
                <div className="gb" style={{ padding: '0 10px 8px' }}>
                  {schema.params.map((d) => (
                    <AnimRow key={d.key} def={d} sink={`fx:${fx.id}`} value={fx.params[d.key]} onChange={(v) => st.setEffectParam(fx.id, d.key, v)} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </>
    );
  }
  const map = { camera: CAMERA_SCHEMA, lighting: LIGHTING_SCHEMA, render: RENDER_SCHEMA, dither: DITHER_SCHEMA, forces: FORCES_SCHEMA } as const;
  const titles = { camera: 'Camera', lighting: 'Lighting', render: 'Renderer', dither: 'Dithering', forces: 'Forces & audio' } as const;
  const values = doc[section];
  const algo = section === 'dither' ? DITHER_MAP[values.algorithm as string] : null;
  return (
    <>
      <Title k={titles[section]} v={section === 'render' ? String(values.mode).toUpperCase() : section === 'dither' ? algo?.label ?? '' : doc.meta.name} />
      {section === 'camera' && (
        <div className="group">
          <div className="gb" style={{ paddingTop: 8, display: 'flex', gap: 4 }}>
            <button
              className="btn"
              title="Write the live (orbited) view into the document"
              onClick={() => {
                const e = getEditorEngine();
                if (e) st.commit({ ...doc, camera: e.camera.toParams(doc.camera) });
              }}
            >
              Capture live view
            </button>
            <button className="btn" onClick={() => getEditorEngine()?.resetView()}>
              Reset live view
            </button>
          </div>
        </div>
      )}
      {section === 'forces' && <AudioPanel />}
      {algo && (
        <div className="note">
          <b>{algo.backend === 'cpu-diffusion' ? 'CPU' : algo.backend === 'none' ? '—' : 'GPU'}</b> · {algo.note}
          {algo.backend === 'cpu-diffusion' && doc.render.mode === 'halftone' && <div>Halftone is continuous-tone: error diffusion is not applied.</div>}
        </div>
      )}
      <Groups
        defs={map[section]}
        values={values}
        hidden={section === 'render' ? renderHidden(values) : undefined}
        sink={`sec:${section}`}
        onChange={(k, v) => st.setSectionParam(section, k, v)}
      />
    </>
  );
}
