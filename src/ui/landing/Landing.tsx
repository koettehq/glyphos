import { useEffect, useRef, useState } from 'react';
import { Engine, PRESETS, type FrameStats, type SceneDocument } from '../../engine';
import { presetById } from '../../engine/presets';

interface Chapter {
  id: string;
  preset: string;
  index: string;
  kicker: string;
  title: string;
  body: string;
  specs: [string, string][];
}

const CHAPTERS: Chapter[] = [
  {
    id: 'projected',
    preset: 'ascii-planet',
    index: '01',
    kicker: 'Projected rendering',
    title: 'Implicit geometry, quantized into glyphs.',
    body: 'Signed distance fields are raymarched into a field buffer that stores light, depth, normals and motion per cell. Glyphs are chosen from ramps sorted by their measured ink density.',
    specs: [['geometry', 'SDF · compiled to GLSL'], ['field', 'MRT · RGBA16F × 3'], ['glyph atlas', 'signed distance · EDT'], ['hierarchy', 'moon orbits on a group']],
  },
  {
    id: 'creatures',
    preset: 'golden-jellyfish',
    index: '02',
    kicker: 'Simulated organisms',
    title: 'Creatures with bodies, not animations.',
    body: 'The bell is a spring-driven soft body that contracts and jets forward; tentacles are Verlet chains dragged by divergence-free currents shared with the plankton around it. Move the pointer close and it swims away.',
    specs: [['integration', 'Verlet · fixed 120 Hz'], ['body', 'round cones → SDF solid'], ['currents', 'curl noise, CPU = GPU'], ['plankton', 'GPU particles · RGBA32F']],
  },
  {
    id: 'locomotion',
    preset: 'mechanical-spider',
    index: '03',
    kicker: 'Procedural locomotion',
    title: 'Eight legs, inverse kinematics, real footholds.',
    body: 'Each leg is solved with analytic two-bone IK. Feet stay planted until they drift too far, then step in alternating tetrapods; the body follows the terrain under its feet and steers around rocks.',
    specs: [['legs', '8 × 3 bones'], ['gait', 'alternating tetrapod'], ['terrain', 'CPU twin of the SDF'], ['behaviour', 'wander · flees the pointer']],
  },
  {
    id: 'native',
    preset: 'organic-metamorphosis',
    index: '04',
    kicker: 'Native glyph rendering',
    title: 'Characters as physical elements of the scene.',
    body: 'Here glyphs are not a grid. Each one has a 3D position, depth, size and orientation, is generated on the GPU from gl_VertexID, and morphs between parametric surfaces.',
    specs: [['points', 'generated on GPU · 0 buffers'], ['morph', 'supershape → torus knot'], ['depth test', 'against the field buffer'], ['blend', 'order-independent MAX']],
  },
  {
    id: 'collective',
    preset: 'deep-sea-ecosystem',
    index: '05',
    kicker: 'Collective behaviour',
    title: 'Schools, predators and shared currents.',
    body: 'Seven hundred fish run separation, alignment and cohesion on a spatial hash, flee a predator and your pointer, and drift in the same current as three jellyfish — one of them drawn as glyph points from the very same simulation.',
    specs: [['agents', 'boids · uniform grid'], ['threats', 'predator + pointer'], ['ecosystem', '3 creatures · 700 fish · plankton'], ['representations', 'solid · points · glyphs']],
  },
  {
    id: 'timeline',
    preset: 'cyberpunk-city',
    index: '06',
    kicker: 'Timeline & node graph',
    title: 'Every parameter can move.',
    body: 'Keyframes with easing curves, blend modes and events on a timeline; a typed node graph (time, audio, pointer, LFO, math, delay feedback) wired into any parameter. This city flythrough is 4 camera tracks; the rain and drones are live simulations.',
    specs: [['tracks', 'replace · add · multiply · weight'], ['easing', '11 curves incl. cubic bézier'], ['graph', '29 typed nodes · cycles via Delay'], ['evaluation', 'deterministic, 120 Hz']],
  },
  {
    id: 'dither',
    preset: 'dithering-landscape',
    index: '07',
    kicker: 'Structural dithering',
    title: 'Dithering as a material, not a filter.',
    body: 'Ordered, blue-noise and procedural thresholds run per texel on the GPU. Error diffusion (Floyd–Steinberg, Atkinson, Stucki, JJN, Sierra…) is sequential, so it runs on the CPU over the cell buffer.',
    specs: [['algorithms', '16 · GPU + CPU'], ['blue noise', 'void-and-cluster 64²'], ['lighting', 'soft shadows · AO · fog'], ['palette', 'amber phosphor · 4 tones']],
  },
  {
    id: 'fractal',
    preset: 'fractal-dimension',
    index: '08',
    kicker: 'Mathematical geometry',
    title: 'Fractals at sub-character resolution.',
    body: 'Braille mode samples the field 2×4 times per character cell, eight dots per glyph. The Mandelbulb exponent is modulated over time; every parameter of the shape is live.',
    specs: [['mode', 'Braille · 2×4 dots'], ['shape', 'Mandelbulb · power 6.4–9.6'], ['dither', 'blue noise'], ['grid', 'live']],
  },
  {
    id: 'interaction',
    preset: 'quantum-field',
    index: '09',
    kicker: 'Interaction',
    title: 'Move the pointer through the field.',
    body: 'A 40 000-point lattice is displaced by travelling simplex waves; each glyph encodes the speed of its point. The pointer is cast as a 3D ray that pushes points away.',
    specs: [['lattice', '200 × 200 points'], ['glyph value', 'per-point speed'], ['input', 'pointer ray in world space'], ['charset', 'math symbols']],
  },
  {
    id: 'halftone',
    preset: 'alien-heart',
    index: '10',
    kicker: 'Halftone organisms',
    title: 'One scene, five ways of seeing it.',
    body: 'Smooth-union metaballs pulse out of phase. The same scene can be printed as ASCII, Braille, quadrant blocks, a rotated halftone screen or palette pixels without touching its geometry.',
    specs: [['operators', 'smooth add / subtract / intersect'], ['motion', 'pulse · spin · twist'], ['screen', '30° AM dots'], ['post', 'chromatic · bloom']],
  },
];

