/**
 * Engine: the public entry point. Owns the GPU context, renderer, clock, camera and loop.
 * UI-agnostic: give it a canvas and SceneDocuments.
 */
import { Gpu, GpuUnavailableError } from './gpu/context';
import { Renderer, type FrameContext, type LogFn } from './render/renderer';
import { computeLayout, type GridLayout } from './render/layout';
import { SimulationClock } from './core/clock';
import { Profiler, type FrameStats } from './core/profiler';
import { QualityController } from './core/quality';
import { Emitter } from './core/events';
import { DEG, clamp, mat4Identity, type Mat4, type Vec3 } from './core/math';
import { seedOffset } from './core/rng';
import { OrbitCamera } from './scene/camera';
import { P } from './scene/params';
import { evaluateScene } from './scene/runtime';
import type { SceneDocument } from './scene/document';
import { buildAtlas, ensureFont, type AtlasData } from './glyph/atlas';
import { CHARSETS, EDGE_CHARS, resolveCharset, sortByCoverage, uniqueChars } from './glyph/charsets';
import { DITHER_MAP } from './dither/algorithms';
import { KERNELS, diffuse, orderedQuantize } from './dither/error-diffusion';
import { ShaderError } from './gpu/program';
import { validateAllShaders } from './render/validate';
import { SimulationSystem } from './sim/system';
import { SceneAnimator } from './anim/animator';
import { AudioInput } from './input/audio';
import type { PointerInfo } from './sim/types';
import { v3 } from './core/math';

export interface LogEntry {
  level: 'info' | 'warn' | 'error';
  msg: string;
  time: number;
}

export interface EngineEvents {
  log: LogEntry;
  stats: FrameStats;
  contextlost: void;
  contextrestored: void;
}

export interface EngineOptions {
  /** Upper bound for devicePixelRatio (performance). Default 2. */
  maxDpr?: number;
  /** Start the rAF loop immediately. Default true. */
  autoStart?: boolean;
  /** Frame-rate cap (e.g. 30 for low-power mode). 0 = display rate. */
  fpsCap?: number;
  /** Render at a fixed drawing-buffer size, ignoring the canvas layout (benchmarks, offline export). */
  fixedSize?: [number, number];
}

const BLOCK_CHARS = ' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█';

export class Engine {
  readonly events = new Emitter<EngineEvents>();
  readonly clock = new SimulationClock();
  readonly camera = new OrbitCamera();
  readonly quality = new QualityController();
  gpu!: Gpu;
  renderer!: Renderer;
  profiler!: Profiler;
  sims!: SimulationSystem;
  readonly audio = new AudioInput();
  /** Timeline + node graph evaluation. */
  readonly animator = new SceneAnimator();
  /** The document as evaluated at the current time (animation and graph applied). */
  frameDoc: SceneDocument | null = null;
  private readonly keys = new Set<string>();
  private pointerDown = false;
  private clickPending = false;
  private pointerInfo: PointerInfo = { active: false, origin: [0, 0, 0], dir: [0, 0, -1], focus: [0, 0, 0], ground: null, down: false, clicked: false };
  doc: SceneDocument | null = null;
  layout: GridLayout | null = null;
  maxDpr: number;
  fpsCap: number;
  fixedSize: [number, number] | null;

  private raf = 0;
  private running = false;
  private lastNow = 0;
  private lastStatsEmit = 0;
  private lastSimTime = 0;
  private prevViewProj: Mat4 = mat4Identity();
  private appliedCamera = '';
  private atlasKey = '';
  private charsetKey = '';
  private atlasTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerNdc: [number, number] = [0, 0];
  private pointerActive = false;
  private lost = false;
  private disposed = false;
  private readonly resizeObs: ResizeObserver | null = null;
  private seedV: Vec3 = [0, 0, 0];
  private lastResult = { drawCalls: 0, points: 0, sdfObjects: 0 };
  private recorder: MediaRecorder | null = null;
  private recordChunks: Blob[] = [];

