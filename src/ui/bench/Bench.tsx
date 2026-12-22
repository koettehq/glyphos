import { useRef, useState } from 'react';
import { Engine, PRESETS } from '../../engine';
import { download } from '../engine-host';

interface Row {
  id: string;
  name: string;
  frames: number;
  median: number;
  p95: number;
  mean: number;
  grid: string;
  field: string;
  points: number;
  gpu: number | null;
}

const pct = (a: number[], p: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
};
/** Yield to the event loop without depending on rAF (which can be paused for hidden or
 * occluded views). Presentation is not needed: each frame is measured with a sync readback. */
const nextFrame = () =>
  new Promise<void>((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(0);
  });

export function Bench() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState('idle');
  const [env, setEnv] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<string>('');
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    setRows([]);
    const canvas = canvasRef.current!;
    const engine = await Engine.create(canvas, PRESETS[0].build(), { maxDpr: 1, autoStart: false, fixedSize: [1280, 720] });
    engine.quality.mode = 'fixed';
    engine.quality.level = 1;
    const caps = engine.gpu.caps;
    setEnv({
      renderer: caps.renderer,
      canvas: `${canvas.width}×${canvas.height} (fixed drawing buffer, DPR 1)`,
      field: caps.floatRenderTarget ? 'RGBA16F' : 'RGBA8',
      gpuTimer: caps.timerQuery ? 'available' : 'n/a',
      userAgent: navigator.userAgent,
      date: new Date().toISOString(),
    });
    const checkRes = engine.validateShaders();
    const failed = checkRes.filter((c) => !c.ok);
    setChecks(`${checkRes.length - failed.length}/${checkRes.length} shader permutations compiled${failed.length ? ` — FAILED: ${failed.map((f) => f.name).join(', ')}` : ''}`);
    for (const f of failed) console.error(f.error);
    const out: Row[] = [];
    for (const p of PRESETS) {
      setStatus(`running ${p.name}…`);
      engine.setScene(p.build());
      // Replay 2 s of simulation first: warms the JIT and puts simulations in a steady state.
      engine.seek(2);
      for (let i = 0; i < 20; i++) {
        engine.benchFrame();
        await nextFrame();
      }
      const ms: number[] = [];
      for (let i = 0; i < 150; i++) {
        ms.push(engine.benchFrame());
        await nextFrame();
      }
      const s = engine.stats();
      const row: Row = {
        id: p.id,
        name: p.name,
        frames: ms.length,
        median: pct(ms, 0.5),
        p95: pct(ms, 0.95),
        mean: ms.reduce((a, b) => a + b, 0) / ms.length,
        grid: `${s.grid[0]}×${s.grid[1]}`,
        field: `${s.field[0]}×${s.field[1]}`,
        points: s.points,
        gpu: s.gpuMs,
      };
      out.push(row);
      setRows([...out]);
    }
    // GPU particle scaling: the tornado preset at increasing particle counts.
    const tornado = PRESETS.find((p) => p.id === 'digital-tornado');
    if (tornado) {
      for (const count of [65536, 262144, 1048576]) {
        setStatus(`particles ${count.toLocaleString('en-US')}…`);
        const d = tornado.build();
        engine.setScene({ ...d, objects: d.objects.map((o) => (o.type === 'particles' ? { ...o, params: { ...o.params, count } } : o)) });
        engine.seek(2);
        for (let i = 0; i < 20; i++) {
          engine.benchFrame();
          await nextFrame();
        }
        const ms: number[] = [];
        for (let i = 0; i < 120; i++) {
          ms.push(engine.benchFrame());
          await nextFrame();
        }
        const s = engine.stats();
        out.push({ id: `particles-${count}`, name: `GPU particles ×${count.toLocaleString('en-US')} (tornado)`, frames: ms.length, median: pct(ms, 0.5), p95: pct(ms, 0.95), mean: ms.reduce((a, b) => a + b, 0) / ms.length, grid: `${s.grid[0]}×${s.grid[1]}`, field: `${s.field[0]}×${s.field[1]}`, points: s.points, gpu: s.gpuMs });
        setRows([...out]);
      }
    }
    engine.dispose();
    setStatus('done');
    setRunning(false);
  };

  return (
    <div className="bench">
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <a className="logo" href="#/">GLYPH<b>/</b>OS</a>
        <span className="hi">Benchmark</span>
        <span className="sep" />
        <button className="btn primary" disabled={running} onClick={() => void run()}>Run</button>
        <button className="btn" disabled={!rows.length || running} onClick={() => download('glyphos-bench.json', JSON.stringify({ env, checks, rows }, null, 2), 'application/json')}>
          Download JSON
        </button>
        <span className="dim">{status}</span>
      </div>
      <p className="dim" style={{ maxWidth: 900 }}>
        Method: fixed 1280×720 drawing buffer (independent of the window), DPR 1, quality fixed at 1.0, fixed simulation step (1/60 s, deterministic). Each frame is rendered and then
        synchronised with a 1-pixel readback, so the measured time is the full CPU+GPU cost of the frame, independent of display refresh rate.
        Each preset first replays 2 s of simulation (JIT warm-up, steady state), then 20 warm-up and 150 measured frames. Each measured frame includes the simulation steps of 1/60 s (two fixed
        120 Hz steps). Implied FPS = 1000 / median. The last rows scale the GPU particle count of the tornado preset.
      </p>
      {checks && <div className="accent">{checks}</div>}
      <div className="kv" style={{ marginTop: 8 }}>
        {Object.entries(env).map(([k, v]) => (
          <span key={k} style={{ display: 'contents' }}>
            <span className="k">{k}</span>
            <span>{v}</span>
          </span>
        ))}
      </div>
      <table>
        <thead>
          <tr>
            <th>Preset</th><th>Median ms</th><th>p95 ms</th><th>Mean ms</th><th>Implied FPS</th><th>GPU ms (timer)</th><th>Grid</th><th>Field</th><th>Points</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td>{r.name}</td>
              <td className="hi">{r.median.toFixed(2)}</td>
              <td>{r.p95.toFixed(2)}</td>
              <td>{r.mean.toFixed(2)}</td>
              <td className={1000 / r.median >= 60 ? 'accent' : ''}>{(1000 / r.median).toFixed(0)}</td>
              <td>{r.gpu === null ? 'n/a' : r.gpu.toFixed(2)}</td>
              <td>{r.grid}</td>
              <td>{r.field}</td>
              <td>{r.points.toLocaleString('en-US')}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="stage">
        <canvas ref={canvasRef} />
      </div>
    </div>
  );
}