const LOW_POWER_KEY = 'glyphos.lowpower';

function landingDoc(id: string, lowPower: boolean, narrow: boolean): SceneDocument {
  const d = presetById(id)!.build();
  const cell = (d.render.cellSize as number) * (lowPower ? 1.4 : 1) * (narrow ? 0.85 : 1);
  return { ...d, render: { ...d.render, cellSize: Math.round(cell) } };
}

export function Landing() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [active, setActive] = useState(CHAPTERS[0].id);
  const [stats, setStats] = useState<FrameStats | null>(null);
  const [lowPower, setLowPower] = useState(() => {
    try {
      const v = localStorage.getItem(LOW_POWER_KEY);
      if (v !== null) return v === '1';
    } catch {
      /* ignore */
    }
    return (navigator.hardwareConcurrency ?? 8) <= 4 || matchMedia('(pointer: coarse)').matches;
  });
  const [failed, setFailed] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(active);
  const lowRef = useRef(lowPower);

  // Engine lifecycle
  useEffect(() => {
    if (!Engine.isSupported()) {
      setFailed('WebGL2 is not available: the live engine cannot run in this browser.');
      return;
    }
    let disposed = false;
    const narrow = window.innerWidth < 900;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    Engine.create(canvasRef.current!, landingDoc(activeRef.current === 'top' ? 'ascii-planet' : CHAPTERS[0].preset, lowRef.current, narrow), {
      maxDpr: lowRef.current ? 1 : 1.5,
      fpsCap: lowRef.current ? 30 : 0,
    })
      .then((e) => {
        if (disposed) return void e.dispose();
        engineRef.current = e;
        if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = e;
        e.camera.lensShift = narrow ? [0, 0.28] : [0.38, 0];
        if (reduced) e.pause();
        e.events.on('stats', setStats);
      })
      .catch((err: unknown) => setFailed(`Engine failed to start: ${err instanceof Error ? err.message : String(err)}`));
    const vis = () => {
      const e = engineRef.current;
      if (!e) return;
      if (document.hidden) e.stop();
      else e.start();
    };
    const move = (ev: PointerEvent) => {
      const e = engineRef.current;
      if (!e) return;
      const [x, y] = e.clientToNdc(ev.clientX, ev.clientY);
      e.setPointer(x, y, true);
    };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pointermove', move);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('pointermove', move);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  // Scene switching with a glyph-scramble transition
  useEffect(() => {
    activeRef.current = active;
    const e = engineRef.current;
    const ch = CHAPTERS.find((c) => c.id === active);
    if (!e || !ch) return;
    const doc = landingDoc(ch.preset, lowPower, window.innerWidth < 900);
    let raf = 0;
    const t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 650);
      e.setScene({ ...doc, render: { ...doc.render, scramble: (1 - k) * (1 - k) * 0.9, scrambleRate: 30 } });
      if (k < 1) raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [active, lowPower]);

  useEffect(() => {
    lowRef.current = lowPower;
    try {
      localStorage.setItem(LOW_POWER_KEY, lowPower ? '1' : '0');
    } catch {
      /* ignore */
    }
    const e = engineRef.current;
    if (e) {
      e.maxDpr = lowPower ? 1 : 1.5;
      e.fpsCap = lowPower ? 30 : 0;
      window.dispatchEvent(new Event('resize'));
    }
  }, [lowPower]);

  // Chapter tracking
  useEffect(() => {
    const root = scrollRef.current!;
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) if (en.isIntersecting) setActive((en.target as HTMLElement).dataset.chapter!);
      },
      { root, threshold: 0.55 },
    );
    root.querySelectorAll('[data-chapter]').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  const open = (preset: string) => (location.hash = `#/editor?preset=${preset}`);

  return (
    <div className="landing" ref={scrollRef}>
      <canvas className="landing-canvas" ref={canvasRef} aria-label="Live engine rendering" />
      <nav className="landing-nav">
        <span className="logo">
          GLYPH<b>/</b>OS
        </span>
        <span className="dim hide-sm">procedural glyph engine</span>
        <div className="links">
          <a className="hide-sm" href="#pipeline" onClick={(e) => (e.preventDefault(), document.getElementById('pipeline')?.scrollIntoView())}>Pipeline</a>
          <a className="hide-sm" href="#presets" onClick={(e) => (e.preventDefault(), document.getElementById('presets')?.scrollIntoView())}>Presets</a>
          <a href="#/bench">Benchmark</a>
          <a href="https://github.com/koettehq/glyphos">GitHub</a>
          <button className={`btn${lowPower ? ' on' : ''}`} onClick={() => setLowPower(!lowPower)} title="Lower resolution and 30 fps cap">
            LOW POWER {lowPower ? 'ON' : 'OFF'}
          </button>
          <a className="btn primary" href="#/editor" style={{ display: 'inline-flex', alignItems: 'center' }}>
            OPEN EDITOR →
          </a>
        </div>
      </nav>
      <div className="progress">
        {CHAPTERS.map((c) => (
          <a key={c.id} className={active === c.id ? 'on' : ''} href={`#${c.id}`} onClick={(e) => (e.preventDefault(), document.getElementById(c.id)?.scrollIntoView())}>
            {c.index}
          </a>
        ))}
      </div>
      <div className="landing-content">
        {CHAPTERS.map((c, i) => (
          <section className="lsec" id={c.id} key={c.id} data-chapter={c.id}>
            <div className="lcol panelish">
              {i === 0 ? (
                <>
                  <div className="kicker">Open source · v0.3</div>
                  <h1 className="lh1">Artificial worlds made of characters.</h1>
                  <p className="lp">
                    GLYPHOS is a programmable graphics engine. Distance fields, parametric point clouds and light are rendered into a field buffer on the GPU,
                    then written as glyphs, braille, halftone and dithered pixels — live, in this page.
                  </p>
                  <p className="lp strong">Not a filter. Not an image converter. Not a collection of animations.</p>
                  <div className="cta">
                    <a className="btn primary" href="#/editor">Open the editor →</a>
                    <button className="btn" onClick={() => open(c.preset)}>Edit this scene</button>
                  </div>
                  <div className="livestats">
                    {failed ? (
                      <span style={{ color: 'var(--danger)' }}>{failed}</span>
                    ) : stats ? (
                      <>
                        <span>FPS <b>{stats.fps.toFixed(0)}</b></span>
                        <span>GRID <b>{stats.grid[0]}×{stats.grid[1]}</b></span>
                        <span>FIELD <b>{stats.field[0]}×{stats.field[1]}</b></span>
                        <span>GPU <b>{stats.gpuMs === null ? 'n/a' : `${stats.gpuMs.toFixed(1)}ms`}</b></span>
                        {stats.points > 0 && <span>POINTS <b>{stats.points.toLocaleString('en-US')}</b></span>}
                      </>
                    ) : (
                      <span>starting engine…</span>
                    )}
                  </div>
                  <ul className="speclist">
                    {c.specs.map(([k, v]) => (
                      <li key={k}><span>{k}</span><span>{v}</span></li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <div className="kicker">{c.index} / {c.kicker}</div>
                  <h2 className="lh2">{c.title}</h2>
                  <p className="lp">{c.body}</p>
                  <ul className="speclist">
                    {c.specs.map(([k, v]) => (
                      <li key={k}><span>{k}</span><span>{v}</span></li>
                    ))}
                  </ul>
                  <div className="cta">
                    <button className="btn primary" onClick={() => open(c.preset)}>Open “{presetById(c.preset)?.name}” in the editor →</button>
                  </div>
                </>
              )}
            </div>
          </section>
        ))}
        <section className="lsec" id="pipeline" data-chapter="halftone">
          <div className="wide panelish">
            <div className="kicker">Pipeline</div>
            <h2 className="lh2">One engine. Every representation reads the same field.</h2>
            <pre className="pipeline">{`SceneDocument (versioned JSON, typed parameters)
   │  apply → hierarchy, motion, compiled SDF GLSL (cached by structure)
   ▼
SIMULATION (fixed 120 Hz, deterministic)
       ── creatures: Verlet / PBD, spring-mass, IK, FK  → capsule textures
       ── boids on a spatial hash                       → state textures
       ── GPU particles, SDF collisions                 → RGBA32F ping-pong
   ▼
FIELD  ── SDF raymarch ───────┐   MRT @ cell resolution
       ── point clouds (field)├─▶ [ light·lum | normal·depth | velocity·AO·id ]
       ── point clouds (density, additive)
   ▼
VALUE  ── luminance | depth | facing | AO | velocity  + tone + Sobel edges
   ▼
QUANTIZE ─ GPU: Bayer · blue noise · IGN · white · clustered · lines (temporal, adaptive)
         ─ CPU: Floyd–Steinberg · Atkinson · Burkes · Stucki · Sierra · JJN
   ▼
COMPOSE ── ASCII (SDF glyph atlas) | Braille 2×4 | Blocks 2×2 | Halftone | Pixel palette
   ▼
NATIVE GLYPHS ── per-point glyph sprites, depth-tested against the field
   ▼
POST ── feedback · bloom · chromatic aberration · CRT · glitch  ──▶ canvas`}</pre>
          </div>
        </section>
        <section className="lsec" id="presets" data-chapter="projected">
          <div className="wide panelish">
            <div className="kicker">Scene library</div>
            <h2 className="lh2">{PRESETS.length} scenes, one shared engine.</h2>
            <p className="lp">Every preset is a plain scene document: open it, and every value is editable. <span className="tag">artistic</span> presets are visual approximations; <span className="tag">mixed</span> presets contain simulation (Verlet, IK, boids, particle dynamics) inside artistic scenes — none of them claims scientific accuracy.</p>
            <div className="preset-grid">
              {PRESETS.map((p) => (
                <button key={p.id} className="preset-card" onClick={() => open(p.id)}>
                  <div className="n">{p.name}</div>
                  <div className="s">{p.summary}</div>
                  <div className="f">
                    <span className="tag">{p.nature}</span>
                    {p.features.slice(0, 3).map((f) => (
                      <span key={f} className="tag">{f}</span>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
      <footer className="lfoot">
        GLYPHOS is open source under the MIT licence. <a href="https://github.com/koettehq/glyphos">Get the code</a> · Made by <a href="https://koette.com">Koette</a>
      </footer>
    </div>
  );
}
