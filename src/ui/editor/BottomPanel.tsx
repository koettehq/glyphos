import { useEffect, useRef, useState } from 'react';
import { serializeDocument, validateDocument } from '../../engine';
import { useEditor } from '../store';
import { getEditorEngine } from '../engine-host';
import { Timeline } from './Timeline';
import { NodeEditor } from './NodeEditor';

function ConsoleTab() {
  const logs = useEditor((s) => s.logs);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollTo(0, ref.current.scrollHeight);
  }, [logs.length]);
  return (
    <div className="pscroll" ref={ref} style={{ paddingTop: 4 }}>
      {logs.length === 0 && <div className="console-line info"><span /><span /><span className="m dim">No messages.</span></div>}
      {logs.map((l, i) => (
        <div key={i} className={`console-line ${l.level}`}>
          <span className="dim">{(l.time / 1000).toFixed(2)}s</span>
          <span className="lv">{l.level}</span>
          <span className="m">{l.msg}</span>
        </div>
      ))}
    </div>
  );
}

function ProfilerTab() {
  const stats = useEditor((s) => s.stats);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [checks, setChecks] = useState<{ name: string; ok: boolean; ms: number; error?: string }[] | null>(null);
  useEffect(() => {
    const c = canvasRef.current;
    const e = getEditorEngine();
    if (!c || !e) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    const g = c.getContext('2d')!;
    const h = e.profiler.history;
    const n = h.length;
    const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);
    const maxMs = 50;
    g.strokeStyle = '#2a2a2e';
    g.fillStyle = '#4a4946';
    g.font = `${10 * dpr}px JetBrains Mono, monospace`;
    for (const ms of [16.7, 33.3]) {
      const y = H - (ms / maxMs) * H;
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(W, y);
      g.stroke();
      g.fillText(`${ms.toFixed(1)}ms`, 4 * dpr, y - 3 * dpr);
    }
    g.strokeStyle = '#e9b52f';
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const v = h[(e.profiler.historyIndex + i) % n];
      const x = (i / (n - 1)) * W;
      const y = H - (Math.min(v, maxMs) / maxMs) * H;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }, [stats]);
  const e = getEditorEngine();
  const caps = e?.gpu.caps;
  const res = e?.gpu.stats;
  return (
    <div className="prof">
      <canvas ref={canvasRef} />
      <div className="pscroll">
        <div className="kv">
          <span className="k">frame interval</span><span>{stats ? `${stats.frameMs.toFixed(2)} ms (${stats.fps.toFixed(1)} fps)` : '—'}</span>
          <span className="k">cpu submit</span><span>{stats ? `${stats.cpuMs.toFixed(2)} ms` : '—'}</span>
          <span className="k">gpu frame</span><span>{stats?.gpuMs != null ? `${stats.gpuMs.toFixed(2)} ms` : 'n/a (no timer query)'}</span>
          {stats && Object.entries(stats.passes).map(([k, v]) => (
            <span key={k} style={{ display: 'contents' }}>
              <span className="k">· {k}</span><span>{v.toFixed(2)} ms</span>
            </span>
          ))}
          <span className="k">quality</span><span>{stats ? stats.quality.toFixed(2) : '—'} (auto)</span>
          <span className="k">draw calls</span><span>{stats?.drawCalls ?? '—'}</span>
          <span className="k">canvas</span><span>{stats ? `${stats.canvas[0]}×${stats.canvas[1]}` : '—'}</span>
          <span className="k">gpu resources</span><span>{res ? `${res.textures} tex · ${res.targets} rt · ${res.programs} prog · ${res.textureMB.toFixed(1)} MB` : '—'}</span>
          <span className="k">renderer</span><span title={caps?.renderer}>{caps?.renderer.slice(0, 38) ?? '—'}</span>
          <span className="k">field format</span><span>{caps ? (caps.floatRenderTarget ? 'RGBA16F' : 'RGBA8') : '—'}</span>
          <span className="k">webgpu</span><span>{caps ? (caps.webgpuAvailable ? 'available · backend in roadmap' : 'not available') : '—'}</span>
        </div>
        <div style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}>
          <button className="btn" onClick={() => setChecks(getEditorEngine()?.validateShaders() ?? null)}>Validate all shaders</button>
          {checks && (
            <span className={checks.every((c) => c.ok) ? 'accent' : 'dim'}>
              {checks.filter((c) => c.ok).length}/{checks.length} OK
            </span>
          )}
        </div>
        {checks?.filter((c) => !c.ok).map((c) => (
          <pre key={c.name} style={{ color: 'var(--danger)', whiteSpace: 'pre-wrap', fontSize: 10 }}>{c.name}: {c.error}</pre>
        ))}
      </div>
    </div>
  );
}

