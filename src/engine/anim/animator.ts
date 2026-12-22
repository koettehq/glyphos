/**
 * SceneAnimator: turns the base document into the evaluated document for the current time.
 *
 *   evaluated = base → timeline tracks (replace/add/multiply × weight, in track order)
 *                    → event state (setParam, toggleVisible)
 *                    → node graph sinks (final say)
 *
 * The graph and timeline events advance once per fixed simulation step (deterministic);
 * tracks are pure functions of time and are evaluated per frame.
 */
import type { ParamValue, ParamValues } from '../scene/params';
import type { SceneDocument, SceneObject } from '../scene/document';
import { GraphRuntime, clampToParam, type GraphCtx } from './graph';
import { animationTime, blendTrack, evaluateTrack } from './timeline';
import { sinkBaseValue, sinkParamDef, type TimelineEvent } from './types';

export interface AnimatorInputs {
  pointer: GraphCtx['pointer'];
  audio: GraphCtx['audio'];
  keys: ReadonlySet<string>;
}

export interface StepResult {
  burst: boolean;
  logs: string[];
}

export class SceneAnimator {
  readonly graph = new GraphRuntime();
  private sinkValues = new Map<string, ParamValue>();
  private eventParams = new Map<string, ParamValue>();
  private eventVisible = new Map<string, boolean>();
  private lastAt: number | null = null;
  /** True when the last evaluation changed camera parameters (live orbit is overridden). */
  cameraAnimated = false;

  reset(): void {
    this.graph.reset();
    this.sinkValues.clear();
    this.eventParams.clear();
    this.eventVisible.clear();
    this.lastAt = null;
  }

  /** One fixed step: fire crossed timeline events and evaluate the graph. */
  step(doc: SceneDocument, t: number, dt: number, stepIndex: number, inputs: AnimatorInputs): StepResult {
    const res: StepResult = { burst: false, logs: [] };
    const anim = doc.animation;
    if (anim.enabled && anim.events.length) {
      const at = animationTime(anim, t);
      const prev = this.lastAt;
      if (prev !== null) {
        const wrapped = at < prev;
        const once = anim.loop === 'once' && prev >= anim.duration;
        for (const ev of anim.events) {
          const crossed = once ? false : wrapped ? ev.t > prev || ev.t <= at : ev.t > prev && ev.t <= at;
          if (crossed) this.fire(doc, ev, res);
        }
      } else {
        for (const ev of anim.events) if (Math.abs(ev.t - at) < 1e-9) this.fire(doc, ev, res);
      }
      this.lastAt = at;
    }
    if (doc.graph.nodes.length) {
      const at = animationTime(anim, t);
      const ctx: GraphCtx = {
        t,
        dt,
        step: stepIndex,
        seed: doc.seed,
        pointer: inputs.pointer,
        audio: inputs.audio,
        keys: inputs.keys,
        track: (id) => {
          const tr = anim.tracks.find((x) => x.id === id);
          const v = tr ? evaluateTrack(tr, at) : undefined;
          return typeof v === 'number' ? v : Array.isArray(v) ? v[0] ?? 0 : v ? 1 : 0;
        },
      };
      const raw = this.graph.step(doc, ctx);
      this.sinkValues.clear();
      for (const [k, v] of raw) {
        const [sink, param] = k.split('|');
        const def = sinkParamDef(doc, sink, param);
        if (def) this.sinkValues.set(k, clampToParam(def, v));
      }
    } else if (this.sinkValues.size) this.sinkValues.clear();
    return res;
  }

  private fire(doc: SceneDocument, ev: TimelineEvent, res: StepResult): void {
    if (ev.action === 'burst') res.burst = true;
    else if (ev.action === 'log') res.logs.push(`⏱ ${ev.label || 'event'} @ ${ev.t.toFixed(2)}s`);
    else if (ev.action === 'toggleVisible' && ev.target.startsWith('obj:')) {
      const id = ev.target.slice(4);
      const base = doc.objects.find((o) => o.id === id)?.visible ?? true;
      this.eventVisible.set(id, !(this.eventVisible.get(id) ?? base));
    } else if (ev.action === 'setParam' && ev.value !== null && sinkParamDef(doc, ev.target, ev.param)) {
      this.eventParams.set(`${ev.target}|${ev.param}`, ev.value);
    }
  }

  /** Values currently overridden (sink|param → value), for the inspector. */
  overrides(doc: SceneDocument, t: number): Map<string, ParamValue> {
    const out = new Map<string, ParamValue>();
    const anim = doc.animation;
    if (anim.enabled) {
      const at = animationTime(anim, t);
      for (const tr of anim.tracks) {
        if (!tr.enabled || tr.target === 'none') continue;
        const def = sinkParamDef(doc, tr.target, tr.param);
        const v = evaluateTrack(tr, at);
        if (!def || v === undefined) continue;
        const k = `${tr.target}|${tr.param}`;
        const base = out.get(k) ?? sinkBaseValue(doc, tr.target, tr.param);
        out.set(k, clampToParam(def, blendTrack(tr, base, v) as never));
      }
    }
    for (const [k, v] of this.eventParams) out.set(k, v);
    for (const [k, v] of this.sinkValues) out.set(k, v);
    return out;
  }

  /** Build the evaluated document for time t (returns the base doc when nothing is animated). */
  evaluate(doc: SceneDocument, t: number): SceneDocument {
    const ov = this.overrides(doc, t);
    this.cameraAnimated = false;
    if (!ov.size && !this.eventVisible.size) return doc;
    const sections: Record<string, ParamValues> = {};
    const objects = new Map<string, ParamValues>();
    const effects = new Map<string, ParamValues>();
    for (const [k, v] of ov) {
      const [sink, param] = k.split('|');
      if (sink.startsWith('sec:')) {
        const s = sink.slice(4);
        sections[s] = sections[s] ?? { ...(doc as unknown as Record<string, ParamValues>)[s] };
        sections[s][param] = v;
        if (s === 'camera') this.cameraAnimated = true;
      } else if (sink.startsWith('obj:')) {
        const id = sink.slice(4);
        const o = doc.objects.find((x) => x.id === id);
        if (!o) continue;
        objects.set(id, { ...(objects.get(id) ?? o.params), [param]: v });
      } else if (sink.startsWith('fx:')) {
        const id = sink.slice(3);
        const e = doc.effects.find((x) => x.id === id);
        if (!e) continue;
        effects.set(id, { ...(effects.get(id) ?? e.params), [param]: v });
      }
    }
    const objList: SceneObject[] = doc.objects.map((o) => {
      const p = objects.get(o.id);
      const vis = this.eventVisible.get(o.id);
      if (!p && vis === undefined) return o;
      return { ...o, params: p ?? o.params, visible: vis ?? o.visible };
    });
    return {
      ...doc,
      ...sections,
      objects: objList,
      effects: effects.size ? doc.effects.map((e) => (effects.has(e.id) ? { ...e, params: effects.get(e.id)! } : e)) : doc.effects,
    } as SceneDocument;
  }
}