  private constructor(
    readonly canvas: HTMLCanvasElement,
    opts: EngineOptions,
  ) {
    this.maxDpr = opts.maxDpr ?? 2;
    this.fpsCap = opts.fpsCap ?? 0;
    this.fixedSize = opts.fixedSize ?? null;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.syncCanvasSize());
      this.resizeObs.observe(canvas);
    }
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.clock.onStep((dt, t) => {
      if (this.doc) {
        const pi = this.pointerInfo;
        const res = this.animator.step(this.doc, t, dt, this.clock.stepCount, {
          pointer: { x: this.pointerNdc[0], y: this.pointerNdc[1], active: this.pointerActive, down: this.pointerDown, focus: pi.focus },
          audio: this.audio.levels,
          keys: this.keys,
        });
        if (res.burst) pi.clicked = true;
        for (const m of res.logs) this.log('info', m);
      }
      this.sims?.step(dt, t, this.clock.stepCount);
    });
  }

  static async create(canvas: HTMLCanvasElement, doc: SceneDocument, opts: EngineOptions = {}): Promise<Engine> {
    const e = new Engine(canvas, opts);
    e.initGpu();
    await e.applyAtlas(doc, true);
    e.setScene(doc);
    if (opts.autoStart !== false) e.start();
    return e;
  }

  static isSupported(): boolean {
    try {
      const c = document.createElement('canvas');
      return !!c.getContext('webgl2');
    } catch {
      return false;
    }
  }

  private initGpu(): void {
    this.gpu = new Gpu(this.canvas);
    this.renderer = new Renderer(this.gpu, this.log);
    this.profiler = new Profiler(this.gpu.gl);
    this.sims = new SimulationSystem(this.gpu, this.log);
    const c = this.gpu.caps;
    this.log(
      'info',
      `GPU: ${c.renderer} · WebGL2 · field ${c.floatRenderTarget ? 'RGBA16F' : 'RGBA8 (fallback)'} · GPU timer ${c.timerQuery ? 'yes' : 'n/a'} · WebGPU ${c.webgpuAvailable ? 'present (backend: roadmap)' : 'absent'}`,
    );
    this.layout = null;
    this.syncCanvasSize();
  }

  /** Recent log entries (also those emitted before any listener was attached). */
  readonly logHistory: LogEntry[] = [];

  readonly log: LogFn = (level, msg) => {
    const entry = { level, msg, time: performance.now() };
    this.logHistory.push(entry);
    if (this.logHistory.length > 200) this.logHistory.shift();
    this.events.emit('log', entry);
    if (level === 'error') console.error(msg);
  };

  // ------------------------------------------------------------------ scene

  setScene(doc: SceneDocument): void {
    const prev = this.doc;
    this.doc = doc;
    const camKey = JSON.stringify(doc.camera);
    if (!prev || prev.meta.name !== doc.meta.name || this.appliedCamera === '') {
      this.camera.fromParams(doc.camera);
    } else if (camKey !== this.appliedCamera) {
      // Only the edited fields override the live view: orbit fields reset it, lens fields don't.
      const a = JSON.parse(this.appliedCamera) as Record<string, unknown>;
      const orbitChanged = ['target', 'distance', 'yaw', 'pitch'].some((k) => JSON.stringify(a[k]) !== JSON.stringify(doc.camera[k]));
      if (orbitChanged) this.camera.fromParams(doc.camera);
      else this.camera.lensFromParams(doc.camera);
    }
    this.appliedCamera = camKey;
    if (!prev || prev.seed !== doc.seed) this.seedV = seedOffset(doc.seed);
    this.frameDoc = this.animator.evaluate(doc, this.clock.simTime);
    void this.applyAtlas(doc, false);
    if (!this.running) this.renderOnce();
  }

  /** Reset the live camera to the document's authored view. */
  resetView(): void {
    if (this.doc) this.camera.fromParams(this.doc.camera);
  }

  private atlasChars(doc: SceneDocument): { chars: string[]; font: string } {
    const font = P.str(doc.render, 'font', 'JetBrains Mono');
    const all: string[] = [];
    for (const [id, cs] of Object.entries(CHARSETS)) if (id !== 'custom') all.push(...uniqueChars(cs.chars));
    all.push(...EDGE_CHARS);
    if (P.str(doc.render, 'charset') === 'custom') all.push(...uniqueChars(P.str(doc.render, 'customChars')));
    return { chars: uniqueChars(all.join('')).slice(0, 255), font };
  }

  private async applyAtlas(doc: SceneDocument, immediate: boolean): Promise<void> {
    const { chars, font } = this.atlasChars(doc);
    const key = `${font}\u0000${chars.join('')}`;
    if (key !== this.atlasKey) {
      const build = async () => {
        if (this.disposed) return;
        const t0 = performance.now();
        const ok = await ensureFont(font, chars.join(''));
        if (!ok) this.log('warn', `Font "${font}" not available: using system monospace fallback.`);
        const atlas = buildAtlas(chars, font);
        this.atlasKey = key;
        this.charsetKey = '';
        this.renderer.setAtlas(atlas, this.sceneGlyphs(this.doc ?? doc, atlas), this.builtinRows(atlas));
        this.log('info', `Glyph atlas: ${chars.length} glyphs, ${atlas.width}×${atlas.height} SDF, ${(performance.now() - t0).toFixed(0)} ms`);
      };
      if (this.atlasTimer) clearTimeout(this.atlasTimer);
      if (immediate) await build();
      else this.atlasTimer = setTimeout(() => void build(), 120);
      if (!immediate) return;
    }
    const atlas = this.renderer.atlas;
    if (!atlas) return;
    const ck = `${P.str(doc.render, 'charset')}|${P.str(doc.render, 'customChars')}|${P.bool(doc.render, 'sortByDensity')}`;
    if (ck !== this.charsetKey) {
      this.charsetKey = ck;
      this.renderer.setCharsets(this.sceneGlyphs(doc, atlas), this.builtinRows(atlas));
    }
  }

  private sceneGlyphs(doc: SceneDocument, atlas: AtlasData): string[] {
    const chars = resolveCharset(P.str(doc.render, 'charset', 'classic'), P.str(doc.render, 'customChars')).filter((c) => atlas.index.has(c));
    const list = chars.length >= 2 ? chars : resolveCharset('classic', '');
    return P.bool(doc.render, 'sortByDensity') ? sortByCoverage(list, (c) => atlas.coverage[atlas.index.get(c) ?? 0]) : list;
  }

  private builtinRows(atlas: AtlasData): [string, string[]][] {
    return Object.keys(CHARSETS)
      .filter((k) => k !== 'custom')
      .map((k) => [k, sortByCoverage(resolveCharset(k, ''), (c) => atlas.coverage[atlas.index.get(c) ?? 0])]);
  }

  // ------------------------------------------------------------------ loop

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.lastNow = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      const interval = now - this.lastNow;
      if (this.fpsCap > 0 && interval < 1000 / this.fpsCap - 2) return;
      this.lastNow = now;
      this.profiler.recordInterval(interval);
      // Adapt on measured frame *cost* when the GPU timer exists (the rAF interval can be capped
      // by vsync or background throttling); otherwise fall back to the interval.
      const g = this.profiler.gpuMs;
      this.quality.update(g !== null ? Math.max(g, this.profiler.cpuMs) : interval, now);
      this.audio.update(interval / 1000, P.num(this.doc?.forces ?? {}, 'audioGain', 1.5), P.num(this.doc?.forces ?? {}, 'audioSmoothing', 0.7));
      this.prepareSims();
      this.clock.advance(interval / 1000);
      this.evaluateDoc();
      this.sims.upload();
      this.frame();
      if (now - this.lastStatsEmit > 250) {
        this.lastStatsEmit = now;
        this.events.emit('stats', this.stats());
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  get isRunning(): boolean {
    return this.running;
  }

  play(): void {
    this.clock.paused = false;
  }
  pause(): void {
    this.clock.paused = true;
  }
  stepFrame(): void {
    this.prepareSims();
    this.clock.step(1 / 60);
    this.evaluateDoc();
    this.sims.upload();
    if (!this.running) this.renderOnce();
  }

  /** Maximum simulated time replayed by seek (stateful simulations are re-run from t = 0). */
  static readonly MAX_REPLAY = 30;

  /**
   * Deterministic seek. Stateless animation jumps directly; stateful simulations are reset and
   * replayed from t = 0 with the fixed step (up to MAX_REPLAY seconds).
   */
  seek(t: number): void {
    this.sims.reset();
    this.animator.reset();
    this.clock.seek(0);
    this.prepareSims();
    const target = Math.max(0, t);
    if (this.sims.population.creatures + this.sims.population.agents + this.sims.population.particles > 0) {
      if (target > Engine.MAX_REPLAY) this.log('warn', `Seek replays at most ${Engine.MAX_REPLAY}s of simulation; jumping to ${target.toFixed(2)}s without full history.`);
      const replay = Math.min(target, Engine.MAX_REPLAY);
      this.clock.step(replay);
      this.clock.seek(target);
    } else if (this.doc && (this.doc.graph.nodes.length || this.doc.animation.events.length)) {
      // Stateful graph nodes / events: replay too (cheap: no simulations).
      this.clock.step(Math.min(target, Engine.MAX_REPLAY));
      this.clock.seek(target);
    } else {
      this.clock.seek(target);
    }
    this.evaluateDoc();
    this.sims.upload();
    this.lastSimTime = this.clock.simTime;
    if (!this.running) this.renderOnce();
  }

  /** Render one frame synchronously with the current state (also used for export). */
  renderOnce(): void {
    if (this.lost || this.disposed || !this.doc) return;
    this.evaluateDoc();
    this.prepareSims();
    this.sims.upload();
    this.frame();
  }

  /** Apply timeline + graph to the base document for the current time. */
  private evaluateDoc(): void {
    if (!this.doc) return;
    this.frameDoc = this.animator.evaluate(this.doc, this.clock.simTime);
    if (this.animator.cameraAnimated) this.camera.fromParams(this.frameDoc.camera);
  }

  /** Current animation (timeline) time. */
  get animationTime(): number {
    if (!this.doc) return 0;
    const a = this.doc.animation;
    const d = Math.max(1e-3, a.duration);
    const t = this.clock.simTime;
    if (a.loop === 'once') return Math.min(t, d);
    if (a.loop === 'pingpong') {
      const p = t % (2 * d);
      return p <= d ? p : 2 * d - p;
    }
    return t % d;
  }

  /** Build the simulation context for this frame: runtime, CPU world, forces, pointer, input. */
  private prepareSims(): void {
    if (this.lost || this.disposed || !this.doc || !this.sims) return;
    const doc = this.frameDoc ?? this.doc;
    this.clock.timeScale = P.num(doc.forces, 'timeScale', 1);
    const runtime = evaluateScene(doc, this.clock.simTime, this.audio.levels.bass);
    this.sims.world.rebuild(runtime);
    const L = this.layout;
    const aspect = L ? L.gridW / L.gridH : this.canvas.width / Math.max(1, this.canvas.height);
    const ray = this.camera.ray(this.pointerNdc[0], this.pointerNdc[1], aspect);
    const f = this.camera.frame(aspect);
    const denom = v3.dot(ray.dir, f.forward);
    const tFocus = Math.abs(denom) > 1e-6 ? v3.dot(v3.sub(this.camera.target, ray.origin), f.forward) / denom : this.camera.distance;
    const focus = v3.add(ray.origin, v3.scale(ray.dir, Math.max(0, tFocus)));
    let ground = this.sims.world.raycast(ray.origin, ray.dir);
    if (!ground && ray.dir[1] < -1e-4) {
      const tg = (this.sims.world.floor - ray.origin[1]) / ray.dir[1];
      ground = v3.add(ray.origin, v3.scale(ray.dir, tg));
    }
    const pi = this.pointerInfo;
    pi.active = this.pointerActive;
    pi.origin = ray.origin;
    pi.dir = ray.dir;
    pi.focus = focus;
    pi.ground = ground;
    pi.down = this.pointerDown;
    pi.clicked = this.clickPending;
    this.clickPending = false;
    this.sims.prepare(doc, runtime, pi, this.keys, this.audio.levels, this.seedV);
  }

  private syncCanvasSize(): void {
    if (this.disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const w = this.fixedSize ? this.fixedSize[0] : Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = this.fixedSize ? this.fixedSize[1] : Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      if (!this.running && this.doc && this.renderer?.atlas) this.renderOnce();
    }
  }

  private ensureLayout(doc: SceneDocument): GridLayout {
    const dpr = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const l = computeLayout(this.canvas.width, this.canvas.height, dpr, doc.render);
    const p = this.layout;
    if (!p || p.canvasW !== l.canvasW || p.canvasH !== l.canvasH || p.fieldW !== l.fieldW || p.fieldH !== l.fieldH || p.cellW !== l.cellW || p.cellH !== l.cellH || p.mode !== l.mode) {
      this.renderer.resize(l);
      this.layout = l;
    }
    this.renderer.dprHint = dpr;
    return this.layout!;
  }

  private frame(): void {
    if (this.lost || !this.doc || !this.renderer.atlas) return;
    const doc = this.frameDoc ?? this.doc;
    const t = this.clock.simTime;
    const dt = Math.max(0, t - this.lastSimTime);
    this.camera.update(dt);
    this.lastSimTime = t;
    const L = this.ensureLayout(doc);
    const aspect = L.gridW / L.gridH;
    const cam = this.camera.frame(aspect);
    const bass = this.audio.levels.bass;
    const runtime = evaluateScene(doc, t, bass);
    const prev = new Map<string, Mat4>();
    if (dt > 0) for (const o of evaluateScene(doc, t - dt, bass)) prev.set(o.obj.id, o.world);
    const lt = doc.lighting;
    const pl = P.num(lt, 'pointerLight');
    const az = (P.num(lt, 'azimuth', 40) + (this.pointerActive ? this.pointerNdc[0] * 100 * pl : 0)) * DEG;
    const el = clamp(P.num(lt, 'elevation', 35) + (this.pointerActive ? this.pointerNdc[1] * 70 * pl : 0), -60, 89) * DEG;
    const lightDir: Vec3 = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
    const ray = this.camera.ray(this.pointerNdc[0], this.pointerNdc[1], aspect);
    const ctx: FrameContext = {
      doc,
      runtime,
      runtimePrev: prev,
      camera: cam,
      prevViewProj: dt > 0 ? this.prevViewProj : cam.viewProj,
      time: t,
      dt,
      quality: this.quality.level,
      lightDir,
      seedV: this.seedV,
      pointer: { origin: ray.origin, dir: ray.dir, active: this.pointerActive },
      cameraDistance: this.camera.distance,
      sims: this.sims,
    };
    this.profiler.beginFrame();
    try {
      this.lastResult = this.profiler.time('render', () => this.renderer.render(ctx));
    } catch (e) {
      if (e instanceof ShaderError) this.log('error', e.message);
      else throw e;
    }
    this.profiler.endFrame();
    if (this.renderer.edMs) this.profiler.passes['errorDiffusion'] = this.renderer.edMs;
    const sp = this.profiler.passes['simulation'];
    this.profiler.passes['simulation'] = sp === undefined ? this.sims.cpuMs : sp + (this.sims.cpuMs - sp) * 0.1;
    this.prevViewProj = cam.viewProj;
  }

  stats(): FrameStats {
    const L = this.layout;
    return {
      fps: 1000 / Math.max(1e-3, this.profiler.frameMs),
      frameMs: this.profiler.frameMs,
      cpuMs: this.profiler.cpuMs,
      gpuMs: this.profiler.gpuMs,
      passes: { ...this.profiler.passes },
      quality: this.quality.level,
      grid: L ? [L.cols, L.rows] : [0, 0],
      field: L ? [L.fieldW, L.fieldH] : [0, 0],
      canvas: [this.canvas.width, this.canvas.height],
      points: this.lastResult.points,
      sdfObjects: this.lastResult.sdfObjects,
      sim: this.sims ? this.sims.population : { creatures: 0, agents: 0, particles: 0 },
      drawCalls: this.lastResult.drawCalls,
      simTime: this.clock.simTime,
      frame: this.clock.frame,
    };
  }

  // ------------------------------------------------------------------ input

  /** Pointer in NDC of the grid area ([-1,1], y up). */
  setPointer(ndcX: number, ndcY: number, active: boolean): void {
    this.pointerNdc = [ndcX, ndcY];
    this.pointerActive = active;
  }

  /** Pointer button state; a press is delivered to simulations as a one-step click. */
  setPointerDown(down: boolean): void {
    if (down && !this.pointerDown) this.clickPending = true;
    this.pointerDown = down;
  }

  /** A click (press + release without dragging) delivered to simulations for one step. */
  click(): void {
    this.clickPending = true;
  }

  /** Keyboard state for creatures with keyboard control (KeyboardEvent.code values). */
  setKey(code: string, down: boolean): void {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  /** Convert client coordinates to grid NDC. */
  clientToNdc(clientX: number, clientY: number): [number, number] {
    const rect = this.canvas.getBoundingClientRect();
    const L = this.layout;
    const dpr = this.canvas.width / Math.max(1, rect.width);
    const x = (clientX - rect.left) * dpr;
    const y = this.canvas.height - (clientY - rect.top) * dpr;
    if (!L) return [(x / this.canvas.width) * 2 - 1, (y / this.canvas.height) * 2 - 1];
    return [((x - L.originX) / L.gridW) * 2 - 1, ((y - L.originY) / L.gridH) * 2 - 1];
  }

  // ------------------------------------------------------------------ export

  exportPNG(): string {
    this.renderOnce();
    return this.canvas.toDataURL('image/png');
  }

  /** Text export of the current frame (ASCII, Braille, Blocks). Null for other modes. */
  exportText(): string | null {
    if (!this.doc) return null;
    this.renderOnce();
    const fdoc = this.frameDoc ?? this.doc;
    const L = this.layout;
    const v = this.renderer.readValue();
    if (!L || !v || !['ascii', 'braille', 'blocks'].includes(L.mode)) return null;
    const { data, w, h } = v;
    const d = fdoc.dither;
    const algoId = P.str(d, 'algorithm', 'none');
    const algo = DITHER_MAP[algoId] ?? DITHER_MAP.none;
    const glyphs = this.renderer.sceneGlyphs;
    const levels = L.mode === 'ascii' ? glyphs.length : 2;
    const strength = P.num(d, 'strength', 1);
    const scale = P.num(d, 'scale', 1);
    const lv = new Uint8Array(w * h);
    if (algo.backend === 'cpu-diffusion') {
      const vals = Float32Array.from({ length: w * h }, (_, i) => data[i * 4] / 255);
      const mask = Uint8Array.from({ length: w * h }, (_, i) => (data[i * 4 + 3] > 127 ? 1 : 0));
      diffuse(vals, w, h, KERNELS[algoId] ?? KERNELS.fs, { levels, serpentine: P.bool(d, 'serpentine'), strength, mask: P.bool(d, 'maskBackground') ? mask : null }, lv);
    } else {
      const tm = algo.backend === 'gpu-texture' ? this.renderer.thresholdMap(algoId)?.map : null;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const px = Math.floor(x / scale), py = Math.floor(y / scale);
          let t = 0.5;
          if (tm) t = tm.data[(py % tm.size) * tm.size + (px % tm.size)];
          else if (algoId === 'ign') t = (52.9829189 * ((0.06711056 * px + 0.00583715 * py) % 1)) % 1;
          else if (algoId === 'white') t = ((Math.sin(px * 12.9898 + py * 78.233) * 43758.5453) % 1 + 1) % 1;
          const s = algo.backend === 'none' ? 0 : strength;
          lv[y * w + x] = orderedQuantize(data[(y * w + x) * 4] / 255, t, levels, s);
        }
      }
    }
    const lines: string[] = [];
    const edges = P.bool(fdoc.render, 'edges');
    const edgeT = P.num(fdoc.render, 'edgeThreshold', 0.3);
    if (L.mode === 'ascii') {
      for (let y = h - 1; y >= 0; y--) {
        let line = '';
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (edges && data[i * 4 + 1] / 255 > edgeT) line += EDGE_CHARS[Math.round((data[i * 4 + 2] / 255) * 3)];
          else line += glyphs[lv[i]] ?? ' ';
        }
        lines.push(line.replace(/\s+$/, ''));
      }
    } else if (L.mode === 'braille') {
      const bits = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
      for (let cy = L.rows - 1; cy >= 0; cy--) {
        let line = '';
        for (let cx = 0; cx < L.cols; cx++) {
          let m = 0;
          for (let r = 0; r < 4; r++) for (let sx = 0; sx < 2; sx++) if (lv[(cy * 4 + (3 - r)) * w + cx * 2 + sx]) m |= bits[r][sx];
          line += String.fromCharCode(0x2800 + m);
        }
        lines.push(line);
      }
    } else {
      for (let cy = L.rows - 1; cy >= 0; cy--) {
        let line = '';
        for (let cx = 0; cx < L.cols; cx++) {
          const at = (sx: number, sy: number) => lv[(cy * 2 + sy) * w + cx * 2 + sx];
          const m = (at(0, 1) ? 1 : 0) | (at(1, 1) ? 2 : 0) | (at(0, 0) ? 4 : 0) | (at(1, 0) ? 8 : 0);
          line += BLOCK_CHARS[m];
        }
        lines.push(line);
      }
    }
    return lines.join('\n');
  }

  get isRecording(): boolean {
    return this.recorder !== null;
  }

  startRecording(fps = 60): boolean {
    if (this.recorder || typeof MediaRecorder === 'undefined') return false;
    const stream = this.canvas.captureStream(fps);
    const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t));
    if (!mimeType) {
      this.log('warn', 'MediaRecorder: no WebM encoder available in this browser.');
      return false;
    }
    this.recordChunks = [];
    this.recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
    this.recorder.ondataavailable = (e) => e.data.size && this.recordChunks.push(e.data);
    this.recorder.start(250);
    this.log('info', `Recording WebM (${mimeType})`);
    return true;
  }

  stopRecording(): Promise<Blob | null> {
    const rec = this.recorder;
    if (!rec) return Promise.resolve(null);
    return new Promise((resolve) => {
      rec.onstop = () => {
        const blob = new Blob(this.recordChunks, { type: rec.mimeType });
        this.recorder = null;
        this.recordChunks = [];
        resolve(blob);
      };
      rec.stop();
    });
  }

  // ------------------------------------------------------------------ benchmark

  /**
   * Render one frame with a fixed simulation step and wait for the GPU (1-px readback),
   * returning the synchronous frame cost in ms. Independent of display refresh rate.
   */
  benchFrame(stepSeconds = 1 / 60): number {
    const gl = this.gpu.gl;
    const px = new Uint8Array(4);
    const t0 = performance.now();
    this.prepareSims();
    this.clock.step(stepSeconds);
    this.sims.upload();
    this.frame();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return performance.now() - t0;
  }

  /** Compile every shader permutation the engine can generate; reports failures. */
  validateShaders(): { name: string; ok: boolean; ms: number; error?: string }[] {
    return validateAllShaders(this.gpu);
  }

  // ------------------------------------------------------------------ lifecycle

  private onLost = (e: Event) => {
    e.preventDefault();
    this.lost = true;
    this.log('error', 'WebGL context lost — waiting for restore.');
    this.events.emit('contextlost', undefined);
  };

  private onRestored = () => {
    this.log('info', 'WebGL context restored — rebuilding GPU resources.');
    this.lost = false;
    this.initGpu();
    this.atlasKey = '';
    if (this.doc) void this.applyAtlas(this.doc, true).then(() => this.events.emit('contextrestored', undefined));
  };

  dispose(): { remaining: { textures: number; targets: number; programs: number } } {
    this.stop();
    this.disposed = true;
    if (this.atlasTimer) clearTimeout(this.atlasTimer);
    if (this.recorder) this.recorder.stop();
    this.resizeObs?.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.profiler?.dispose();
    this.sims?.dispose();
    this.audio.dispose();
    this.renderer?.dispose();
    this.gpu?.dispose();
    const s = this.gpu ? this.gpu.stats : { textures: 0, targets: 0, programs: 0 };
    this.events.clear();
    return { remaining: { textures: s.textures, targets: s.targets, programs: s.programs } };
  }
}

export { GpuUnavailableError };
