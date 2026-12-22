/**
 * Parameter schemas for every section of a scene document.
 */
import { CHARSETS } from '../glyph/charsets';
import { DITHER_ALGOS } from '../dither/algorithms';
import { SDF_SHAPES, shapeDef } from '../geometry/sdf-library';
import { SURFACES, surfaceDef } from '../geometry/surfaces';
import { bool, color, enm, grouped, int, num, text, vec3, type ParamDef, type ParamValues } from './params';

// ---------------------------------------------------------------- camera
export const CAMERA_SCHEMA: ParamDef[] = [
  ...grouped('Projection', [
    enm('projection', 'Projection', 'perspective', [['perspective', 'Perspective'], ['ortho', 'Orthographic']]),
    num('fov', 'Field of view', 45, 10, 120, { step: 0.5, unit: '°' }),
    num('orthoSize', 'Ortho height', 3, 0.2, 40, { step: 0.05 }),
    num('far', 'Far plane', 40, 2, 300, { step: 1, hint: 'Depth is stored normalized by this distance.' }),
  ]),
  ...grouped('Orbit', [
    vec3('target', 'Target', [0, 0, 0], -100, 100, { step: 0.01 }),
    num('distance', 'Distance', 4, 0.01, 120, { step: 0.01, log: true }),
    num('yaw', 'Yaw', 30, -360, 360, { step: 0.1, unit: '°' }),
    num('pitch', 'Pitch', 15, -89, 89, { step: 0.1, unit: '°' }),
    num('autoRotate', 'Auto-rotate', 0, -90, 90, { step: 0.5, unit: '°/s' }),
  ]),
];

// ---------------------------------------------------------------- lighting
export const LIGHTING_SCHEMA: ParamDef[] = [
  ...grouped('Key light', [
    num('azimuth', 'Azimuth', 40, -180, 180, { step: 0.5, unit: '°' }),
    num('elevation', 'Elevation', 35, -30, 90, { step: 0.5, unit: '°' }),
    num('intensity', 'Intensity', 1.2, 0, 4, { step: 0.01 }),
    color('lightColor', 'Color', [1, 0.97, 0.9]),
    num('pointerLight', 'Follow pointer', 0, 0, 1, { step: 0.01, hint: 'Pointer steers the key light.' }),
  ]),
  ...grouped('Shading', [
    num('ambient', 'Ambient', 0.12, 0, 1, { step: 0.01 }),
    num('rim', 'Rim / fresnel', 0.35, 0, 2, { step: 0.01 }),
    num('specular', 'Specular', 0.3, 0, 2, { step: 0.01 }),
    bool('shadows', 'Soft shadows', true),
    num('shadowSoftness', 'Shadow hardness', 12, 1, 64, { step: 0.5 }),
    bool('ao', 'Ambient occlusion', true),
    num('aoStrength', 'AO strength', 1, 0, 2, { step: 0.01 }),
    num('fog', 'Fog density', 0, 0, 1, { step: 0.001 }),
  ]),
];

// ---------------------------------------------------------------- render
export const RENDER_MODES: [string, string][] = [
  ['ascii', 'ASCII'],
  ['braille', 'Braille'],
  ['blocks', 'Blocks'],
  ['halftone', 'Halftone'],
  ['pixel', 'Pixel'],
];

export const PALETTES: Record<string, { label: string; colors: [number, number, number][] | null }> = {
  duotone: { label: 'Duotone (bg → fg)', colors: null },
  source: { label: 'Source RGB', colors: null },
  amber: { label: 'Amber phosphor', colors: [[0.03, 0.02, 0.0], [0.35, 0.18, 0.0], [0.75, 0.45, 0.02], [1.0, 0.8, 0.3]] },
  green: { label: 'P1 green', colors: [[0.0, 0.04, 0.01], [0.04, 0.3, 0.1], [0.2, 0.7, 0.3], [0.7, 1.0, 0.7]] },
  handheld: { label: '4-shade handheld', colors: [[0.06, 0.1, 0.06], [0.19, 0.38, 0.19], [0.55, 0.67, 0.06], [0.61, 0.74, 0.06]] },
  ink: { label: 'Ink & paper', colors: [[0.07, 0.07, 0.08], [0.93, 0.91, 0.86]] },
  ember: { label: 'Ember', colors: [[0.02, 0.01, 0.02], [0.3, 0.03, 0.05], [0.75, 0.2, 0.05], [1.0, 0.62, 0.2], [1.0, 0.95, 0.75]] },
  glacier: { label: 'Glacier', colors: [[0.01, 0.02, 0.05], [0.05, 0.15, 0.3], [0.2, 0.45, 0.65], [0.6, 0.85, 0.95], [0.95, 1.0, 1.0]] },
};

