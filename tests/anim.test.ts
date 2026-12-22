import { describe, expect, it } from 'vitest';
import { ease, cubicBezier } from '../src/engine/anim/easing';
import { animationTime, blendTrack, evaluateTrack } from '../src/engine/anim/timeline';
import { GraphRuntime, signalOrder, validateConnection, type GraphCtx } from '../src/engine/anim/graph';
import { SceneAnimator } from '../src/engine/anim/animator';
import * as ops from '../src/engine/anim/ops';
import { createEffect, createObject, emptyDocument, validateDocument, type SceneDocument } from '../src/engine/scene/document';
import type { Track } from '../src/engine/anim/types';

const ctx = (t: number, dt = 1 / 120, step = 0): GraphCtx => ({
  t, dt, step, seed: 1,
  pointer: { x: 0, y: 0, active: false, down: false, focus: [0, 0, 0] },
  audio: { level: 0, bass: 0, mid: 0, treble: 0, beat: 0 },
  keys: new Set(),
  track: () => 0,
});
const inputs = { pointer: ctx(0).pointer, audio: ctx(0).audio, keys: new Set<string>() };

function sceneWithSphere(): { doc: SceneDocument; id: string } {
  const o = createObject('sdf', 'Ball', { shape: 'sphere' });
  return { doc: { ...emptyDocument(), objects: [o] }, id: o.id };
}

describe('easing', () => {
  it('maps endpoints to 0 and 1', () => {
    for (const e of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'expoIn', 'expoOut', 'backOut', 'elasticOut', 'bounceOut', 'bezier']) {
      expect(ease(e, 0)).toBeCloseTo(0, 6);
      expect(ease(e, 1)).toBeCloseTo(1, 6);
    }
  });
  it('linear cubic bézier is the identity', () => {
    for (const u of [0.1, 0.33, 0.5, 0.9]) expect(cubicBezier(u, 0.25, 0.25, 0.75, 0.75)).toBeCloseTo(u, 5);
  });
  it('step holds until the next key', () => {
    expect(ease('step', 0.99)).toBe(0);
  });
});

describe('timeline', () => {
  const track: Track = { id: 't', target: 'none', param: '', name: '', mode: 'replace', weight: 1, enabled: true, keys: [{ t: 1, v: 0, ease: 'linear' }, { t: 3, v: 10, ease: 'linear' }] };
  it('interpolates and clamps outside the key range', () => {
    expect(evaluateTrack(track, 0)).toBe(0);
    expect(evaluateTrack(track, 2)).toBeCloseTo(5, 9);
    expect(evaluateTrack(track, 5)).toBe(10);
  });
  it('interpolates vectors component-wise', () => {
    const t2: Track = { ...track, keys: [{ t: 0, v: [0, 0, 0], ease: 'linear' }, { t: 2, v: [2, 4, 6], ease: 'linear' }] };
    expect(evaluateTrack(t2, 1)).toEqual([1, 2, 3]);
  });
  it('maps time with loop, ping-pong and once', () => {
    const a = { enabled: true, duration: 4, loop: 'loop' as const, tracks: [], events: [] };
    expect(animationTime(a, 5)).toBeCloseTo(1);
    expect(animationTime({ ...a, loop: 'pingpong' }, 5)).toBeCloseTo(3);
    expect(animationTime({ ...a, loop: 'once' }, 9)).toBe(4);
  });
  it('blends with add / multiply / weight', () => {
    expect(blendTrack({ ...track, mode: 'add' }, 2, 3)).toBe(5);
    expect(blendTrack({ ...track, mode: 'multiply' }, 2, 3)).toBe(6);
    expect(blendTrack({ ...track, weight: 0.5 }, 2, 4)).toBe(3);
  });
});

