/**
 * Renderer: owns GPU targets and runs the frame pipeline
 *   field (SDF + points) → value → quantize (GPU or CPU) → compose → glyph sprites → post.
 */
import { FULLSCREEN_VS, type Gpu, type RenderTarget, type Texture } from '../gpu/context';
import type { Program } from '../gpu/program';
import { compileSdfScene, sdfStructuralKey, type CompiledSdf } from '../geometry/sdf-compiler';
import { surfaceDef } from '../geometry/surfaces';
import { mat4Identity, type Mat4, type Vec3 } from '../core/math';
import { P, type ParamValues } from '../scene/params';
import type { SceneDocument } from '../scene/document';
import type { ObjectRuntime } from '../scene/runtime';
import type { CameraFrame } from '../scene/camera';
import { PALETTES } from '../scene/schema';
import { uploadSdfUniforms, type CapsuleSetGpu } from './sdf-uniforms';
import type { SimulationSystem } from '../sim/system';
import { DITHER_MAP } from '../dither/algorithms';
import { KERNELS, diffuse } from '../dither/error-diffusion';
import { bayerMatrix, blueNoise, clusteredDot, lineScreen, toR8, type ThresholdMap } from '../dither/threshold-maps';
import type { AtlasData } from '../glyph/atlas';
import { EDGE_CHARS } from '../glyph/charsets';
import { MODE_INDEX, type GridLayout } from './layout';
import { POINTS_FIELD_FS, POINTS_GLYPH_FS, POINTS_VS, raymarchFragment } from './shaders-field';
import { COMPOSE_FS, VALUE_FS } from './shaders-stylize';
import { BLOOM_COMBINE_FS, BLUR_FS, BRIGHT_FS, CHROMATIC_FS, COPY_FS, CRT_FS, FEEDBACK_FS, GLITCH_FS } from './shaders-post';

export type LogFn = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface FrameContext {
  doc: SceneDocument;
  runtime: ObjectRuntime[];
  runtimePrev: Map<string, Mat4>;
  camera: CameraFrame;
  prevViewProj: Mat4;
  time: number;
  dt: number;
  quality: number;
  lightDir: Vec3;
  seedV: Vec3;
  pointer: { origin: Vec3; dir: Vec3; active: boolean };
  cameraDistance: number;
  sims: SimulationSystem | null;
}

type PointMode = 'field' | 'density' | 'glyph' | 'streak';
const IDENTITY = mat4Identity();

export interface RenderResult {
  drawCalls: number;
  points: number;
  sdfObjects: number;
}

interface ThresholdEntry {
  tex: Texture;
  map: ThresholdMap;
}

const POINT_MODE: Record<string, number> = { field: 0, density: 1, glyph: 2, streak: 0 };
const COLOR_BY: Record<string, number> = { solid: 0, depth: 1, random: 2, height: 3, life: 4, speed: 5, body: 6 };
const GLYPH_VALUE: Record<string, number> = { lum: 0, depth: 1, random: 2, speed: 3, life: 4 };

/** How an object is drawn by the points pipeline (null: not drawn as points). */
function pointMode(o: ObjectRuntime): PointMode | null {
  const p = o.obj.params;
  switch (o.obj.type) {
    case 'points':
    case 'flock':
    case 'automaton':
    case 'nbody':
      return P.str(p, 'render', 'field') as PointMode;
    case 'particles':
      return P.str(p, 'render', 'density') as PointMode;
    case 'creature':
      return P.str(p, 'render') === 'solid' ? null : (P.str(p, 'pointRender', 'glyph') as PointMode);
    default:
      return null;
  }
}
const GLYPH_ROT: Record<string, number> = { none: 0, velocity: 1, spin: 2 };
const MAPPING: Record<string, number> = { luminance: 0, depth: 1, facing: 2, ao: 3, velocity: 4, hybrid: 5 };

export class Renderer {
  layout: GridLayout | null = null;
  private field: RenderTarget | null = null;
  private value: RenderTarget | null = null;
  private colorA: RenderTarget | null = null;
  private colorB: RenderTarget | null = null;
  private histA: RenderTarget | null = null;
  private histB: RenderTarget | null = null;
  private bloomA: RenderTarget | null = null;
  private bloomB: RenderTarget | null = null;
  private indexTex: Texture | null = null;
  private atlasTex: Texture | null = null;
  private lutTex: Texture | null = null;
  private readonly thresholds = new Map<string, ThresholdEntry>();
  private sdf: { key: string; program: Program; compiled: CompiledSdf; names: string[][] } | null = null;
  private sdfFailedKey: string | null = null;
  atlas: AtlasData | null = null;
  /** Scene charset in quantization order (LUT row 0). */
  sceneGlyphs: string[] = [];
  private readonly lutRows = new Map<string, { row: number; count: number }>();
  // CPU error-diffusion scratch
  private edRead = new Uint8Array(0);
  private edValues = new Float32Array(0);
  private edMask = new Uint8Array(0);
  private edOut = new Uint8Array(0);
  private edScratch = new Float32Array(0);
  /** Last CPU diffusion time in ms (profiling). */
  edMs = 0;