export const RENDER_SCHEMA: ParamDef[] = [
  ...grouped('Output', [
    enm('mode', 'Mode', 'ascii', RENDER_MODES),
    num('cellSize', 'Cell size', 14, 3, 64, { step: 1, unit: 'px', hint: 'Cell height in CSS px (pixel size in Pixel mode).' }),
    num('cellAspect', 'Cell aspect', 0.6, 0.3, 1.2, { step: 0.01 }),
  ]),
  ...grouped('Glyphs', [
    enm('charset', 'Charset', 'classic', Object.entries(CHARSETS).map(([k, v]) => [k, v.label])),
    text('customChars', 'Custom chars', ' .:░▒▓█', 96),
    bool('sortByDensity', 'Sort by ink density', true),
    enm('font', 'Font', 'JetBrains Mono', [['JetBrains Mono', 'JetBrains Mono'], ['IBM Plex Mono', 'IBM Plex Mono'], ['Space Mono', 'Space Mono']]),
    num('glyphWeight', 'Glyph weight', 0, -0.3, 0.3, { step: 0.005 }),
    enm('glyphInterp', 'Level transition', 'step', [['step', 'Step'], ['morph', 'SDF morph']]),
  ]),
  ...grouped('Mapping', [
    enm('mapping', 'Value source', 'luminance', [
      ['luminance', 'Luminance'],
      ['depth', 'Depth'],
      ['facing', 'Normal · view'],
      ['ao', 'Occlusion'],
      ['velocity', 'Velocity'],
      ['hybrid', 'Lum × depth'],
    ]),
    num('exposure', 'Exposure', 1, 0, 4, { step: 0.01 }),
    num('contrast', 'Contrast', 1, 0, 3, { step: 0.01 }),
    num('gamma', 'Gamma', 1, 0.2, 3, { step: 0.01 }),
    num('blackPoint', 'Black point', 0, 0, 0.9, { step: 0.005 }),
    bool('invert', 'Invert', false),
    num('depthRange', 'Depth range', 8, 0.5, 120, { step: 0.1 }),
    num('velocityGain', 'Velocity gain', 4, 0, 40, { step: 0.1 }),
  ]),
  ...grouped('Edges', [
    bool('edges', 'Structural edges', false),
    num('edgeThreshold', 'Threshold', 0.3, 0.01, 1, { step: 0.005 }),
    num('edgeDepth', 'Depth sensitivity', 12, 0, 60, { step: 0.1 }),
    num('edgeNormal', 'Normal sensitivity', 1, 0, 4, { step: 0.01 }),
  ]),
  ...grouped('Color', [
    enm('colorMode', 'Color mode', 'mono', [['mono', 'Mono'], ['source', 'Source'], ['gradient', 'Gradient']]),
    color('fg', 'Foreground', [0.93, 0.9, 0.82]),
    color('colorLow', 'Gradient low', [0.35, 0.2, 0.05]),
    color('bg', 'Background', [0.02, 0.02, 0.025]),
    num('bgFill', 'Cell fill', 0, 0, 1, { step: 0.01 }),
    num('saturation', 'Saturation', 1, 0, 2, { step: 0.01 }),
    num('valueTint', 'Value shading', 0.6, 0, 1, { step: 0.01 }),
  ]),
  ...grouped('Halftone', [
    enm('halftoneShape', 'Shape', 'dot', [['dot', 'Dot'], ['line', 'Line'], ['square', 'Square']]),
    num('halftoneAngle', 'Screen angle', 45, 0, 90, { step: 0.5, unit: '°' }),
    num('halftoneScale', 'Dot scale', 1, 0.2, 1.6, { step: 0.01 }),
  ]),
  ...grouped('Pixel / Braille', [
    enm('palette', 'Palette', 'duotone', Object.entries(PALETTES).map(([k, v]) => [k, v.label])),
    int('levels', 'Levels (duotone/RGB)', 4, 2, 16),
    num('dotSize', 'Braille dot size', 0.72, 0.2, 1, { step: 0.01 }),
  ]),
  ...grouped('Character FX', [
    num('scramble', 'Scramble', 0, 0, 1, { step: 0.005 }),
    num('scrambleRate', 'Scramble rate', 12, 0, 60, { step: 0.5, unit: 'Hz' }),
  ]),
  ...grouped('Raymarch', [
    int('maxSteps', 'Max steps', 160, 16, 400),
    num('stepScale', 'Step relaxation', 0.9, 0.2, 1, { step: 0.01 }),
  ]),
];

// ---------------------------------------------------------------- dither
export const DITHER_SCHEMA: ParamDef[] = [
  enm('algorithm', 'Algorithm', 'bayer4', DITHER_ALGOS.map((a) => [a.id, a.label])),
  num('strength', 'Strength', 1, 0, 2, { step: 0.01 }),
  int('scale', 'Pattern scale', 1, 1, 8),
  bool('temporal', 'Temporal', false, { hint: 'Animate thresholds over time (ordered/procedural).' }),
  num('temporalRate', 'Temporal rate', 30, 1, 60, { step: 1, unit: 'Hz' }),
  num('adaptive', 'Adaptive (edge-aware)', 0, 0, 1, { step: 0.01 }),
  bool('serpentine', 'Serpentine scan', true, { hint: 'Error diffusion only.' }),
  bool('maskBackground', 'Mask background', true, { hint: 'Error diffusion does not bleed into empty space.' }),
];

