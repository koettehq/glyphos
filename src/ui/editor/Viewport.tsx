import { useEffect, useRef, useState } from 'react';
import { Engine, GpuUnavailableError } from '../../engine';
import { useEditor } from '../store';
import { setEditorEngine } from '../engine-host';

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const stats = useEditor((s) => s.stats);
  const present = useEditor((s) => s.present);
  const mode = useEditor((s) => s.doc.render.mode as string);
  const algo = useEditor((s) => s.doc.dither.algorithm as string);

  useEffect(() => {
    const canvas = canvasRef.current!;
    let disposed = false;
    let unsub: (() => void) | null = null;
    const st = useEditor.getState();
    if (!Engine.isSupported()) {
      setError('WebGL2 is required. Your browser or GPU does not expose it.');
      return;
    }
    Engine.create(canvas, st.doc)
      .then((engine) => {
        if (disposed) {
          engine.dispose();
          return;
        }
        engineRef.current = engine;
        setEditorEngine(engine);
        if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = engine;
        for (const l of engine.logHistory) useEditor.getState().pushLog(l);
        engine.events.on('log', (e) => useEditor.getState().pushLog(e));
        engine.events.on('stats', (s) => useEditor.getState().setStats(s));
        if (!useEditor.getState().playing) engine.pause();
        unsub = useEditor.subscribe((s, prev) => {
          if (s.doc !== prev.doc) engine.setScene(s.doc);
          if (s.playing !== prev.playing) (s.playing ? engine.play() : engine.pause());
        });
      })
      .catch((e: unknown) => {
        setError(e instanceof GpuUnavailableError ? e.message : `Engine failed to start: ${e instanceof Error ? e.message : String(e)}`);
        console.error(e);
      });
    return () => {
      disposed = true;
      unsub?.();
      const e = engineRef.current;
      engineRef.current = null;
      setEditorEngine(null);
      if (e) {
        const { remaining } = e.dispose();
        console.info('[glyphos] engine disposed, remaining GPU resources:', remaining);
      }
    };
  }, []);

  // Camera + pointer interaction
  useEffect(() => {
    const canvas = canvasRef.current!;
    let mode: 'orbit' | 'pan' | null = null;
    let lx = 0, ly = 0, downX = 0, downY = 0;
    const pointers = new Map<number, [number, number]>();
    let pinch = 0;
    const down = (e: PointerEvent) => {
      const eng = engineRef.current;
      if (!eng) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = Math.hypot(a[0] - b[0], a[1] - b[1]);
      }
      mode = e.button === 2 || e.shiftKey || e.button === 1 ? 'pan' : 'orbit';
      lx = e.clientX;
      ly = e.clientY;
      downX = e.clientX;
      downY = e.clientY;
      eng.setPointerDown(true);
      setDragging(true);
    };
    const move = (e: PointerEvent) => {
      const eng = engineRef.current;
      if (!eng) return;
      const [nx, ny] = eng.clientToNdc(e.clientX, e.clientY);
      eng.setPointer(nx, ny, Math.abs(nx) <= 1 && Math.abs(ny) <= 1);
      if (!mode) return;
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, [e.clientX, e.clientY]);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch > 0) eng.camera.zoom(pinch / d);
        pinch = d;
        return;
      }
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX;
      ly = e.clientY;
      if (mode === 'orbit') eng.camera.orbit(dx * 0.35, dy * 0.35);
      else {
        const r = canvas.getBoundingClientRect();
        eng.camera.pan((dx / r.width) * 2, (-dy / r.height) * 2);
      }
      if (!eng.isRunning) eng.renderOnce();
    };
    const up = (e: PointerEvent) => {
      const eng = engineRef.current;
      if (eng && pointers.size === 1) {
        eng.setPointerDown(false);
        if (Math.hypot(e.clientX - downX, e.clientY - downY) < 5) eng.click();
      }
      pointers.delete(e.pointerId);
      if (pointers.size === 0) {
        mode = null;
        pinch = 0;
        setDragging(false);
      }
    };
    const leave = () => engineRef.current?.setPointer(0, 0, false);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      engineRef.current?.camera.zoom(Math.exp(e.deltaY * 0.0012));
    };
    const dbl = () => engineRef.current?.resetView();
    const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    const keyCodes = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
    const kd = (e: KeyboardEvent) => {
      if (!keyCodes.has(e.code) || isTyping(e.target)) return;
      engineRef.current?.setKey(e.code, true);
      if (e.code.startsWith('Arrow')) e.preventDefault();
    };
    const ku = (e: KeyboardEvent) => keyCodes.has(e.code) && engineRef.current?.setKey(e.code, false);
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    const ctx = (e: Event) => e.preventDefault();
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('dblclick', dbl);
    canvas.addEventListener('contextmenu', ctx);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('dblclick', dbl);
      canvas.removeEventListener('contextmenu', ctx);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
    };
  }, []);

  return (
    <div className="viewport">
      <canvas ref={canvasRef} className={dragging ? 'drag' : ''} />
      {error && <div className="overlay-msg">{error}</div>}
      {stats && !present && (
        <div className="hud">
          <span>
            FPS <b>{stats.fps.toFixed(0)}</b>
          </span>
          <span>
            CPU <b>{stats.cpuMs.toFixed(1)}</b>ms
          </span>
          <span>
            GPU <b>{stats.gpuMs === null ? 'n/a' : stats.gpuMs.toFixed(1)}</b>
            {stats.gpuMs === null ? '' : 'ms'}
          </span>
          <span>
            GRID <b>{stats.grid[0]}×{stats.grid[1]}</b>
          </span>
          <span>
            FIELD <b>{stats.field[0]}×{stats.field[1]}</b>
          </span>
          {stats.points > 0 && (
            <span>
              PTS <b>{stats.points.toLocaleString('en-US')}</b>
            </span>
          )}
          {stats.sim.creatures + stats.sim.agents + stats.sim.particles > 0 && (
            <span>
              SIM <b>{stats.sim.creatures ? `${stats.sim.creatures}§ ` : ''}{stats.sim.agents ? `${stats.sim.agents}» ` : ''}{stats.sim.particles ? `${(stats.sim.particles / 1000).toFixed(0)}k⁂` : ''}</b>
            </span>
          )}
          <span className={stats.quality < 0.99 ? 'warn' : ''}>
            Q <b>{stats.quality.toFixed(2)}</b>
          </span>
        </div>
      )}
      {!present && (
        <div className="hud-b">
          {mode.toUpperCase()} · {algo.toUpperCase()} · DRAG orbit · SHIFT/RMB pan · WHEEL zoom · DBL-CLICK reset
        </div>
      )}
      {present && (
        <button className="btn present-exit" onClick={() => useEditor.getState().setPresent(false)}>
          EXIT ⎋
        </button>
      )}
    </div>
  );
}