  constructor(
    private readonly gpu: Gpu,
    private readonly log: LogFn,
  ) {}

  // ------------------------------------------------------------------ resources

  setAtlas(atlas: AtlasData, sceneGlyphs: string[], builtin: [string, string[]][]): void {
    this.gpu.releaseTexture(this.atlasTex);
    this.atlasTex = this.gpu.createTexture({ width: atlas.width, height: atlas.height, format: 'r8', filter: 'mipmap', data: atlas.pixels });
    this.atlas = atlas;
    this.setCharsets(sceneGlyphs, builtin);
  }

  setCharsets(sceneGlyphs: string[], builtin: [string, string[]][]): void {
    if (!this.atlas) return;
    const W = 128;
    const rows: string[][] = [sceneGlyphs, ...builtin.map(([, c]) => c)];
    const data = new Uint8Array(W * rows.length);
    rows.forEach((glyphs, r) => glyphs.slice(0, W).forEach((ch, i) => (data[r * W + i] = this.atlas!.index.get(ch) ?? 0)));
    this.gpu.releaseTexture(this.lutTex);
    this.lutTex = this.gpu.createTexture({ width: W, height: rows.length, format: 'r8', data });
    this.sceneGlyphs = sceneGlyphs;
    this.lutRows.clear();
    builtin.forEach(([id, c], i) => this.lutRows.set(id, { row: i + 1, count: Math.min(W, c.length) }));
  }

  thresholdMap(id: string): ThresholdEntry | null {
    const algo = DITHER_MAP[id];
    if (!algo || algo.backend !== 'gpu-texture') return null;
    let e = this.thresholds.get(id);
    if (!e) {
      const t0 = performance.now();
      const map =
        id === 'bayer2' ? bayerMatrix(2) : id === 'bayer4' ? bayerMatrix(4) : id === 'bayer8' ? bayerMatrix(8)
        : id === 'clustered' ? clusteredDot(8) : id === 'lines' ? lineScreen(8) : blueNoise(64);
      const tex = this.gpu.createTexture({ width: map.size, height: map.size, format: 'r8', data: toR8(map), wrap: 'repeat' });
      e = { tex, map };
      this.thresholds.set(id, e);
      this.log('info', `Threshold map "${id}" ${map.size}×${map.size} generated in ${(performance.now() - t0).toFixed(1)} ms`);
    }
    return e;
  }

  resize(layout: GridLayout): void {
    const prev = this.layout;
    this.layout = layout;
    const g = this.gpu;
    if (!prev || prev.fieldW !== layout.fieldW || prev.fieldH !== layout.fieldH) {
      g.releaseTarget(this.field);
      g.releaseTarget(this.value);
      g.releaseTexture(this.indexTex);
      const ff = g.fieldFormat;
      this.field = g.createTarget(layout.fieldW, layout.fieldH, [ff, ff, ff], { depth: true });
      this.value = g.createTarget(layout.fieldW, layout.fieldH, ['rgba8']);
      this.indexTex = g.createTexture({ width: layout.fieldW, height: layout.fieldH, format: 'r8' });
      const n = layout.fieldW * layout.fieldH;
      this.edRead = new Uint8Array(n * 4);
      this.edValues = new Float32Array(n);
      this.edMask = new Uint8Array(n);
      this.edOut = new Uint8Array(n);
      this.edScratch = new Float32Array(n);
    }
    if (!prev || prev.canvasW !== layout.canvasW || prev.canvasH !== layout.canvasH) {
      for (const t of [this.colorA, this.colorB, this.histA, this.histB, this.bloomA, this.bloomB]) g.releaseTarget(t);
      const w = layout.canvasW, h = layout.canvasH;
      this.colorA = g.createTarget(w, h, ['rgba8'], { filter: 'linear' });
      this.colorB = g.createTarget(w, h, ['rgba8'], { filter: 'linear' });
      this.histA = g.createTarget(w, h, ['rgba8'], { filter: 'linear' });
      this.histB = g.createTarget(w, h, ['rgba8'], { filter: 'linear' });
      const bw = Math.max(1, w >> 1), bh = Math.max(1, h >> 1);
      this.bloomA = g.createTarget(bw, bh, ['rgba8'], { filter: 'linear' });
      this.bloomB = g.createTarget(bw, bh, ['rgba8'], { filter: 'linear' });
      for (const t of [this.histA, this.histB]) {
        g.bindTarget(t);
        g.gl.clearColor(0, 0, 0, 1);
        g.gl.clear(g.gl.COLOR_BUFFER_BIT);
      }
    }
  }