// ---------------------------------------------------------------- effects
export const EFFECT_SCHEMAS: Record<string, { label: string; params: ParamDef[] }> = {
  feedback: {
    label: 'Feedback / trails',
    params: [
      num('decay', 'Decay', 0.85, 0, 0.99, { step: 0.005 }),
      num('zoom', 'Zoom', 0.003, -0.05, 0.05, { step: 0.0005 }),
      num('rotate', 'Rotate', 0, -5, 5, { step: 0.05, unit: '°' }),
      enm('blend', 'Blend', 'max', [['max', 'Max'], ['mix', 'Mix']]),
    ],
  },
  bloom: {
    label: 'Bloom',
    params: [
      num('threshold', 'Threshold', 0.55, 0, 1, { step: 0.01 }),
      num('intensity', 'Intensity', 0.8, 0, 3, { step: 0.01 }),
      num('radius', 'Radius', 1.5, 0.5, 4, { step: 0.05 }),
    ],
  },
  chromatic: { label: 'Chromatic aberration', params: [num('amount', 'Amount', 0.003, 0, 0.02, { step: 0.0002 })] },
  crt: {
    label: 'CRT',
    params: [
      num('scanlines', 'Scanlines', 0.35, 0, 1, { step: 0.01 }),
      num('curvature', 'Curvature', 0.05, 0, 0.3, { step: 0.005 }),
      num('vignette', 'Vignette', 0.4, 0, 1.5, { step: 0.01 }),
      num('flicker', 'Flicker', 0.02, 0, 0.2, { step: 0.005 }),
      num('noise', 'Noise', 0.04, 0, 0.3, { step: 0.005 }),
    ],
  },
  glitch: {
    label: 'Glitch',
    params: [
      num('amount', 'Amount', 0.3, 0, 1, { step: 0.01 }),
      num('rate', 'Rate', 4, 0, 30, { step: 0.1, unit: 'Hz' }),
      num('block', 'Block size', 12, 2, 96, { step: 1, unit: 'px' }),
    ],
  },
};

// ---------------------------------------------------------------- objects
export const OBJECT_TYPES: [string, string][] = [
  ['sdf', 'SDF solid'],
  ['points', 'Point cloud'],
  ['group', 'Group'],
  ['particles', 'GPU particles'],
  ['creature', 'Creature'],
  ['flock', 'Flock / school'],
  ['automaton', 'Grid simulation (GPU)'],
  ['nbody', 'N-body gravity (GPU)'],
];

// ---------------------------------------------------------------- forces (document v2)
export const FORCES_SCHEMA: ParamDef[] = [
  ...grouped('Gravity & wind', [
    vec3('gravity', 'Gravity (m/s²)', [0, -9.81, 0], -50, 50, { step: 0.01 }),
    vec3('wind', 'Wind (m/s)', [0, 0, 0], -50, 50, { step: 0.01 }),
  ]),
  ...grouped('Currents (curl noise)', [
    num('currentStrength', 'Strength', 0, 0, 10, { step: 0.01, hint: 'Divergence-free fluid velocity shared by particles, creatures and schools.' }),
    num('currentScale', 'Scale (frequency)', 0.4, 0.02, 5, { step: 0.01 }),
    num('currentSpeed', 'Evolution speed', 0.15, 0, 3, { step: 0.01 }),
    vec3('currentBias', 'Drift', [0, 0, 0], -20, 20, { step: 0.01 }),
  ]),
  ...grouped('Simulation', [num('timeScale', 'Time scale', 1, 0, 4, { step: 0.01 })]),
  ...grouped('Audio input', [
    num('audioGain', 'Gain', 1.5, 0, 6, { step: 0.01 }),
    num('audioSmoothing', 'Smoothing', 0.7, 0, 0.98, { step: 0.01 }),
  ]),
];

const TRANSFORM: ParamDef[] = grouped('Transform', [
  vec3('position', 'Position', [0, 0, 0], -100, 100, { step: 0.01 }),
  vec3('rotation', 'Rotation', [0, 0, 0], -360, 360, { step: 0.5 }),
  num('scale', 'Scale', 1, 0.01, 50, { step: 0.01, log: true }),
]);

const MOTION: ParamDef[] = grouped('Motion', [
  vec3('spin', 'Spin', [0, 0, 0], -360, 360, { step: 0.5, hint: 'Degrees per second around local X/Y/Z.' }),
  num('pulse', 'Pulse', 0, 0, 1, { step: 0.005 }),
  num('pulseFreq', 'Pulse freq', 1, 0, 10, { step: 0.01, unit: 'Hz' }),
  num('phase', 'Phase', 0, 0, 1, { step: 0.01 }),
  num('audioPulse', 'Audio pulse', 0, 0, 3, { step: 0.01, hint: 'Scale reacts to the bass band of the audio input.' }),
]);

const SDF_BASE: ParamDef[] = [
  ...grouped('Shape', [
    enm('shape', 'Shape', 'sphere', SDF_SHAPES.map((s) => [s.id, s.label]), { structural: true }),
    enm('op', 'Operator', 'add', [['add', 'Add (union)'], ['subtract', 'Subtract'], ['intersect', 'Intersect']], { structural: true }),
    num('blend', 'Smooth blend', 0, 0, 2, { step: 0.005 }),
  ]),
];

