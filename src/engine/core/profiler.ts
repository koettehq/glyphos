/**
 * Frame profiler. CPU timings are measured with performance.now() around pass submission
 * (they measure submission cost, not GPU execution). GPU frame time is real only when
 * EXT_disjoint_timer_query_webgl2 is available; otherwise it is reported as null.
 */

export interface FrameStats {
  fps: number;
  frameMs: number; // EMA of real frame interval
  cpuMs: number; // EMA of CPU time spent in renderFrame
  gpuMs: number | null; // latest resolved GPU time
  passes: Record<string, number>; // EMA CPU ms per pass
  quality: number;
  grid: [number, number];
  field: [number, number];
  canvas: [number, number];
  points: number;
  sdfObjects: number;
  /** Simulated population (creatures, CPU agents, GPU particles). */
  sim: { creatures: number; agents: number; particles: number };
  drawCalls: number;
  simTime: number;
  frame: number;
}

interface TimerExt {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
}

export class Profiler {
  readonly history = new Float32Array(240);
  historyIndex = 0;
  frameMs = 16.7;
  cpuMs = 0;
  gpuMs: number | null = null;
  readonly passes: Record<string, number> = {};
  private frameStart = 0;
  private readonly timerExt: TimerExt | null;
  private readonly pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
  }

  get hasGpuTimer(): boolean {
    return this.timerExt !== null;
  }

  recordInterval(ms: number): void {
    this.frameMs += (Math.min(ms, 250) - this.frameMs) * 0.1;
    this.history[this.historyIndex] = ms;
    this.historyIndex = (this.historyIndex + 1) % this.history.length;
  }

  beginFrame(): void {
    this.frameStart = performance.now();
    this.pollGpu();
    if (this.timerExt && !this.active && this.pending.length < 4) {
      const q = this.gl.createQuery();
      if (q) {
        this.gl.beginQuery(this.timerExt.TIME_ELAPSED_EXT, q);
        this.active = q;
      }
    }
  }

  endFrame(): void {
    if (this.timerExt && this.active) {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      this.pending.push(this.active);
      this.active = null;
    }
    const cpu = performance.now() - this.frameStart;
    this.cpuMs += (cpu - this.cpuMs) * 0.1;
  }

  /** Time a CPU section; result is folded into an EMA per name. */
  time<T>(name: string, fn: () => T): T {
    const t0 = performance.now();
    const r = fn();
    const dt = performance.now() - t0;
    const prev = this.passes[name];
    this.passes[name] = prev === undefined ? dt : prev + (dt - prev) * 0.1;
    return r;
  }

  private pollGpu(): void {
    if (!this.timerExt) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.timerExt.GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) {
        const ms = ns / 1e6;
        this.gpuMs = this.gpuMs === null ? ms : this.gpuMs + (ms - this.gpuMs) * 0.2;
      }
      gl.deleteQuery(q);
      this.pending.shift();
    }
  }

  dispose(): void {
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending.length = 0;
    if (this.active && this.timerExt) {
      this.gl.endQuery(this.timerExt.TIME_ELAPSED_EXT);
      this.gl.deleteQuery(this.active);
      this.active = null;
    }
  }
}