  /** Compile (or fetch from cache) the raymarch program for the current SDF structure. */
  private ensureSdf(objects: ObjectRuntime[], caps: number): boolean {
    const objs = objects.map((o) => o.obj);
    const key = sdfStructuralKey(objs, caps);
    if (this.sdf && this.sdf.key === key) return true;
    if (this.sdfFailedKey === key) return false;
    const compiled = compileSdfScene(objs, caps);
    try {
      const t0 = performance.now();
      const program = this.gpu.program('sdf-raymarch', FULLSCREEN_VS, raymarchFragment(compiled.glsl));
      const names = compiled.objectIds.map((_, i) => ['uInv', 'uA', 'uB', 'uK', 'uC', 'uE'].map((n) => `${n}${i}`));
      this.sdf = { key, program, compiled, names };
      this.sdfFailedKey = null;
      const dt = performance.now() - t0;
      if (dt > 1) this.log('info', `SDF shader compiled (${objs.length} objects${caps ? ` + ${caps} creature solid${caps > 1 ? 's' : ''}` : ''}: ${objs.map((o) => P.str(o.params, 'shape')).join(', ')}) in ${dt.toFixed(0)} ms`);
      return true;
    } catch (e) {
      this.sdfFailedKey = key;
      this.log('error', e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  // ------------------------------------------------------------------ frame

  render(ctx: FrameContext): RenderResult {
    const L = this.layout;
    if (!L || !this.field || !this.value || !this.colorA || !this.atlasTex || !this.lutTex) return { drawCalls: 0, points: 0, sdfObjects: 0 };
    const gpu = this.gpu;
    const gl = gpu.gl;
    const doc = ctx.doc;
    const r = doc.render;
    let drawCalls = 0;
    let points = 0;

    // ---------------- 1. FIELD
    gpu.bindTarget(this.field);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferfv(gl.COLOR, 1, [0.5, 0.5, 1, 1]);
    gl.clearBufferfv(gl.COLOR, 2, [0.5, 0.5, 1, 0]);
    gl.clearBufferfv(gl.DEPTH, 0, [1]);

    const sdfObjs = ctx.runtime.filter((o) => o.visible && o.obj.type === 'sdf').slice(0, 16);
    const caps = ctx.sims ? ctx.sims.capsuleSets(ctx.runtime) : [];
    if ((sdfObjs.length || caps.length) && this.ensureSdf(sdfObjs, caps.length) && this.sdf) {
      this.drawSdf(ctx, sdfObjs, caps);
      drawCalls++;
    }

    const pointObjs = ctx.runtime.filter((o) => o.visible && pointMode(o) !== null).slice(0, 24);
    const fieldPoints = pointObjs.filter((o) => pointMode(o) !== 'glyph');
    if (fieldPoints.length) {
      const prog = gpu.program('points-field', POINTS_VS, POINTS_FIELD_FS).use();
      for (const o of fieldPoints) {
        const density = pointMode(o) === 'density';
        if (density) {
          gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE, gl.NONE]);
          gl.depthMask(false);
          gl.enable(gl.BLEND);
          gl.blendEquation(gl.FUNC_ADD);
          gl.blendFunc(gl.ONE, gl.ONE);
        }
        points += this.drawPoints(prog, ctx, o, L.fieldH, false);
        drawCalls++;
        if (density) {
          gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        }
      }
    }
    gl.disable(gl.DEPTH_TEST);

    // ---------------- 2. VALUE
    gpu.bindTarget(this.value);
    const vp = gpu.program('value', FULLSCREEN_VS, VALUE_FS).use();
    vp.tex('uF0', 0, this.field.textures[0].handle)
      .tex('uF1', 1, this.field.textures[1].handle)
      .tex('uF2', 2, this.field.textures[2].handle)
      .i1('uMapping', MAPPING[P.str(r, 'mapping')] ?? 0)
      .i1('uInvert', P.bool(r, 'invert') ? 1 : 0)
      .i1('uEdges', P.bool(r, 'edges') && L.mode === 'ascii' ? 1 : 0)
      .f1('uExposure', P.num(r, 'exposure', 1))
      .f1('uContrast', P.num(r, 'contrast', 1))
      .f1('uGamma', P.num(r, 'gamma', 1))
      .f1('uBlack', P.num(r, 'blackPoint'))
      .f1('uFar', ctx.camera.far)
      .f1('uDepthRange', P.num(r, 'depthRange', 8))
      .f1('uVelGain', P.num(r, 'velocityGain', 4))
      .f1('uEdgeDepth', P.num(r, 'edgeDepth', 12))
      .f1('uEdgeNormal', P.num(r, 'edgeNormal', 1));
    gpu.drawFullscreen();
    drawCalls++;

    // ---------------- 3. QUANTIZE (CPU path for error diffusion)
    const d = doc.dither;
    const algoId = P.str(d, 'algorithm', 'none');
    const algo = DITHER_MAP[algoId] ?? DITHER_MAP.none;
    const levels = this.levelsFor(r);
    let useIndex = 0;
    if (algo.backend === 'cpu-diffusion' && L.mode !== 'halftone') {
      this.runErrorDiffusion(algoId, d, levels);
      useIndex = 1;
    }

    // ---------------- 4. COMPOSE
    gpu.bindTarget(this.colorA);
    const cp = gpu.program('compose', FULLSCREEN_VS, COMPOSE_FS).use();
    const thresh = algo.backend === 'gpu-texture' ? this.thresholdMap(algoId) : null;
    const ditherMode = algo.backend === 'gpu-texture' ? 1 : algoId === 'white' ? 2 : algoId === 'ign' ? 3 : 0;
    const temporal = P.bool(d, 'temporal');
    const atlas = this.atlas!;
    const paletteId = P.str(r, 'palette', 'duotone');
    const pal = PALETTES[paletteId];
    const paletteMode = paletteId === 'duotone' ? 0 : paletteId === 'source' ? 1 : 2;
    cp.tex('uValue', 0, this.value.textures[0].handle)
      .tex('uF0', 1, this.field.textures[0].handle)
      .tex('uIndex', 2, this.indexTex!.handle)
      .tex('uThresh', 3, (thresh ?? this.thresholdMap('bayer2')!).tex.handle)
      .tex('uAtlas', 4, this.atlasTex.handle)
      .tex('uLut', 5, this.lutTex.handle)
      .i1('uMode', MODE_INDEX[L.mode])
      .i1('uUseIndex', useIndex)
      .i1('uDitherMode', ditherMode)
      .i1('uThreshSize', thresh ? thresh.map.size : 2)
      .i1('uTemporal', temporal ? 1 : 0)
      .i1('uLevels', levels)
      .i1('uGlyphMorph', P.str(r, 'glyphInterp') === 'morph' ? 1 : 0)
      .i1('uEdges', P.bool(r, 'edges') && L.mode === 'ascii' ? 1 : 0)
      .i1('uColorMode', ({ mono: 0, source: 1, gradient: 2 } as Record<string, number>)[P.str(r, 'colorMode')] ?? 0)
      .i1('uHalftoneShape', ({ dot: 0, line: 1, square: 2 } as Record<string, number>)[P.str(r, 'halftoneShape')] ?? 0)
      .i1('uPaletteMode', paletteMode)
      .i1('uPaletteSize', pal?.colors?.length ?? 0)
      .f4('uGrid', L.originX, L.originY, L.cellW, L.cellH)
      .f1('uDitherStrength', P.num(d, 'strength', 1))
      .f1('uDitherScale', P.num(d, 'scale', 1))
      .f1('uDitherFrame', temporal ? Math.floor(ctx.time * P.num(d, 'temporalRate', 30)) : 0)
      .f1('uAdaptive', P.num(d, 'adaptive'))
      .f4('uAtlasInfo', atlas.cols, atlas.rows, atlas.boxW, atlas.boxH)
      .f1('uAtlasCell', atlas.cell)
      .f1('uSpread', atlas.spread)
      .f1('uWeight', P.num(r, 'glyphWeight'))
      .f1('uEdgeThreshold', P.num(r, 'edgeThreshold', 0.3))
      .i4('uEdgeGlyphs', ...(EDGE_CHARS.map((c) => atlas.index.get(c) ?? 0) as [number, number, number, number]))
      .v3('uFg', P.vec3(r, 'fg'))
      .v3('uLow', P.vec3(r, 'colorLow'))
      .v3('uBg', P.vec3(r, 'bg'))
      .f1('uBgFill', P.num(r, 'bgFill'))
      .f1('uSaturation', P.num(r, 'saturation', 1))
      .f1('uValueTint', P.num(r, 'valueTint', 0.6))
      .f1('uScramble', P.num(r, 'scramble'))
      .f1('uScrambleSeed', Math.floor(ctx.time * P.num(r, 'scrambleRate', 12)) * 0.1371)
      .f1('uHalftoneAngle', P.num(r, 'halftoneAngle', 45))
      .f1('uHalftoneScale', P.num(r, 'halftoneScale', 1))
      .f1('uDotSize', P.num(r, 'dotSize', 0.72));
    gl.uniform2i(cp.loc('uCells'), L.cols, L.rows);
    if (pal?.colors) {
      const flat = new Float32Array(24);
      pal.colors.slice(0, 8).forEach((c, i) => flat.set(c, i * 3));
      gl.uniform3fv(cp.loc('uPalette[0]') ?? cp.loc('uPalette'), flat);
    }
    gpu.drawFullscreen();
    drawCalls++;

    // ---------------- 5. NATIVE GLYPH SPRITES
    const glyphPoints = pointObjs.filter((o) => pointMode(o) === 'glyph');
    if (glyphPoints.length) {
      gl.viewport(L.originX, L.originY, L.gridW, L.gridH);
      const gp = gpu.program('points-glyph', POINTS_VS, POINTS_GLYPH_FS).use();
      gp.tex('uAtlas', 0, this.atlasTex.handle)
        .tex('uFieldDepth', 1, this.field.textures[1].handle)
        .tex('uLut', 2, this.lutTex.handle)
        .f4('uAtlasInfo', atlas.cols, atlas.rows, atlas.boxW, atlas.boxH)
        .f1('uAtlasCell', atlas.cell)
        .f1('uSpread', atlas.spread)
        .f1('uWeight', P.num(r, 'glyphWeight'))
        .f1('uDepthRange', P.num(r, 'depthRange', 8))
        .f4('uGrid', L.originX, L.originY, L.gridW, L.gridH)
        .f1('uGlyphAspect', atlas.boxW / atlas.boxH);
      gl.enable(gl.BLEND);
      for (const o of glyphPoints) {
        const blend = P.str(o.obj.params, 'blend', 'max');
        if (blend === 'max') {
          gl.blendEquation(gl.MAX);
          gl.blendFunc(gl.ONE, gl.ONE);
        } else if (blend === 'add') {
          gl.blendEquation(gl.FUNC_ADD);
          gl.blendFunc(gl.ONE, gl.ONE);
        } else {
          gl.blendEquation(gl.FUNC_ADD);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
        const cs = this.lutRows.get(P.str(o.obj.params, 'glyphCharset', 'dense')) ?? { row: 0, count: this.sceneGlyphs.length };
        gp.i1('uLutRow', cs.row)
          .i1('uGlyphCount', Math.max(2, cs.count))
          .i1('uGlyphValue', GLYPH_VALUE[P.str(o.obj.params, 'glyphValue')] ?? 0)
          .i1('uGlyphMorph', P.str(r, 'glyphInterp') === 'morph' ? 1 : 0);
        points += this.drawPoints(gp, ctx, o, L.gridH, true);
        drawCalls++;
      }
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);
    }

    // ---------------- 6. POST STACK
    let src = this.colorA;
    const other = (t: RenderTarget) => (t === this.colorA ? this.colorB! : this.colorA!);
    for (const fx of doc.effects) {
      if (!fx.enabled) continue;
      drawCalls += this.runEffect(fx.type, fx.params, src, ctx.time, (dst) => (src = dst), other);
    }
    gpu.bindTarget(null);
    const copy = gpu.program('copy', FULLSCREEN_VS, COPY_FS).use();
    copy.tex('uSrc', 0, src.textures[0].handle);
    gpu.drawFullscreen();
    drawCalls++;
    return { drawCalls, points, sdfObjects: sdfObjs.length };
  }

  private levelsFor(r: ParamValues): number {
    const mode = this.layout!.mode;
    if (mode === 'ascii') return Math.max(2, this.sceneGlyphs.length);
    if (mode === 'pixel') {
      const pal = PALETTES[P.str(r, 'palette', 'duotone')];
      return pal?.colors ? pal.colors.length : P.num(r, 'levels', 4);
    }
    return 2;
  }

  private runErrorDiffusion(algoId: string, d: ParamValues, levels: number): void {
    const L = this.layout!;
    const gl = this.gpu.gl;
    const t0 = performance.now();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.value!.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, L.fieldW, L.fieldH, gl.RGBA, gl.UNSIGNED_BYTE, this.edRead);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    const n = L.fieldW * L.fieldH;
    const useMask = P.bool(d, 'maskBackground');
    for (let i = 0; i < n; i++) {
      this.edValues[i] = this.edRead[i * 4] / 255;
      this.edMask[i] = this.edRead[i * 4 + 3] > 127 ? 1 : 0;
    }
    diffuse(
      this.edValues,
      L.fieldW,
      L.fieldH,
      KERNELS[algoId] ?? KERNELS.fs,
      { levels, serpentine: P.bool(d, 'serpentine'), strength: P.num(d, 'strength', 1), mask: useMask ? this.edMask : null },
      this.edOut,
      this.edScratch,
    );
    this.gpu.uploadTexture(this.indexTex!, this.edOut);
    this.edMs = performance.now() - t0;
  }