const SDF_TAIL: ParamDef[] = [
  ...grouped('Material', [
    color('color', 'Color', [0.95, 0.75, 0.35]),
    color('color2', 'Color 2', [0.2, 0.35, 0.6]),
    enm('colorMode', 'Color mode', 'solid', [['solid', 'Solid'], ['gradient', 'Gradient (Y)'], ['radial', 'Radial'], ['noise', 'Noise'], ['windows', 'Windows (lit grid)']]),
    num('colorScale', 'Color scale', 1, 0.05, 20, { step: 0.01 }),
    num('emissive', 'Emissive', 0, 0, 3, { step: 0.01 }),
    num('specular', 'Specular', 0.4, 0, 2, { step: 0.01 }),
  ]),
  ...grouped('Deform', [
    num('displace', 'Noise displace', 0, 0, 1, { step: 0.001 }),
    num('displaceFreq', 'Noise freq', 3, 0.1, 20, { step: 0.01 }),
    num('displaceSpeed', 'Noise speed', 0.3, 0, 5, { step: 0.01 }),
    num('twist', 'Twist', 0, -4, 4, { step: 0.01 }),
  ]),
  ...grouped('Modulation', [
    num('modAmp', 'Mod amplitude (1st shape param)', 0, -5, 5, { step: 0.01 }),
    num('modFreq', 'Mod frequency', 0.2, 0, 5, { step: 0.005, unit: 'Hz' }),
  ]),
];

const surfaceParams = (prefix: 'a' | 'b', id: string, group: string): ParamDef[] =>
  surfaceDef(id).params.map((p) => ({ ...p, key: `${prefix}.${p.key}`, group }));

export const POINT_RENDER_MODES: [string, string][] = [
  ['field', 'Field splat (projected)'],
  ['density', 'Density (additive)'],
  ['glyph', 'Native glyphs'],
];

function pointsSchema(values: ParamValues): ParamDef[] {
  const surf = typeof values.surface === 'string' ? values.surface : 'sphere';
  const morphTo = typeof values.morphTo === 'string' ? values.morphTo : 'none';
  return [
    ...grouped('Source', [
      enm('surface', 'Surface', 'sphere', SURFACES.map((s) => [s.id, s.label])),
    ]),
    ...surfaceParams('a', surf, 'Source'),
    ...grouped('Source', [
      enm('sampling', 'Sampling', 'r2', [['r2', 'Low-discrepancy (R2)'], ['lattice', 'Lattice'], ['random', 'Random']]),
      int('count', 'Count', 20000, 16, 2000000, { log: true }),
    ]),
    ...grouped('Morph', [enm('morphTo', 'Morph target', 'none', [['none', 'None'], ...SURFACES.map((s): [string, string] => [s.id, s.label])])]),
    ...(morphTo !== 'none' ? surfaceParams('b', morphTo, 'Morph') : []),
    ...grouped('Morph', [
      num('morph', 'Morph', 0, 0, 1, { step: 0.001 }),
      bool('morphAuto', 'Auto morph', false),
      num('morphSpeed', 'Morph speed', 0.12, 0, 2, { step: 0.005, unit: 'Hz' }),
      num('stagger', 'Stagger', 0.4, 0, 1, { step: 0.01 }),
    ]),
    ...grouped('Rendering', [
      enm('render', 'Render as', 'field', POINT_RENDER_MODES),
      num('size', 'Point size', 0.03, 0.001, 1, { step: 0.001, log: true, hint: 'World units.' }),
      num('minPx', 'Min glyph px', 6, 1, 48, { step: 0.5 }),
      num('brightness', 'Brightness', 1, 0, 6, { step: 0.01 }),
      enm('glyphCharset', 'Glyph charset', 'dense', Object.entries(CHARSETS).filter(([k]) => k !== 'custom').map(([k, v]) => [k, v.label])),
      enm('glyphValue', 'Glyph from', 'lum', [['lum', 'Luminance'], ['depth', 'Depth'], ['random', 'Random'], ['speed', 'Speed']]),
      enm('glyphRotate', 'Glyph rotation', 'none', [['none', 'None'], ['velocity', 'Velocity'], ['spin', 'Spin']]),
      enm('blend', 'Glyph blend', 'max', [['max', 'Max'], ['add', 'Additive'], ['alpha', 'Alpha']]),
    ]),
    ...grouped('Material', [
      color('color', 'Color', [0.95, 0.8, 0.45]),
      color('color2', 'Color 2', [0.25, 0.5, 0.9]),
      enm('colorBy', 'Color by', 'solid', [['solid', 'Solid'], ['depth', 'Depth'], ['random', 'Random'], ['height', 'Height']]),
    ]),
    ...grouped('Deform', [
      num('noiseAmp', 'Noise amplitude', 0, 0, 2, { step: 0.001 }),
      num('noiseFreq', 'Noise frequency', 2, 0.05, 20, { step: 0.01 }),
      num('noiseSpeed', 'Noise speed', 0.4, 0, 5, { step: 0.01 }),
      num('twist', 'Twist', 0, -4, 4, { step: 0.01 }),
    ]),
    ...grouped('Vector field', [
      enm('motionFrom', 'Velocity from', 'motion', [['motion', 'Point motion'], ['flow', 'Scene flow field (currents + wind)']]),
      num('flowGain', 'Flow gain', 1, 0, 20, { step: 0.01, hint: 'Scales the flow used for glyph orientation/speed.' }),
    ]),
    ...grouped('Interaction', [
      num('pointerRadius', 'Pointer radius', 0, 0, 6, { step: 0.01 }),
      num('pointerStrength', 'Pointer strength', 0.6, -3, 3, { step: 0.01, hint: '> 0 repels, < 0 attracts.' }),
    ]),
  ];
}

