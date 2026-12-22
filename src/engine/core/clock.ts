/**
 * Fixed-timestep simulation clock. Rendering can run at any frame rate; simulation time
 * always advances in `fixedDt` increments so results are independent of the display.
 */
export class SimulationClock {
  fixedDt = 1 / 120;
  maxSubSteps = 8;
  timeScale = 1;
  paused = false;
  simTime = 0;
  /** Number of fixed steps executed since creation/reset. */
  stepCount = 0;
  /** Rendered frames. */
  frame = 0;
  private acc = 0;
  private readonly stepHandlers = new Set<(dt: number, t: number) => void>();

  onStep(fn: (dt: number, t: number) => void): () => void {
    this.stepHandlers.add(fn);
    return () => this.stepHandlers.delete(fn);
  }

  /** Advance by real elapsed seconds. Returns the number of fixed steps performed. */
  advance(realDt: number): number {
    this.frame++;
    if (this.paused) return 0;
    this.acc += Math.min(Math.max(realDt, 0), 0.25) * this.timeScale;
    let steps = 0;
    // Epsilon guards against float accumulation (e.g. 144 × 1/144 ≠ 1 exactly).
    while (this.acc >= this.fixedDt - 1e-9 && steps < this.maxSubSteps) {
      this.tick();
      this.acc -= this.fixedDt;
      steps++;
    }
    if (steps === this.maxSubSteps) this.acc = 0; // spiral-of-death guard
    return steps;
  }

  /** Manual frame stepping (works while paused): advances exactly `seconds`. */
  step(seconds = 1 / 60): void {
    const n = Math.max(1, Math.round(seconds / this.fixedDt));
    for (let i = 0; i < n; i++) this.tick();
  }

  /** Deterministic seek. Stateless (analytic) animation only depends on simTime. */
  seek(t: number): void {
    this.stepCount = Math.round(Math.max(0, t) / this.fixedDt);
    this.simTime = this.stepCount * this.fixedDt;
    this.acc = 0;
  }

  get alpha(): number {
    return this.acc / this.fixedDt;
  }

  private tick(): void {
    // Time is derived from the integer step count: no drift, identical across frame rates.
    this.stepCount++;
    this.simTime = this.stepCount * this.fixedDt;
    for (const h of this.stepHandlers) h(this.fixedDt, this.simTime);
  }
}