  private drawSdf(ctx: FrameContext, objs: ObjectRuntime[], caps: CapsuleSetGpu[]): void {
    const { program: p } = this.sdf!;
    const L = this.layout!;
    const c = ctx.camera;
    const lt = ctx.doc.lighting;
    const r = ctx.doc.render;
    const q = ctx.quality;
    p.use();
    p.v3('uCamPos', c.position).v3('uCamFwd', c.forward).v3('uCamRight', c.right).v3('uCamUp', c.up)
      .f1('uTanHalfFov', c.tanHalfFov).f1('uAspect', c.aspect).f1('uOrtho', c.ortho ? 1 : 0).f1('uOrthoH', c.orthoHeight)
      .f2('uLensShift', c.lensShift[0], c.lensShift[1])
      .f1('uNear', c.near).f1('uFar', c.far)
      .i1('uSteps', Math.max(16, Math.round(P.num(r, 'maxSteps', 160) * (0.4 + 0.6 * q))))
      .i1('uShadowSteps', P.bool(lt, 'shadows') && q > 0.45 ? Math.round(16 + 48 * q) : 0)
      .i1('uAO', P.bool(lt, 'ao') && q > 0.35 ? 1 : 0)
      .f1('uStepScale', P.num(r, 'stepScale', 0.9))
      .f1('uPixelAngle', (2 * c.tanHalfFov) / L.fieldH)
      .f1('uPixelWorld', c.orthoHeight / L.fieldH)
      .v3('uLightDir', ctx.lightDir).v3('uLightColor', P.vec3(lt, 'lightColor'))
      .f1('uLightIntensity', P.num(lt, 'intensity', 1.2)).f1('uAmbient', P.num(lt, 'ambient'))
      .f1('uRim', P.num(lt, 'rim')).f1('uSpecular', P.num(lt, 'specular')).f1('uFog', P.num(lt, 'fog'))
      .f1('uShadowK', P.num(lt, 'shadowSoftness', 12)).f1('uAOStrength', P.num(lt, 'aoStrength', 1))
      .m4('uPrevViewProj', ctx.prevViewProj);
    uploadSdfUniforms(p, objs, caps, ctx.time, ctx.seedV, 0);
    this.gpu.drawFullscreen();
  }