const POINT_STYLE = (defaults: { render: string; size: number; charset: string; value: string; rotate: string; brightness: number }, renderOptions: [string, string][]) =>
  grouped('Rendering', [
    enm('render', 'Render as', defaults.render, renderOptions),
    num('size', 'Point size', defaults.size, 0.001, 1, { step: 0.001, log: true, hint: 'World units.' }),
    num('minPx', 'Min glyph px', 6, 1, 48, { step: 0.5 }),
    num('brightness', 'Brightness', defaults.brightness, 0, 8, { step: 0.01 }),
    enm('glyphCharset', 'Glyph charset', defaults.charset, Object.entries(CHARSETS).filter(([k]) => k !== 'custom').map(([k, v]) => [k, v.label])),
    enm('glyphValue', 'Glyph from', defaults.value, [['lum', 'Luminance'], ['depth', 'Depth'], ['random', 'Random'], ['speed', 'Speed'], ['life', 'Life']]),
    enm('glyphRotate', 'Glyph rotation', defaults.rotate, [['none', 'None'], ['velocity', 'Velocity'], ['spin', 'Spin']]),
    enm('blend', 'Glyph blend', 'max', [['max', 'Max'], ['add', 'Additive'], ['alpha', 'Alpha']]),
  ]);

const BEHAVIOUR = grouped('Behaviour', [
  enm('control', 'Control', 'wander', [['wander', 'Autonomous (wander)'], ['seekPointer', 'Follow pointer'], ['fleePointer', 'Flee pointer'], ['keyboard', 'Keyboard (WASD / arrows)']]),
  num('speed', 'Speed', 1, 0, 6, { step: 0.01 }),
  num('turnRate', 'Turn rate', 1, 0.05, 5, { step: 0.01 }),
  num('roam', 'Roam radius', 6, 0.5, 60, { step: 0.1 }),
  num('audioReact', 'Audio reaction', 0, 0, 4, { step: 0.01 }),
]);

const c = (key: string, label: string, def: number, min: number, max: number, step = 0.01) => num(`c.${key}`, label, def, min, max, { step, group: 'Anatomy' });
const ci = (key: string, label: string, def: number, min: number, max: number) => int(`c.${key}`, label, def, min, max, { group: 'Anatomy' });

export const SPECIES_PARAMS: Record<string, ParamDef[]> = {
  jellyfish: [
    c('bellRadius', 'Bell radius', 0.8, 0.1, 4), c('bellHeight', 'Bell height', 0.6, 0.1, 3), c('pulseRate', 'Pulse rate (Hz)', 0.6, 0.05, 3),
    c('contraction', 'Contraction', 0.3, 0, 0.7), c('stiffness', 'Bell stiffness', 0.6, 0, 1), ci('tentacles', 'Tentacles', 10, 0, 24),
    ci('tentacleSegments', 'Tentacle segments', 14, 4, 24), c('tentacleLength', 'Tentacle length', 2.6, 0.2, 10), ci('oralArms', 'Oral arms', 4, 0, 8),
  ],
  spider: [
    c('size', 'Body size', 1, 0.2, 4), c('legLength', 'Leg length', 1.4, 0.3, 4), c('bodyHeight', 'Body height', 0.55, 0.1, 2),
    c('stepHeight', 'Step height', 0.25, 0, 1), c('stepDuration', 'Step duration (s)', 0.18, 0.05, 1), c('stepThreshold', 'Step threshold', 0.45, 0.05, 2),
  ],
  snake: [
    ci('segments', 'Segments', 48, 8, 160), c('length', 'Length', 7, 1, 40), c('radius', 'Radius', 0.18, 0.02, 1.5),
    c('taper', 'Taper', 0.8, 0, 1), c('waveAmp', 'Undulation amplitude', 0.6, 0, 1.5), c('waveFreq', 'Undulation frequency', 1.2, 0, 5),
  ],
  alien: [
    ci('variant', 'Anatomy variant', 0, 0, 9999), ci('limbs', 'Limbs', 6, 2, 14), ci('branching', 'Branching depth', 1, 0, 1),
    ci('limbSegments', 'Limb segments', 8, 3, 16), c('limbLength', 'Limb length', 1.6, 0.2, 6), c('coreRadius', 'Core radius', 0.6, 0.1, 3),
    c('growthRate', 'Growth cycle (Hz)', 0.08, 0, 1), c('pulse', 'Pulsation', 0.35, 0, 1),
  ],
  pendulum: [
    c('length1', 'Rod 1 length (m)', 1.2, 0.1, 5), c('length2', 'Rod 2 length (m)', 1, 0.1, 5), c('mass1', 'Mass 1 (kg)', 1, 0.05, 20), c('mass2', 'Mass 2 (kg)', 1, 0.05, 20),
    c('angle1', 'Initial angle 1 (°)', 120, -180, 180, 0.5), c('angle2', 'Initial angle 2 (°)', -20, -180, 180, 0.5), c('damping', 'Damping (1/s)', 0, 0, 2, 0.001),
  ],
  robotArm: [c('reach', 'Reach', 2.4, 0.5, 8)],
  tree: [
    ci('trees', 'Trees', 7, 1, 24), ci('iterations', 'L-system iterations', 3, 1, 4), c('branchAngle', 'Branch angle (°)', 26, 5, 60, 0.5),
    c('height', 'Height ×', 1, 0.2, 4), c('sway', 'Wind sway', 0.4, 0, 3),
  ],
  network: [ci('layers', 'Layers', 5, 2, 8), ci('width', 'Neurons per layer', 6, 2, 10), c('density', 'Connection density', 0.55, 0.05, 1), c('rate', 'Pulse rate', 1.2, 0, 6)],
};

