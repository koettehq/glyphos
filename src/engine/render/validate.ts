/**
 * In-browser shader validation suite: compiles every shader permutation the engine can
 * generate (each SDF shape × operator, points, stylize, post). Real driver compilation.
 */
import { FULLSCREEN_VS, type Gpu } from '../gpu/context';
import { compileSdfScene } from '../geometry/sdf-compiler';
import { SDF_SHAPES } from '../geometry/sdf-library';
import { createObject } from '../scene/document';
import { POINTS_FIELD_FS, POINTS_GLYPH_FS, POINTS_VS, raymarchFragment } from './shaders-field';
import { COMPOSE_FS, VALUE_FS } from './shaders-stylize';
import { particleUpdateFragment } from '../sim/particles-gpu';
import { AUTOMATON_SHADERS } from '../sim/automaton';
import { NBODY_SHADERS } from '../sim/nbody';
import { BLOOM_COMBINE_FS, BLUR_FS, BRIGHT_FS, CHROMATIC_FS, COPY_FS, CRT_FS, FEEDBACK_FS, GLITCH_FS } from './shaders-post';

export interface ShaderCheck {
  name: string;
  ok: boolean;
  ms: number;
  error?: string;
}

export function validateAllShaders(gpu: Gpu): ShaderCheck[] {
  const out: ShaderCheck[] = [];
  const check = (name: string, vs: string, fs: string) => {
    const t0 = performance.now();
    try {
      gpu.program(`validate:${name}`, vs, fs);
      out.push({ name, ok: true, ms: performance.now() - t0 });
    } catch (e) {
      out.push({ name, ok: false, ms: performance.now() - t0, error: e instanceof Error ? e.message : String(e) });
    }
  };
  for (const s of SDF_SHAPES) {
    const objs = (['add', 'subtract', 'intersect'] as const).map((op, i) =>
      createObject('sdf', `${s.id}-${op}`, { shape: i === 0 ? s.id : 'sphere', op, blend: 0.2 }),
    );
    objs.push(createObject('sdf', `${s.id}-tail`, { shape: s.id, op: 'subtract' }));
    check(`sdf:${s.id}`, FULLSCREEN_VS, raymarchFragment(compileSdfScene(objs).glsl));
  }
  check('sdf:creature-solids', FULLSCREEN_VS, raymarchFragment(compileSdfScene([createObject('sdf', 'g', { shape: 'hills' })], 2).glsl));
  check('sdf:creatures-only', FULLSCREEN_VS, raymarchFragment(compileSdfScene([], 1).glsl));
  check('particles:update', FULLSCREEN_VS, particleUpdateFragment(null));
  check('particles:update+sdf', FULLSCREEN_VS, particleUpdateFragment(compileSdfScene([createObject('sdf', 'b', { shape: 'box' })], 1)));
  for (const [k, fs] of Object.entries(AUTOMATON_SHADERS)) {
    if (k === 'DEPOSIT_VS') continue;
    check(`grid:${k.replace('_FS', '').toLowerCase()}`, k === 'DEPOSIT_FS' ? AUTOMATON_SHADERS.DEPOSIT_VS : FULLSCREEN_VS, fs);
  }
  check('nbody:init', FULLSCREEN_VS, NBODY_SHADERS.INIT_FS);
  check('nbody:step', FULLSCREEN_VS, NBODY_SHADERS.STEP_FS);
  check('points:field', POINTS_VS, POINTS_FIELD_FS);
  check('points:glyph', POINTS_VS, POINTS_GLYPH_FS);
  check('stylize:value', FULLSCREEN_VS, VALUE_FS);
  check('stylize:compose', FULLSCREEN_VS, COMPOSE_FS);
  for (const [n, fs] of Object.entries({ COPY_FS, FEEDBACK_FS, BRIGHT_FS, BLUR_FS, BLOOM_COMBINE_FS, CHROMATIC_FS, CRT_FS, GLITCH_FS })) {
    check(`post:${n.replace('_FS', '').toLowerCase()}`, FULLSCREEN_VS, fs);
  }
  return out;
}