  private morphAt(pr: ParamValues, t: number): number {
    if (P.bool(pr, 'morphAuto')) return 0.5 - 0.5 * Math.cos(2 * Math.PI * P.num(pr, 'morphSpeed') * t);
    return P.num(pr, 'morph');
  }

  private drawPoints(p: Program, ctx: FrameContext, o: ObjectRuntime, targetH: number, glyph: boolean): number {
    const gl = this.gpu.gl;
    const pr = o.obj.params;
    const c = ctx.camera;
    const lt = ctx.doc.lighting;
    const count = Math.round(P.num(pr, 'count', 1000));
    const surfA = surfaceDef(P.str(pr, 'surface', 'sphere'));
    const morphTo = P.str(pr, 'morphTo', 'none');
    const surfB = morphTo !== 'none' ? surfaceDef(morphTo) : null;
    const kA = surfA.params.map((d) => P.num(pr, `a.${d.key}`, d.default));
    const kB = surfB ? surfB.params.map((d) => P.num(pr, `b.${d.key}`, d.default)) : [];
    while (kA.length < 4) kA.push(0);
    while (kB.length < 4) kB.push(0);
    const projScale = c.ortho ? targetH / c.orthoHeight : targetH / (2 * c.tanHalfFov);
    const col = P.vec3(pr, 'color'), col2 = P.vec3(pr, 'color2');
    const src = o.obj.type === 'points' ? null : ctx.sims?.pointSource(o) ?? null;
    if (o.obj.type !== 'points' && !src) return 0;
    const model = src && src.source !== 3 ? IDENTITY : o.world;
    const prev = src && src.source !== 3 ? IDENTITY : ctx.runtimePrev.get(o.obj.id) ?? o.world;
    const mode = pointMode(o) ?? 'field';
    const lines = mode === 'streak';
    const drawCount = src ? src.count : count;
    p.use()
      .i1('uSource', src ? src.source : 0)
      .i1('uLines', lines ? 1 : 0)
      .f1('uStreak', P.num(pr, 'streak', 0.05))
      .i1('uFade', o.obj.type === 'particles' ? 1 : 0)
      .i1('uSrcWidth', src?.width ?? 1)
      .i1('uCapCount', src?.segments ?? 1)
      .i1('uCapSkeleton', P.str(pr, 'render') === 'skeleton' ? 1 : 0)
      .i1('uFlowViz', !src && P.str(pr, 'motionFrom') === 'flow' ? 1 : 0)
      .f4('uFlow', P.num(ctx.doc.forces, 'currentStrength'), P.num(ctx.doc.forces, 'currentScale', 0.4), P.num(ctx.doc.forces, 'currentSpeed', 0.15), P.num(pr, 'flowGain', 1))
      .v3('uFlowBias', (() => { const w = P.vec3(ctx.doc.forces, 'wind'), b = P.vec3(ctx.doc.forces, 'currentBias'); return [w[0] + b[0], w[1] + b[1], w[2] + b[2]]; })())
      .m4('uModel', model).m4('uPrevModel', prev).m4('uView', c.view).m4('uProj', c.proj).m4('uPrevViewProj', ctx.prevViewProj)
      .f1('uTime', ctx.time).f1('uDt', Math.max(ctx.dt, 1e-4)).f1('uFar', c.far).f1('uOrtho', c.ortho ? 1 : 0)
      .f1('uProjScale', projScale).f1('uSize', P.num(pr, 'size', 0.03)).f1('uMinPx', P.num(pr, 'minPx', 6) * (glyph ? this.dprHint : 1))
      .f1('uMaxPx', Math.min(this.gpu.caps.maxPointSize, glyph ? 256 : 64))
      .i1('uCount', drawCount)
      .i1('uSampling', ({ r2: 0, lattice: 1, random: 2 } as Record<string, number>)[P.str(pr, 'sampling')] ?? 0)
      .i1('uSurfA', surfA.index).i1('uSurfB', surfB ? surfB.index : -1)
      .i1('uMode', glyph ? 2 : POINT_MODE[mode] ?? 0)
      .i1('uColorBy', o.obj.type === 'creature' ? (P.str(pr, 'colorMode') === 'solid' ? 0 : 6) : COLOR_BY[P.str(pr, 'colorBy')] ?? 0)
      .i1('uGlyphRotate', GLYPH_ROT[P.str(pr, 'glyphRotate')] ?? 0)
      .i1('uLit', o.obj.type === 'creature' ? 1 : src ? 0 : surfA.kind === 'volume' ? 0 : 1)
      .f4('uKA', kA[0], kA[1], kA[2], kA[3]).f4('uKB', kB[0], kB[1], kB[2], kB[3])
      .f4('uDeform', P.num(pr, 'noiseAmp'), P.num(pr, 'noiseFreq', 2), P.num(pr, 'noiseSpeed'), P.num(pr, 'twist'))
      .f1('uMorph', this.morphAt(pr, ctx.time)).f1('uMorphPrev', this.morphAt(pr, ctx.time - ctx.dt))
      .f1('uStagger', P.num(pr, 'stagger')).f1('uBrightness', P.num(pr, 'brightness', 1))
      .v3('uSeedV', ctx.seedV).v3('uCamPos', c.position).v3('uLightDir', ctx.lightDir).v3('uLightColor', P.vec3(lt, 'lightColor'))
      .v3('uColor', col).v3('uColor2', col2)
      .f1('uIntensity', P.num(lt, 'intensity', 1.2)).f1('uAmbient', P.num(lt, 'ambient')).f1('uRim', P.num(lt, 'rim'))
      .f1('uRefDist', ctx.cameraDistance)
      .v3('uPointerO', ctx.pointer.origin).v3('uPointerD', ctx.pointer.dir)
      .f3('uPointer', P.num(pr, 'pointerRadius'), P.num(pr, 'pointerStrength', 0.6), ctx.pointer.active ? 1 : 0);
    if (src?.source === 1) p.tex('uSrcPos', 3, src.pos!).tex('uSrcVel', 4, src.vel!);
    if (src?.source === 2) p.tex('uCapTex', 5, src.cap!).tex('uCapPrev', 6, src.capPrev!);
    if (src?.source === 3) {
      p.tex('uGridTex', 7, src.grid!).i1('uGridRes', src.gridRes!).i1('uGridHex', src.hex ? 1 : 0)
        .f3('uGridP', P.num(pr, 'planeSize', 8), P.num(pr, 'height', 0.4), P.num(pr, 'cut', 0.02));
    }
    gl.bindVertexArray(this.gpu.emptyVao);
    if (lines) gl.drawArrays(gl.LINES, 0, drawCount * 2);
    else gl.drawArrays(gl.POINTS, 0, drawCount);
    return drawCount;
  }