function creatureSchema(values: ParamValues): ParamDef[] {
  const species = typeof values.species === 'string' && values.species in SPECIES_PARAMS ? values.species : 'jellyfish';
  return [
    ...grouped('Creature', [
      enm('species', 'Species', 'jellyfish', [
        ['jellyfish', 'Jellyfish'], ['spider', 'Spider'], ['snake', 'Snake'], ['alien', 'Alien organism'],
        ['pendulum', 'Double pendulum (physical)'], ['robotArm', 'Robotic arm (IK)'], ['tree', 'L-system forest'], ['network', 'Neural network'],
      ]),
    ]),
    ...SPECIES_PARAMS[species],
    ...BEHAVIOUR,
    ...grouped('Representation', [
      enm('render', 'Body as', 'solid', [['solid', 'SDF solid (volumetric)'], ['surface', 'Surface points'], ['skeleton', 'Skeleton points']]),
      enm('pointRender', 'Points as', 'glyph', [['field', 'Field splat'], ['density', 'Density'], ['glyph', 'Native glyphs']]),
      int('pointCount', 'Point count', 20000, 500, 400000, { log: true }),
    ]),
    ...POINT_STYLE({ render: 'glyph', size: 0.03, charset: 'dense', value: 'lum', rotate: 'none', brightness: 1 }, [['glyph', 'Native glyphs']]).filter((d) => d.key !== 'render'),
    ...grouped('Material', [
      color('color', 'Color', [1, 0.78, 0.35]),
      color('color2', 'Color 2', [0.35, 0.15, 0.08]),
      enm('colorMode', 'Color mode', 'gradient', [['gradient', 'Along body'], ['solid', 'Solid']]),
      num('emissive', 'Emissive (glow)', 0.6, 0, 4, { step: 0.01 }),
      num('specular', 'Specular', 0.5, 0, 2, { step: 0.01 }),
      num('bodyBlend', 'Smooth blend', 0.08, 0, 1, { step: 0.005 }),
    ]),
  ];
}

function flockSchema(): ParamDef[] {
  return [
    ...grouped('Flock', [
      enm('species', 'Species', 'birds', [['birds', 'Birds'], ['fish', 'Fish']]),
      int('count', 'Count', 600, 8, 6000, { log: true }),
    ]),
    ...grouped('Boids', [
      num('separation', 'Separation', 1.5, 0, 6, { step: 0.01 }),
      num('alignment', 'Alignment', 1, 0, 6, { step: 0.01 }),
      num('cohesion', 'Cohesion', 0.8, 0, 6, { step: 0.01 }),
      num('perception', 'Perception radius', 1, 0.1, 6, { step: 0.01 }),
      num('separationDist', 'Separation distance', 0.35, 0.02, 3, { step: 0.01 }),
      num('maxSpeed', 'Max speed', 4, 0.1, 30, { step: 0.01 }),
      num('maxForce', 'Max steering force', 8, 0.1, 60, { step: 0.1 }),
      num('boundsRadius', 'Bounds radius', 8, 1, 120, { step: 0.1 }),
    ]),
    ...grouped('Formation', [
      enm('formation', 'Formation', 'free', [['free', 'Free'], ['ring', 'Ring'], ['sphere', 'Sphere shell'], ['vee', 'Vee']]),
      bool('formationCycle', 'Cycle formations', false),
      num('cycleSeconds', 'Cycle period', 12, 2, 60, { step: 0.5, unit: 's' }),
      num('formationStrength', 'Formation strength', 1, 0, 5, { step: 0.01 }),
    ]),
    ...grouped('Threats & environment', [
      bool('predator', 'Predator', false),
      num('predatorSpeed', 'Predator speed ×', 1.15, 0.5, 3, { step: 0.01 }),
      bool('pointerThreat', 'Pointer is a threat', true),
      num('fleeRadius', 'Flee radius', 2.5, 0.2, 20, { step: 0.05 }),
      num('currentInfluence', 'Current influence', 0, 0, 4, { step: 0.01 }),
      bool('obstacleAvoid', 'Avoid solids', true),
      num('audioReact', 'Audio reaction', 0, 0, 4, { step: 0.01 }),
    ]),
    ...POINT_STYLE({ render: 'glyph', size: 0.06, charset: 'chevrons', value: 'speed', rotate: 'velocity', brightness: 1.2 }, [['field', 'Field splat'], ['density', 'Density'], ['glyph', 'Native glyphs']]),
    ...grouped('Material', [
      color('color', 'Color', [0.95, 0.92, 0.85]),
      color('color2', 'Color 2 / predator', [1, 0.35, 0.2]),
      enm('colorBy', 'Color by', 'speed', [['solid', 'Solid'], ['depth', 'Depth'], ['random', 'Random'], ['speed', 'Speed']]),
    ]),
  ];
}