function JsonTab() {
  const doc = useEditor((s) => s.doc);
  const [text, setText] = useState(() => serializeDocument(doc));
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setText(serializeDocument(doc));
  }, [doc, dirty]);
  const apply = () => {
    const st = useEditor.getState();
    try {
      const { doc: d, issues } = validateDocument(JSON.parse(text));
      st.commit(d);
      setDirty(false);
      st.pushLog({ level: issues.length ? 'warn' : 'info', msg: `JSON applied${issues.length ? ` — ${issues.length} issue(s) repaired: ${issues.slice(0, 8).map((i) => `${i.path}: ${i.message}`).join('; ')}` : ''}`, time: performance.now() });
    } catch (e) {
      st.pushLog({ level: 'error', msg: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`, time: performance.now() });
    }
  };
  return (
    <div className="json-wrap">
      <textarea spellCheck={false} value={text} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => (setText(e.target.value), setDirty(true))} />
      <div className="json-bar">
        <button className="btn primary" disabled={!dirty} onClick={apply}>Validate & apply</button>
        <button className="btn" disabled={!dirty} onClick={() => setDirty(false)}>Revert</button>
        <button className="btn" onClick={() => void navigator.clipboard?.writeText(text)}>Copy</button>
        <span className="dim">{dirty ? 'edited — not applied' : 'live document (format glyphos.scene v1)'}</span>
      </div>
    </div>
  );
}

export function BottomPanel() {
  const tab = useEditor((s) => s.bottomTab);
  const max = useEditor((s) => s.bottomMax);
  const setBottom = useEditor((s) => s.setBottom);
  const errors = useEditor((s) => s.logs.filter((l) => l.level === 'error').length);
  const tracks = useEditor((s) => s.doc.animation.tracks.length);
  const nodes = useEditor((s) => s.doc.graph.nodes.length);
  const setTab = (t: typeof tab) => setBottom(t);
  return (
    <>
      <div className="tabs">
        <button className={tab === 'timeline' ? 'on' : ''} onClick={() => setTab('timeline')}>Timeline{tracks ? ` · ${tracks}` : ''}</button>
        <button className={tab === 'nodes' ? 'on' : ''} onClick={() => setTab('nodes')}>Nodes{nodes ? ` · ${nodes}` : ''}</button>
        <button className={tab === 'console' ? 'on' : ''} onClick={() => setTab('console')}>
          Console{errors ? <span style={{ color: 'var(--danger)' }}> · {errors}</span> : null}
        </button>
        <button className={tab === 'profiler' ? 'on' : ''} onClick={() => setTab('profiler')}>Profiler</button>
        <button className={tab === 'json' ? 'on' : ''} onClick={() => setTab('json')}>Scene JSON</button>
        <span className="spacer" />
        {tab === 'console' && <button onClick={() => useEditor.getState().clearLogs()}>Clear</button>}
        <button onClick={() => setBottom(tab, !max)} title="Maximize panel">{max ? '▾ Restore' : '▴ Maximize'}</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {tab === 'console' && <ConsoleTab />}
        {tab === 'profiler' && <ProfilerTab />}
        {tab === 'json' && <JsonTab />}
        {tab === 'timeline' && <Timeline />}
        {tab === 'nodes' && <NodeEditor />}
      </div>
    </>
  );
}