describe('node graph', () => {
  it('rejects type mismatches and unknown sinks', () => {
    let { doc } = sceneWithSphere();
    const a = ops.addNode(doc, 'split', [0, 0]);
    doc = a.doc;
    const b = ops.addNode(doc, 'hsv', [0, 0]);
    doc = b.doc;
    expect(validateConnection(doc, { from: { node: b.id, port: 'out' }, to: { node: a.id, port: 'v' } })).toBeNull(); // color → vec3 ok
    const c = ops.addNode(doc, 'add', [0, 0]);
    doc = c.doc;
    expect(validateConnection(doc, { from: { node: a.id, port: 'x' }, to: { node: c.id, port: 'a' } })).toBeNull();
    const d = ops.addNode(doc, 'vec3', [0, 0]);
    doc = d.doc;
    expect(validateConnection(doc, { from: { node: d.id, port: 'out' }, to: { node: c.id, port: 'a' } })).toMatch(/Type mismatch/);
    expect(validateConnection(doc, { from: { node: c.id, port: 'out' }, to: { node: 'obj:missing', port: 'scale' } })).toMatch(/cannot be driven/);
  });
  it('allows cycles only through a Delay node', () => {
    let doc = emptyDocument();
    const add = ops.addNode(doc, 'add', [0, 0]);
    doc = add.doc;
    const mul = ops.addNode(doc, 'multiply', [0, 0]);
    doc = mul.doc;
    doc = ops.connect(doc, { node: add.id, port: 'out' }, { node: mul.id, port: 'a' }).doc;
    expect(ops.connect(doc, { node: mul.id, port: 'out' }, { node: add.id, port: 'a' }).error).toMatch(/cycle/);
    const del = ops.addNode(doc, 'delay', [0, 0]);
    doc = del.doc;
    doc = ops.connect(doc, { node: mul.id, port: 'out' }, { node: del.id, port: 'in' }).doc;
    const r = ops.connect(doc, { node: del.id, port: 'out' }, { node: add.id, port: 'a' });
    expect(r.error).toBeNull();
    expect(signalOrder(r.doc.graph)).not.toBeNull();
  });
  it('a delay feedback loop counts steps deterministically', () => {
    let doc = emptyDocument();
    const add = ops.addNode(doc, 'add', [0, 0]);
    doc = ops.setNodeParam(add.doc, add.id, 'b', 1);
    const del = ops.addNode(doc, 'delay', [0, 0]);
    doc = del.doc;
    doc = ops.connect(doc, { node: add.id, port: 'out' }, { node: del.id, port: 'in' }).doc;
    doc = ops.connect(doc, { node: del.id, port: 'out' }, { node: add.id, port: 'a' }).doc;
    const g = new GraphRuntime();
    for (let i = 0; i < 50; i++) g.step(doc, ctx(i / 120, 1 / 120, i));
    expect(g.outputOf(add.id)?.out).toBe(50);
  });
  it('drives a scene parameter (LFO → object scale), clamped to its range', () => {
    let { doc, id } = sceneWithSphere();
    const lfo = ops.addNode(doc, 'lfo', [0, 0]);
    doc = ops.setNodeParam(lfo.doc, lfo.id, 'offset', 2);
    doc = ops.connect(doc, { node: lfo.id, port: 'out' }, { node: `obj:${id}`, port: 'scale' }).doc;
    const an = new SceneAnimator();
    an.step(doc, 0.5, 1 / 120, 0, inputs); // sin(2π·0.25) = 1 → 3
    const ev = an.evaluate(doc, 0.5);
    expect(ev.objects[0].params.scale).toBeCloseTo(3, 6);
    expect(doc.objects[0].params.scale).toBe(1); // base document untouched
  });
});

describe('animator', () => {
  it('applies tracks, and graph edges override tracks', () => {
    let { doc, id } = sceneWithSphere();
    doc = ops.setKey(doc, `obj:${id}`, 's.radius', 0, 1, 'linear');
    doc = ops.setKey(doc, `obj:${id}`, 's.radius', 2, 3, 'linear');
    const an = new SceneAnimator();
    expect(an.evaluate(doc, 1).objects[0].params['s.radius']).toBeCloseTo(2, 9);
    const c = ops.addNode(doc, 'constant', [0, 0]);
    doc = ops.setNodeParam(c.doc, c.id, 'value', 0.5);
    doc = ops.connect(doc, { node: c.id, port: 'out' }, { node: `obj:${id}`, port: 's.radius' }).doc;
    an.step(doc, 1, 1 / 120, 0, inputs);
    expect(an.evaluate(doc, 1).objects[0].params['s.radius']).toBe(0.5);
  });
  it('fires events once per crossing (including loop wrap)', () => {
    let { doc, id } = sceneWithSphere();
    doc = ops.setAnimation(doc, { duration: 1 });
    doc = ops.addEvent(doc, { t: 0.5, action: 'burst', target: '', param: '', value: null, label: '' }).doc;
    doc = ops.addEvent(doc, { t: 0.25, action: 'toggleVisible', target: `obj:${id}`, param: '', value: null, label: '' }).doc;
    const an = new SceneAnimator();
    let bursts = 0;
    for (let i = 0; i <= 240; i++) if (an.step(doc, i / 120, 1 / 120, i, inputs).burst) bursts++;
    expect(bursts).toBe(2); // t = 0.5 and 1.5 over 2 s
    expect(an.evaluate(doc, 2).objects[0].visible).toBe(true); // toggled twice
  });
  it('camera tracks flag camera animation', () => {
    let doc = emptyDocument();
    doc = ops.setKey(doc, 'sec:camera', 'yaw', 0, 0, 'linear');
    doc = ops.setKey(doc, 'sec:camera', 'yaw', 4, 90, 'linear');
    const an = new SceneAnimator();
    expect(an.evaluate(doc, 2).camera.yaw).toBeCloseTo(45);
    expect(an.cameraAnimated).toBe(true);
  });
});