function particlesSchema(): ParamDef[] {
  return [
    ...grouped('Emitter', [
      int('count', 'Count', 65536, 256, 1048576, { log: true }),
      enm('emitterShape', 'Shape', 'sphere', [['point', 'Point'], ['sphere', 'Sphere'], ['box', 'Box'], ['disk', 'Disk'], ['ring', 'Ring']]),
      num('emitterSize', 'Size', 0.5, 0, 40, { step: 0.01 }),
      bool('emitting', 'Emitting', true),
      num('lifetime', 'Lifetime', 4, 0.05, 30, { step: 0.01, unit: 's' }),
      num('lifeVariance', 'Lifetime variance', 0.5, 0, 1, { step: 0.01 }),
      num('speed', 'Initial speed', 1, 0, 60, { step: 0.01 }),
      vec3('direction', 'Direction', [0, 1, 0], -1, 1, { step: 0.01 }),
      num('spread', 'Spread', 0.3, 0, 1, { step: 0.005 }),
      num('burst', 'Click burst', 0, 0, 10, { step: 0.1, hint: 'Click in the viewport to burst particles at the pointer.' }),
    ]),
    ...grouped('Forces', [
      num('gravityScale', 'Gravity ×', 0, -3, 3, { step: 0.01 }),
      num('drag', 'Drag (to fluid)', 0.3, 0, 20, { step: 0.01 }),
      num('currents', 'Currents ×', 1, 0, 5, { step: 0.01 }),
      num('turbulence', 'Turbulence', 1, 0, 40, { step: 0.01 }),
      num('turbFreq', 'Turbulence freq', 0.8, 0.02, 10, { step: 0.01 }),
      num('turbSpeed', 'Turbulence speed', 0.3, 0, 5, { step: 0.01 }),
      num('vortex', 'Vortex', 0, -60, 60, { step: 0.1, hint: 'Around the emitter Y axis.' }),
      num('vortexRadius', 'Vortex radius', 3, 0.1, 40, { step: 0.05 }),
      num('attract', 'Attraction', 0, -40, 40, { step: 0.1 }),
      num('pointerForce', 'Pointer force', 0, -80, 80, { step: 0.1, hint: '> 0 repels, < 0 attracts.' }),
      num('pointerRadius', 'Pointer radius', 2, 0.05, 20, { step: 0.05 }),
      num('audioReact', 'Audio reaction', 0, 0, 4, { step: 0.01 }),
    ]),
    ...grouped('Collision', [
      bool('collide', 'Collide with solids', false),
      num('bounce', 'Bounce', 0.4, 0, 1, { step: 0.01 }),
      num('friction', 'Friction', 0.2, 0, 1, { step: 0.01 }),
      bool('killOnHit', 'Die on impact', false),
      num('bounds', 'Kill radius', 0, 0, 400, { step: 0.5, hint: '0 = unbounded.' }),
    ]),
    ...POINT_STYLE({ render: 'density', size: 0.03, charset: 'stipple', value: 'life', rotate: 'none', brightness: 0.3 }, [
      ['field', 'Field splat'],
      ['density', 'Density (additive)'],
      ['glyph', 'Native glyphs'],
      ['streak', 'Velocity streaks'],
    ]),
    ...grouped('Rendering', [num('streak', 'Streak length (s)', 0.05, 0.001, 1, { step: 0.001 })]),
    ...grouped('Material', [
      color('color', 'Color', [1, 0.85, 0.5]),
      color('color2', 'Color 2', [0.3, 0.4, 0.9]),
      enm('colorBy', 'Color by', 'life', [['solid', 'Solid'], ['life', 'Life'], ['speed', 'Speed'], ['random', 'Random'], ['depth', 'Depth']]),
    ]),
  ];
}

const GRID_RULES: [string, string][] = [
  ['life', "Conway's Life (B3/S23)"],
  ['highlife', 'HighLife (B36/S23)'],
  ['daynight', 'Day & Night (B3678/S34678)'],
  ['grayscott', 'Gray–Scott reaction–diffusion'],
  ['crystal', 'Snow crystal (Reiter, hex)'],
  ['physarum', 'Slime mould (Physarum agents)'],
];

