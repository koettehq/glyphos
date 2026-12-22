/**
 * Adaptive quality: watches the frame cost (GPU/CPU time, or the frame interval when no GPU
 * timer exists) and scales the expensive knobs
 * (raymarch steps, shadow/AO samples) with hysteresis. `level` is in [min, 1].
 */
export class QualityController {
  mode: 'auto' | 'fixed' = 'auto';
  level = 1;
  min = 0.3;
  targetMs = 1000 / 60;
  private ema = 16.7;
  private lastChange = 0;
  private goodSince = 0;

  reset(level = 1): void {
    this.level = level;
    this.ema = this.targetMs;
    this.lastChange = 0;
    this.goodSince = 0;
  }

  update(frameCostMs: number, nowMs: number): void {
    if (this.mode === 'fixed' || !Number.isFinite(frameCostMs)) return;
    const dt = Math.min(frameCostMs, 100);
    this.ema += (dt - this.ema) * 0.08;
    if (nowMs - this.lastChange < 400) return;
    const over = this.ema > this.targetMs * 1.22; // below ~49 fps on 60 Hz
    const under = this.ema < this.targetMs * 1.08;
    if (over && this.level > this.min) {
      this.level = Math.max(this.min, this.level - 0.1);
      this.lastChange = nowMs;
      this.goodSince = 0;
    } else if (under && this.level < 1) {
      if (!this.goodSince) this.goodSince = nowMs;
      if (nowMs - this.goodSince > 2500) {
        this.level = Math.min(1, this.level + 0.05);
        this.lastChange = nowMs;
        this.goodSince = nowMs;
      }
    } else {
      this.goodSince = 0;
    }
  }

  get emaMs(): number {
    return this.ema;
  }
}
