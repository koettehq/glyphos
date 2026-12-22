/**
 * Audio input → frequency bands. Microphone access goes through the browser permission prompt
 * (getUserMedia); files are decoded and played locally. Nothing leaves the machine.
 */
import type { AudioLevels } from '../sim/types';

export class AudioInput {
  readonly levels: AudioLevels = { active: false, level: 0, bass: 0, mid: 0, treble: 0, beat: 0 };
  source: 'none' | 'mic' | 'file' = 'none';
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private bins: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  private stream: MediaStream | null = null;
  private element: HTMLAudioElement | null = null;
  private node: AudioNode | null = null;
  private bassAvg = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext();
    if (!this.analyser) {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.6;
      this.bins = new Uint8Array(this.analyser.frequencyBinCount);
    }
    return this.ctx;
  }

  async enableMic(): Promise<void> {
    this.stop();
    const ctx = this.ensureContext();
    await ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false } });
    const src = ctx.createMediaStreamSource(this.stream);
    src.connect(this.analyser!);
    this.node = src;
    this.source = 'mic';
    this.levels.active = true;
  }

  async playFile(file: File): Promise<void> {
    this.stop();
    const ctx = this.ensureContext();
    await ctx.resume();
    const el = new Audio(URL.createObjectURL(file));
    el.loop = true;
    const src = ctx.createMediaElementSource(el);
    src.connect(this.analyser!);
    this.analyser!.connect(ctx.destination);
    await el.play();
    this.element = el;
    this.node = src;
    this.source = 'file';
    this.levels.active = true;
  }

  stop(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.element) {
      this.element.pause();
      URL.revokeObjectURL(this.element.src);
      this.element = null;
    }
    this.node?.disconnect();
    this.node = null;
    try {
      this.analyser?.disconnect();
    } catch {
      /* not connected */
    }
    this.source = 'none';
    Object.assign(this.levels, { active: false, level: 0, bass: 0, mid: 0, treble: 0, beat: 0 });
  }

  /** Call once per frame. gain scales all bands; smoothing ∈ [0, 0.99]. */
  update(dt: number, gain: number, smoothing: number): void {
    const L = this.levels;
    if (!this.analyser || this.source === 'none') {
      L.beat = Math.max(0, L.beat - dt * 4);
      return;
    }
    this.analyser.getByteFrequencyData(this.bins);
    const sr = this.ctx!.sampleRate;
    const hz = sr / this.analyser.fftSize;
    const band = (lo: number, hi: number) => {
      const a = Math.max(1, Math.floor(lo / hz)), b = Math.min(this.bins.length - 1, Math.ceil(hi / hz));
      let s = 0;
      for (let i = a; i <= b; i++) s += this.bins[i];
      return s / Math.max(1, b - a + 1) / 255;
    };
    const k = Math.min(0.99, Math.max(0, smoothing));
    const mix = (prev: number, v: number) => prev * k + v * gain * (1 - k);
    const bass = band(20, 160), mid = band(160, 2000), treble = band(2000, 10000);
    L.bass = mix(L.bass, bass);
    L.mid = mix(L.mid, mid);
    L.treble = mix(L.treble, treble);
    L.level = mix(L.level, (bass + mid + treble) / 3);
    this.bassAvg = this.bassAvg * 0.95 + bass * 0.05;
    if (bass > this.bassAvg * 1.35 && bass > 0.25 && L.beat < 0.3) L.beat = 1;
    else L.beat = Math.max(0, L.beat - dt * 4);
  }

  dispose(): void {
    this.stop();
    void this.ctx?.close();
    this.ctx = null;
    this.analyser = null;
  }
}