function automatonSchema(values: ParamValues): ParamDef[] {
  const rule = typeof values.rule === 'string' ? values.rule : 'life';
  const rp: ParamDef[] =
    rule === 'grayscott'
      ? [num('feed', 'Feed f', 0.037, 0, 0.12, { step: 0.0005 }), num('kill', 'Kill k', 0.06, 0, 0.1, { step: 0.0005 }), num('diffA', 'Diffusion A', 1, 0, 1.5, { step: 0.01 }), num('diffB', 'Diffusion B', 0.5, 0, 1, { step: 0.01 }), int('iterations', 'Iterations / step', 8, 1, 32)]
      : rule === 'crystal'
        ? [num('alpha', 'α diffusion', 1, 0, 3, { step: 0.01 }), num('beta', 'β background vapour', 0.4, 0, 1, { step: 0.005, structural: true }), num('gamma', 'γ addition', 0.001, 0, 0.05, { step: 0.0001 }), int('iterations', 'Iterations / step', 8, 1, 32)]
        : rule === 'physarum'
          ? [int('agents', 'Agents', 65536, 1024, 1048576, { log: true, structural: true }), num('sensorAngle', 'Sensor angle (°)', 22.5, 1, 90, { step: 0.5 }), num('sensorDist', 'Sensor distance (cells)', 9, 1, 40, { step: 0.5 }), num('turn', 'Turn (°)', 25, 1, 90, { step: 0.5 }), num('speed', 'Speed (cells/step)', 1, 0.1, 4, { step: 0.05 }), num('deposit', 'Deposit', 1, 0, 10, { step: 0.05 }), num('decay', 'Decay', 0.92, 0.5, 1, { step: 0.001 }), num('diffuse', 'Diffuse', 0.5, 0, 1, { step: 0.01 })]
          : [num('rate', 'Generations / s', 12, 0.5, 60, { step: 0.5 }), num('density', 'Initial density', 0.25, 0, 1, { step: 0.01, structural: true })];
  return [
    ...grouped('Grid', [enm('rule', 'Rule', 'life', GRID_RULES, { structural: true }), int('resolution', 'Resolution', 192, 32, 1024, { structural: true }), bool('brush', 'Pointer paints (press)', true), num('brushRadius', 'Brush radius', 0.04, 0.005, 0.3, { step: 0.005 })]),
    ...grouped('Rule', rp),
    ...grouped('Display', [num('planeSize', 'Plane size', 8, 0.5, 100, { step: 0.1 }), num('height', 'Height relief', 0.4, 0, 10, { step: 0.01 }), num('cut', 'Hide below value', 0.02, 0, 1, { step: 0.005 })]),
    ...POINT_STYLE({ render: 'field', size: 0.05, charset: 'blocks', value: 'life', rotate: 'none', brightness: 1.2 }, [['field', 'Field splat'], ['density', 'Density'], ['glyph', 'Native glyphs']]),
    ...grouped('Material', [
      color('color', 'Color (high)', [1, 0.85, 0.45]),
      color('color2', 'Color 2 (low)', [0.25, 0.15, 0.4]),
      enm('colorBy', 'Color by', 'life', [['life', 'Value'], ['solid', 'Solid'], ['random', 'Random'], ['depth', 'Depth']]),
    ]),
  ];
}

function nbodySchema(): ParamDef[] {
  return [
    ...grouped('Initial conditions', [
      enm('setup', 'Setup', 'collapse', [['collapse', 'Cold collapse (uniform sphere)'], ['collision', 'Collision of two Plummer spheres'], ['disk', 'Rotating disk + central mass']], { structural: true }),
      int('count', 'Bodies', 2048, 64, 4096, { log: true, structural: true }),
      num('radius', 'Radius', 3, 0.2, 40, { step: 0.05, structural: true }),
      num('mass', 'Total mass', 1, 0.01, 100, { step: 0.01, structural: true }),
      num('velocityScale', 'Velocity scale', 1, 0, 3, { step: 0.01, structural: true }),
    ]),
    ...grouped('Physics', [
      num('G', 'Gravitational constant G', 1, 0, 50, { step: 0.01 }),
      num('softening', 'Softening ε', 0.05, 0.001, 2, { step: 0.001 }),
      num('timeScale', 'Time scale', 1, 0, 10, { step: 0.01 }),
    ]),
    ...POINT_STYLE({ render: 'density', size: 0.03, charset: 'stipple', value: 'speed', rotate: 'none', brightness: 0.5 }, [['field', 'Field splat'], ['density', 'Density (additive)'], ['glyph', 'Native glyphs']]),
    ...grouped('Material', [
      color('color', 'Color (fast)', [1, 0.9, 0.7]),
      color('color2', 'Color 2 (slow)', [0.35, 0.45, 1]),
      enm('colorBy', 'Color by', 'speed', [['speed', 'Speed'], ['solid', 'Solid'], ['random', 'Random'], ['depth', 'Depth']]),
    ]),
  ];
}

/** Full schema of an object; depends on its current type/shape/surface selections. */
export function objectSchema(type: string, values: ParamValues): ParamDef[] {
  if (type === 'automaton') return [...automatonSchema(values), ...TRANSFORM];
  if (type === 'nbody') return [...nbodySchema(), ...TRANSFORM];
  if (type === 'creature') return [...creatureSchema(values), ...TRANSFORM];
  if (type === 'flock') return [...flockSchema(), ...TRANSFORM];
  if (type === 'particles') return [...particlesSchema(), ...TRANSFORM, ...MOTION];
  if (type === 'sdf') {
    const shape = typeof values.shape === 'string' ? values.shape : 'sphere';
    return [...SDF_BASE, ...shapeDef(shape).params, ...TRANSFORM, ...MOTION, ...SDF_TAIL];
  }
  if (type === 'points') return [...pointsSchema(values), ...TRANSFORM, ...MOTION];
  return [...TRANSFORM, ...MOTION];
}

export const LIMITS = {
  maxSdfObjects: 16,
  maxPointObjects: 16,
  maxObjects: 64,
  maxSolidCreatures: 4,
};
