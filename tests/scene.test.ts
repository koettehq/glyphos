import { describe, expect, it } from 'vitest';
import { createObject, emptyDocument, validateDocument, serializeDocument, hierarchyOrder } from '../src/engine/scene/document';
import { normalizeParams, num, enm, defaultsOf } from '../src/engine/scene/params';
import { objectSchema, RENDER_SCHEMA } from '../src/engine/scene/schema';
import { evaluateScene } from '../src/engine/scene/runtime';
import { compileSdfScene, sdfStructuralKey } from '../src/engine/geometry/sdf-compiler';
import { SDF_SHAPES } from '../src/engine/geometry/sdf-library';
import { PRESETS } from '../src/engine/presets';
import { computeLayout } from '../src/engine/render/layout';

describe('params', () => {
  it('normalizes: fills defaults, clamps, drops unknown, reports issues', () => {
    const defs = [num('a', 'A', 1, 0, 2), enm('m', 'M', 'x', [['x', 'X'], ['y', 'Y']])];
    const issues: { path: string; message: string }[] = [];
    const v = normalizeParams(defs, { a: 5, m: 'z', junk: 1 }, '', issues);
    expect(v).toEqual({ a: 2, m: 'x' });
    expect(issues.map((i) => i.path).sort()).toEqual(['a', 'junk', 'm']);
  });
  it('object schema follows the selected shape', () => {
    const keys = objectSchema('sdf', { shape: 'torus' }).map((d) => d.key);
    expect(keys).toContain('s.major');
    expect(keys).not.toContain('s.power');
  });
});

describe('documents', () => {
  it('every preset validates without issues and round-trips through JSON', () => {
    for (const p of PRESETS) {
      const doc = p.build();
      const { doc: again, issues } = validateDocument(JSON.parse(serializeDocument(doc)));
      expect(issues, p.id).toEqual([]);
      expect(again).toEqual(doc);
    }
  });
  it('repairs broken input instead of throwing', () => {
    const { doc, issues } = validateDocument({ format: 'nope', render: { mode: 'vhs', cellSize: -5 }, objects: [{ type: 'teapot' }, { type: 'sdf', params: { shape: 'sphere' }, parent: 'ghost' }] });
    expect(doc.render.mode).toBe('ascii');
    expect(doc.render.cellSize).toBe(3);
    expect(doc.objects).toHaveLength(1);
    expect(doc.objects[0].parent).toBeNull();
    expect(issues.length).toBeGreaterThanOrEqual(4);
  });
  it('detects hierarchy cycles', () => {
    const a = createObject('group', 'A');
    const b = createObject('group', 'B', {}, a.id);
    a.parent = b.id;
    const { doc } = validateDocument({ ...emptyDocument(), objects: [a, b] });
    expect(doc.objects.some((o) => o.parent === null)).toBe(true);
  });
  it('hierarchy order puts parents before children', () => {
    const g = createObject('group', 'G');
    const c = createObject('sdf', 'C', {}, g.id);
    const order = hierarchyOrder([c, g]).map((e) => e.obj.name);
    expect(order).toEqual(['G', 'C']);
  });
  it('runtime evaluation is deterministic and composes parent transforms', () => {
    const g = createObject('group', 'G', { position: [1, 0, 0], spin: [0, 90, 0] });
    const c = createObject('sdf', 'C', { position: [2, 0, 0] }, g.id);
    const doc = { ...emptyDocument(), objects: [g, c] };
    const a = evaluateScene(doc, 1.0);
    const b = evaluateScene(doc, 1.0);
    expect(Array.from(a[1].world)).toEqual(Array.from(b[1].world));
    // After 1 s of 90°/s spin around Y, child at local +X ends up at -Z of the group.
    expect(a[1].world[12]).toBeCloseTo(1, 4);
    expect(a[1].world[14]).toBeCloseTo(-2, 4);
  });
});

describe('sdf compiler', () => {
  it('emits one uniform block and one evaluation per object, deterministically', () => {
    const objs = [createObject('sdf', 'a', { shape: 'sphere' }), createObject('sdf', 'b', { shape: 'mandelbulb', op: 'subtract' })];
    const c1 = compileSdfScene(objs), c2 = compileSdfScene(objs);
    expect(c1.glsl).toBe(c2.glsl);
    expect(c1.glsl).toContain('uniform mat4 uInv1');
    expect(c1.glsl).toContain('sd_mandelbulb');
    expect(c1.glsl).toContain('opSub(d, o, uA1.y)');
    expect(c1.glsl).not.toContain('sd_torus');
  });
  it('structural key changes only with structure', () => {
    const o = createObject('sdf', 'a', { shape: 'box' });
    const k = sdfStructuralKey([o]);
    expect(sdfStructuralKey([{ ...o, params: { ...o.params, 's.sx': 2 } }])).toBe(k);
    expect(sdfStructuralKey([{ ...o, params: { ...o.params, shape: 'torus' } }])).not.toBe(k);
  });
  it('every library shape declares at most 4 params and a matching GLSL function', () => {
    for (const s of SDF_SHAPES) {
      expect(s.params.length).toBeLessThanOrEqual(4);
      expect(s.glsl).toContain(`float sd_${s.id}(`);
    }
  });
});

describe('layout', () => {
  const render = defaultsOf(RENDER_SCHEMA);
  it('braille uses 2×4 sub-samples per cell', () => {
    const l = computeLayout(1200, 800, 1, { ...render, mode: 'braille', cellSize: 16 });
    expect(l.fieldW).toBe(l.cols * 2);
    expect(l.fieldH).toBe(l.rows * 4);
  });
  it('grid is centred and fits inside the canvas for glyph modes', () => {
    const l = computeLayout(1000, 700, 1, { ...render, mode: 'ascii', cellSize: 14, cellAspect: 0.6 });
    expect(l.gridW).toBeLessThanOrEqual(1000);
    expect(l.originX).toBeGreaterThanOrEqual(0);
  });
  it('caps the field size', () => {
    const l = computeLayout(8000, 8000, 1, { ...render, mode: 'braille', cellSize: 3 });
    expect(l.fieldW * l.fieldH).toBeLessThanOrEqual(2_400_000);
  });
});