  /** Device pixel ratio, used to keep minimum glyph sizes in CSS px. */
  dprHint = 1;

  private runEffect(
    type: string,
    p: ParamValues,
    src: RenderTarget,
    time: number,
    setSrc: (t: RenderTarget) => void,
    other: (t: RenderTarget) => RenderTarget,
  ): number {
    const gpu = this.gpu;
    const L = this.layout!;
    const res = (prog: Program, t: RenderTarget) => prog.f2('uRes', t.width, t.height).f1('uTime', time);
    if (type === 'feedback') {
      const dst = this.histB!;
      gpu.bindTarget(dst);
      const prog = gpu.program('fx-feedback', FULLSCREEN_VS, FEEDBACK_FS).use();
      res(prog, dst)
        .tex('uSrc', 0, src.textures[0].handle)
        .tex('uHist', 1, this.histA!.textures[0].handle)
        .f1('uDecay', P.num(p, 'decay', 0.85))
        .f1('uZoom', P.num(p, 'zoom'))
        .f1('uRotate', P.num(p, 'rotate'))
        .i1('uBlend', P.str(p, 'blend') === 'mix' ? 1 : 0);
      gpu.drawFullscreen();
      [this.histA, this.histB] = [this.histB, this.histA];
      setSrc(this.histA!);
      return 1;
    }
    if (type === 'bloom') {
      const a = this.bloomA!, b = this.bloomB!;
      gpu.bindTarget(a);
      res(gpu.program('fx-bright', FULLSCREEN_VS, BRIGHT_FS).use(), src).tex('uSrc', 0, src.textures[0].handle).f1('uThreshold', P.num(p, 'threshold', 0.55));
      gpu.drawFullscreen();
      const blur = gpu.program('fx-blur', FULLSCREEN_VS, BLUR_FS);
      const rad = P.num(p, 'radius', 1.5);
      for (let i = 0; i < 2; i++) {
        gpu.bindTarget(b);
        res(blur.use(), a).tex('uSrc', 0, a.textures[0].handle).f2('uDir', rad * (1 + i), 0);
        gpu.drawFullscreen();
        gpu.bindTarget(a);
        res(blur.use(), b).tex('uSrc', 0, b.textures[0].handle).f2('uDir', 0, rad * (1 + i));
        gpu.drawFullscreen();
      }
      const dst = other(src);
      gpu.bindTarget(dst);
      res(gpu.program('fx-bloom', FULLSCREEN_VS, BLOOM_COMBINE_FS).use(), dst)
        .tex('uSrc', 0, src.textures[0].handle)
        .tex('uBloom', 1, a.textures[0].handle)
        .f1('uIntensity', P.num(p, 'intensity', 0.8));
      gpu.drawFullscreen();
      setSrc(dst);
      return 6;
    }
    const dst = other(src);
    gpu.bindTarget(dst);
    let prog: Program;
    if (type === 'chromatic') {
      prog = gpu.program('fx-chromatic', FULLSCREEN_VS, CHROMATIC_FS).use();
      prog.f1('uAmount', P.num(p, 'amount', 0.003));
    } else if (type === 'crt') {
      prog = gpu.program('fx-crt', FULLSCREEN_VS, CRT_FS).use();
      prog.f1('uScan', P.num(p, 'scanlines')).f1('uCurv', P.num(p, 'curvature')).f1('uVig', P.num(p, 'vignette'))
        .f1('uFlicker', P.num(p, 'flicker')).f1('uNoise', P.num(p, 'noise'));
    } else if (type === 'glitch') {
      prog = gpu.program('fx-glitch', FULLSCREEN_VS, GLITCH_FS).use();
      prog.f1('uAmount', P.num(p, 'amount')).f1('uRate', P.num(p, 'rate', 4)).f1('uBlock', P.num(p, 'block', 12) * Math.max(1, L.canvasH / 900));
    } else {
      return 0;
    }
    res(prog, dst).tex('uSrc', 0, src.textures[0].handle);
    gpu.drawFullscreen();
    setSrc(dst);
    return 1;
  }

  /** Synchronous readback of the value buffer (export / debugging). RGBA8, row 0 = bottom. */
  readValue(): { data: Uint8Array; w: number; h: number } | null {
    if (!this.value || !this.layout) return null;
    const gl = this.gpu.gl;
    const { fieldW: w, fieldH: h } = this.layout;
    const data = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.value.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    return { data, w, h };
  }

  dispose(): void {
    const g = this.gpu;
    for (const t of [this.field, this.value, this.colorA, this.colorB, this.histA, this.histB, this.bloomA, this.bloomB]) g.releaseTarget(t);
    for (const t of [this.indexTex, this.atlasTex, this.lutTex]) g.releaseTexture(t);
    for (const e of this.thresholds.values()) g.releaseTexture(e.tex);
    this.thresholds.clear();
    this.sdf = null;
    this.layout = null;
  }
}