describe('document ops & v3 validation', () => {
  it('connect replaces an existing edge into the same input', () => {
    let { doc, id } = sceneWithSphere();
    const a = ops.addNode(doc, 'constant', [0, 0]);
    doc = a.doc;
    const b = ops.addNode(doc, 'constant', [0, 0]);
    doc = b.doc;
    doc = ops.connect(doc, { node: a.id, port: 'out' }, { node: `obj:${id}`, port: 'scale' }).doc;
    doc = ops.connect(doc, { node: b.id, port: 'out' }, { node: `obj:${id}`, port: 'scale' }).doc;
    expect(doc.graph.edges).toHaveLength(1);
    expect(doc.graph.edges[0].from.node).toBe(b.id);
  });
  it('cleanupRefs drops tracks and edges of deleted objects', () => {
    let { doc, id } = sceneWithSphere();
    doc = ops.setKey(doc, `obj:${id}`, 'scale', 0, 2);
    const a = ops.addNode(doc, 'constant', [0, 0]);
    doc = ops.connect(a.doc, { node: a.id, port: 'out' }, { node: `obj:${id}`, port: 'scale' }).doc;
    const cleaned = ops.cleanupRefs({ ...doc, objects: [] });
    expect(cleaned.animation.tracks).toHaveLength(0);
    expect(cleaned.graph.edges).toHaveLength(0);
  });
  it('placeEffect reorders and enables effects', () => {
    const a = createEffect('bloom'), b = createEffect('crt'), c = { ...createEffect('glitch'), enabled: false };
    let doc: SceneDocument = { ...emptyDocument(), effects: [a, b, c] };
    doc = ops.placeEffect(doc, c.id, 'renderer');
    expect(doc.effects.map((e) => e.id)).toEqual([c.id, a.id, b.id]);
    expect(doc.effects[0].enabled).toBe(true);
    doc = ops.placeEffect(doc, c.id, b.id);
    expect(doc.effects.map((e) => e.id)).toEqual([a.id, b.id, c.id]);
  });
  it('round-trips animation and graph through JSON and drops invalid parts', () => {
    let { doc, id } = sceneWithSphere();
    doc = ops.setKey(doc, `obj:${id}`, 'scale', 1, 2, 'bezier');
    const lfo = ops.addNode(doc, 'lfo', [10, 20]);
    doc = ops.connect(lfo.doc, { node: lfo.id, port: 'out' }, { node: `obj:${id}`, port: 'spin' }).doc;
    const again = validateDocument(JSON.parse(JSON.stringify(doc)));
    expect(again.issues).toEqual([]);
    expect(again.doc.animation).toEqual(doc.animation);
    expect(again.doc.graph.edges).toEqual(doc.graph.edges);
    const broken = JSON.parse(JSON.stringify(doc));
    broken.graph.edges.push({ id: 'x', from: { node: lfo.id, port: 'out' }, to: { node: `obj:${id}`, port: 'shape' } });
    broken.animation.tracks.push({ id: 'y', target: 'obj:nope', param: 'scale', keys: [] });
    const r = validateDocument(broken);
    expect(r.doc.graph.edges).toHaveLength(1);
    expect(r.doc.animation.tracks).toHaveLength(1);
    expect(r.issues.length).toBe(2);
  });
});
