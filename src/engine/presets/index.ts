/**
 * Phase 1 preset library. Every preset is plain data (a SceneDocument) built on the shared
 * engine — no preset has its own rendering code. Open any of them in the editor and every
 * value is editable.
 */
import { createEffect, createObject, validateDocument, type EffectInstance, type SceneDocument, type SceneMeta, type SceneObject } from '../scene/document';
import type { ParamValues } from '../scene/params';
import { emptyAnimation, emptyGraph, type AnimationDoc, type GraphDoc } from '../anim/types';

export interface PresetEntry {
  id: string;
  name: string;
  summary: string;
  nature: SceneMeta['nature'];
  /** Engine features this preset demonstrates. */
  features: string[];
  build(): SceneDocument;
}

interface Spec {
  meta: Partial<SceneMeta> & { name: string };
  seed?: number;
  camera?: ParamValues;
  lighting?: ParamValues;
  render?: ParamValues;
  dither?: ParamValues;
  forces?: ParamValues;
  effects?: EffectInstance[];
  animation?: Partial<AnimationDoc>;
  graph?: Partial<GraphDoc>;
  objects: SceneObject[];
}

/**
 * Builds a preset document. Object ids are made deterministic ("<preset-slug>-<index>") because
 * simulations derive their random streams from the object id: the same preset must replay
 * identically every time it is loaded.
 */
function scene(s: Spec): SceneDocument {
  const slug = s.meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const remap = new Map(s.objects.map((o, i) => [o.id, `${slug}-${i}`]));
  s.objects = s.objects.map((o) => ({ ...o, id: remap.get(o.id)!, parent: o.parent ? remap.get(o.parent) ?? null : null }));
  const fxRemap = new Map((s.effects ?? []).map((e, i) => [e.id, `${slug}-fx${i}`]));
  s.effects = (s.effects ?? []).map((e) => ({ ...e, id: fxRemap.get(e.id)! }));
  // Rewrite sink references ('obj:<id>', 'fx:<id>') inside animation and graph.
  const sink = (k: string) =>
    k.startsWith('obj:') && remap.has(k.slice(4)) ? `obj:${remap.get(k.slice(4))}` : k.startsWith('fx:') && fxRemap.has(k.slice(3)) ? `fx:${fxRemap.get(k.slice(3))}` : k;
  if (s.animation) {
    s.animation = {
      ...s.animation,
      tracks: (s.animation.tracks ?? []).map((t) => ({ ...t, target: sink(t.target) })),
      events: (s.animation.events ?? []).map((e) => ({ ...e, target: sink(e.target) })),
    };
  }
  if (s.graph) {
    s.graph = {
      ...s.graph,
      edges: (s.graph.edges ?? []).map((e) => ({ ...e, to: { ...e.to, node: sink(e.to.node) } })),
      layout: Object.fromEntries(Object.entries(s.graph.layout ?? {}).map(([k, v]) => [sink(k), v])),
      exposed: Object.fromEntries(Object.entries(s.graph.exposed ?? {}).map(([k, v]) => [sink(k), v])),
    };
  }
  const { doc } = validateDocument({
    format: 'glyphos.scene',
    version: 3,
    meta: { description: '', nature: 'artistic', tags: [], ...s.meta },
    seed: s.seed ?? 1,
    camera: s.camera ?? {},
    lighting: s.lighting ?? {},
    render: s.render ?? {},
    dither: s.dither ?? {},
    forces: s.forces ?? {},
    effects: s.effects ?? [],
    animation: { ...emptyAnimation(), ...(s.animation ?? {}) },
    graph: { ...emptyGraph(), ...(s.graph ?? {}) },
    objects: s.objects,
  });
  return doc;
}

const sdf = (name: string, params: ParamValues, parent: string | null = null) => createObject('sdf', name, params, parent);
const pts = (name: string, params: ParamValues, parent: string | null = null) => createObject('points', name, params, parent);
const group = (name: string, params: ParamValues, parent: string | null = null) => createObject('group', name, params, parent);
const creature = (name: string, params: ParamValues) => createObject('creature', name, params);
const flock = (name: string, params: ParamValues) => createObject('flock', name, params);
const particles = (name: string, params: ParamValues) => createObject('particles', name, params);
const grid = (name: string, params: ParamValues) => createObject('automaton', name, params);
const nbody = (name: string, params: ParamValues) => createObject('nbody', name, params);
type K = { t: number; v: number | number[] | boolean; ease?: string };
const track = (target: string, param: string, keys: K[], name = '') => ({
  id: `trk-${target}-${param}`.replace(/[^a-z0-9-]/gi, '-'),
  target,
  param,
  name,
  mode: 'replace' as const,
  weight: 1,
  enabled: true,
  keys: keys.map((k) => ({ t: k.t, v: k.v, ease: k.ease ?? 'easeInOut' })),
});
const node = (id: string, type: string, params: ParamValues = {}) => ({ id, type, params });
const edge = (id: string, from: string, fromPort: string, to: string, toPort: string) => ({ id, from: { node: from, port: fromPort }, to: { node: to, port: toPort } });

// ------------------------------------------------------------------------------------------

function asciiPlanet(): SceneDocument {
  const orbit = group('Moon orbit', { rotation: [14, 0, 0], spin: [0, 24, 0] });
  return scene({
    meta: {
      name: 'ASCII Planet',
      description: 'Ridged-noise planet with oceans, an orbiting moon (scene-graph hierarchy) and a density starfield. Projected rendering through a 70-glyph density-sorted ramp.',
      tags: ['sdf', 'hierarchy', 'projected'],
    },
    seed: 7,
    camera: { distance: 4.4, yaw: 20, pitch: 12, fov: 40, far: 80 },
    lighting: { azimuth: 75, elevation: 15, intensity: 1.25, ambient: 0.04, rim: 0.55, specular: 0.35, shadows: true, ao: true },
    render: { mode: 'ascii', cellSize: 12, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1, valueTint: 0.5, exposure: 1, contrast: 1.15, gamma: 1.05 },
    dither: { algorithm: 'bluenoise', strength: 0.7 },
    effects: [createEffect('bloom', { threshold: 0.6, intensity: 0.45, radius: 1.4 })],
    objects: [
      sdf('Planet', {
        shape: 'planet', 's.radius': 1.2, 's.amp': 0.16, 's.freq': 1.8, 's.sea': 0.46,
        colorMode: 'radial', color: [0.82, 0.68, 0.45], color2: [0.12, 0.32, 0.72], colorScale: 4, spin: [0, 7, 0], specular: 0.5,
      }),
      orbit,
      sdf('Moon', { shape: 'sphere', 's.radius': 0.22, position: [2.4, 0.15, 0], displace: 0.025, displaceFreq: 7, displaceSpeed: 0, color: [0.85, 0.85, 0.88] }, orbit.id),
      pts('Starfield', { surface: 'sphere', 'a.radius': 40, count: 2600, sampling: 'random', render: 'density', size: 0.05, brightness: 1.4, colorBy: 'random', color: [1, 1, 1], color2: [0.6, 0.75, 1] }),
    ],
  });
}

function fractalDimension(): SceneDocument {
  return scene({
    meta: {
      name: 'Fractal Dimension',
      description: 'Power-8 Mandelbulb whose exponent is modulated over time, rendered as Braille dots (2×4 sub-samples per cell) with blue-noise dithering.',
      tags: ['fractal', 'braille', 'modulation'],
    },
    camera: { distance: 3.4, yaw: 30, pitch: 18, fov: 42, autoRotate: 6, far: 20 },
    lighting: { azimuth: 30, elevation: 45, intensity: 1.5, ambient: 0.18, rim: 0.55, shadows: false, ao: true, aoStrength: 1.3 },
    render: { mode: 'braille', cellSize: 11, colorMode: 'gradient', fg: [1, 0.84, 0.4], colorLow: [0.4, 0.13, 0.02], valueTint: 0.35, exposure: 1.35, maxSteps: 220 },
    dither: { algorithm: 'bluenoise', strength: 1 },
    objects: [sdf('Mandelbulb', { shape: 'mandelbulb', 's.power': 8, 's.iter': 7, rotation: [-90, 0, 0], modAmp: 1.6, modFreq: 0.045, color: [0.9, 0.8, 0.6] })],
  });
}

function infiniteTunnel(): SceneDocument {
  return scene({
    meta: {
      name: 'Infinite Tunnel',
      description: 'Interior SDF tunnel scrolling through procedural ribs. Lum×depth mapping, Sobel structural edges as directional glyphs, temporal feedback.',
      tags: ['sdf', 'edges', 'feedback'],
    },
    camera: { distance: 0.05, yaw: 0, pitch: 0, fov: 78, far: 30 },
    lighting: { azimuth: 20, elevation: 70, intensity: 0.7, ambient: 0.9, rim: 1.2, shadows: false, ao: true, aoStrength: 1.4, fog: 0.07 },
    render: {
      mode: 'ascii', cellSize: 13, charset: 'classic', mapping: 'hybrid', depthRange: 24, edges: true, edgeThreshold: 0.4, edgeDepth: 5, edgeNormal: 0.8,
      colorMode: 'gradient', fg: [0.96, 0.9, 0.74], colorLow: [0.1, 0.28, 0.42], exposure: 1.5, contrast: 1.2,
    },
    dither: { algorithm: 'bayer4', strength: 0.9 },
    effects: [createEffect('feedback', { decay: 0.55, zoom: 0.012 }), createEffect('crt', { scanlines: 0.3, curvature: 0.04, vignette: 0.6 })],
    objects: [sdf('Tunnel', { shape: 'tunnel', 's.radius': 1.4, 's.wobble': 0.8, 's.ribs': 2.2, 's.speed': 4, displace: 0.04, displaceFreq: 4, displaceSpeed: 0, color: [0.95, 0.95, 0.95], colorMode: 'noise', color2: [0.45, 0.45, 0.5], colorScale: 1.5, emissive: 0.08 })],
  });
}

function ditheringLandscape(): SceneDocument {
  return scene({
    meta: {
      name: 'Dithering Landscape',
      description: 'fBm/ridged heightfield under a low sun with soft shadows, quantized to a 4-tone amber phosphor palette with a void-and-cluster blue-noise mask.',
      tags: ['terrain', 'pixel', 'palette', 'shadows'],
    },
    seed: 3,
    camera: { target: [0, 0.9, 0], distance: 7.5, yaw: 35, pitch: 11, fov: 50, autoRotate: 2.5, far: 70 },
    lighting: { azimuth: -70, elevation: 13, intensity: 1.9, ambient: 0.07, rim: 0.15, specular: 0.1, shadows: true, shadowSoftness: 14, ao: true, fog: 0.045 },
    render: { mode: 'pixel', cellSize: 4, palette: 'amber', exposure: 1.15, gamma: 0.9, maxSteps: 160, stepScale: 0.85 },
    dither: { algorithm: 'bluenoise', strength: 1 },
    effects: [createEffect('crt', { scanlines: 0.22, curvature: 0.03, vignette: 0.55, flicker: 0.01, noise: 0.02 })],
    objects: [sdf('Terrain', { shape: 'terrain', 's.amp': 1.9, 's.freq': 0.3, 's.ridge': 1, 's.water': 0.32, color: [0.8, 0.78, 0.7], specular: 0.1 })],
  });
}

function organicMetamorphosis(): SceneDocument {
  return scene({
    meta: {
      name: 'Organic Metamorphosis',
      description: 'Native glyph rendering: 14k glyphs with their own 3D position, depth and size morph between a supershape and a torus knot with staggered timing.',
      tags: ['points', 'native-glyphs', 'morph'],
    },
    camera: { distance: 4.6, yaw: 0, pitch: 10, fov: 45, autoRotate: 10, far: 30 },
    lighting: { azimuth: 45, elevation: 35, intensity: 1.2, ambient: 0.2, rim: 0.6 },
    render: { mode: 'ascii', cellSize: 14, bg: [0.015, 0.014, 0.018] },
    effects: [createEffect('bloom', { threshold: 0.5, intensity: 0.5, radius: 1.6 })],
    objects: [
      pts('Morph cloud', {
        surface: 'supershape', 'a.m': 6, 'a.n1': 0.6, 'a.n2': 1, 'a.n3': 1,
        morphTo: 'torusknot', 'b.p': 2, 'b.q': 3, 'b.radius': 1.25, 'b.tube': 0.24,
        morphAuto: true, morphSpeed: 0.07, stagger: 0.6, count: 4500, render: 'glyph', size: 0.07, minPx: 5,
        glyphCharset: 'dense', glyphValue: 'lum', blend: 'max', colorBy: 'depth', color: [1, 0.86, 0.5], color2: [0.45, 0.25, 0.12],
        noiseAmp: 0.05, noiseFreq: 1.5, noiseSpeed: 0.5, scale: 1.3,
      }),
    ],
  });
}

function alienHeart(): SceneDocument {
  const lobe = (name: string, position: [number, number, number], r: number, phase: number) =>
    sdf(name, {
      shape: 'sphere', 's.radius': r, position, blend: 0.28, pulse: 0.09, pulseFreq: 1.15, phase,
      displace: 0.05, displaceFreq: 3, displaceSpeed: 0.6, colorMode: 'noise', color: [0.95, 0.24, 0.2], color2: [1, 0.72, 0.32], colorScale: 2.2, specular: 0.7,
    });
  return scene({
    meta: {
      name: 'Alien Heart',
      description: 'Smooth-union metaballs pulsing out of phase with noise displacement and a twisting vein, printed as a rotated halftone screen.',
      tags: ['metaballs', 'halftone', 'pulse'],
    },
    seed: 11,
    camera: { distance: 4.7, yaw: 10, pitch: 6, fov: 42, autoRotate: 12, far: 20 },
    lighting: { azimuth: 50, elevation: 30, intensity: 1.5, ambient: 0.12, rim: 0.85, specular: 0.6, shadows: false, ao: true },
    render: { mode: 'halftone', cellSize: 9, halftoneAngle: 30, colorMode: 'source', saturation: 1.2, bg: [0.035, 0.012, 0.02], valueTint: 0.15, exposure: 1.2 },
    effects: [createEffect('chromatic', { amount: 0.002 }), createEffect('bloom', { threshold: 0.6, intensity: 0.4 })],
    objects: [
      lobe('Ventricle L', [-0.42, -0.05, 0], 0.55, 0),
      lobe('Ventricle R', [0.42, 0.0, 0.05], 0.5, 0.12),
      lobe('Atrium L', [-0.38, 0.72, -0.1], 0.32, 0.5),
      lobe('Atrium R', [0.4, 0.78, -0.05], 0.3, 0.55),
      lobe('Apex', [0.05, -0.82, 0.05], 0.28, 0.08),
      sdf('Vein', { shape: 'torus', 's.major': 1.05, 's.minor': 0.07, rotation: [70, 0, 20], spin: [0, 0, 40], blend: 0.12, twist: 0.8, color: [1, 0.75, 0.4], emissive: 0.6 }),
    ],
  });
}

function quantumField(): SceneDocument {
  return scene({
    meta: {
      name: 'Quantum Field',
      description: 'A 40k-point lattice displaced by travelling simplex waves. Glyphs encode per-point speed; move the pointer to push the field.',
      tags: ['points', 'lattice', 'interaction'],
    },
    camera: { distance: 6.5, yaw: 20, pitch: 32, fov: 45, autoRotate: 4, far: 40 },
    lighting: { azimuth: 30, elevation: 50, intensity: 1, ambient: 0.4, rim: 0 },
    render: { mode: 'ascii', cellSize: 14, bg: [0.012, 0.016, 0.024] },
    effects: [createEffect('bloom', { threshold: 0.45, intensity: 0.6, radius: 1.3 })],
    objects: [
      pts('Field', {
        surface: 'plane', 'a.size': 9, sampling: 'lattice', count: 40000, render: 'glyph', size: 0.04, minPx: 8,
        glyphCharset: 'math', glyphValue: 'speed', blend: 'max', colorBy: 'height', color: [0.65, 0.92, 1], color2: [0.12, 0.18, 0.45],
        noiseAmp: 0.55, noiseFreq: 0.7, noiseSpeed: 0.7, pointerRadius: 1.6, pointerStrength: 0.9, brightness: 1.7,
      }),
    ],
  });
}

function artificialGalaxy(): SceneDocument {
  const g = group('Galaxy', { rotation: [0, 0, 9], spin: [0, 6, 0] });
  return scene({
    meta: {
      name: 'Artificial Galaxy',
      description: 'Artistic log-spiral star distribution (not an N-body simulation — that is scheduled for Phase 4) accumulated additively into the field buffer.',
      nature: 'artistic',
      tags: ['points', 'density', 'additive'],
    },
    seed: 5,
    camera: { distance: 9.5, yaw: 0, pitch: 34, fov: 45, far: 120 },
    lighting: { ambient: 0.2 },
    render: { mode: 'ascii', cellSize: 11, charset: 'stipple', colorMode: 'source', saturation: 0.85, exposure: 1, gamma: 0.85, valueTint: 0.45 },
    dither: { algorithm: 'bluenoise', strength: 0.8 },
    effects: [createEffect('bloom', { threshold: 0.35, intensity: 0.7, radius: 1.8 })],
    objects: [
      g,
      pts('Arms', { surface: 'galaxy', 'a.arms': 3, 'a.twist': 3.4, 'a.radius': 4, 'a.thick': 0.45, count: 220000, render: 'density', size: 0.03, brightness: 0.013, colorBy: 'random', color: [1, 0.86, 0.62], color2: [0.55, 0.7, 1] }, g.id),
      pts('Core', { surface: 'ball', 'a.radius': 0.55, count: 30000, render: 'density', size: 0.03, brightness: 0.02, color: [1, 0.8, 0.55] }, g.id),
      pts('Background stars', { surface: 'sphere', 'a.radius': 60, count: 2500, sampling: 'random', render: 'density', size: 0.05, brightness: 1.2, colorBy: 'random', color: [1, 1, 1], color2: [0.7, 0.8, 1] }),
    ],
  });
}


// ------------------------------------------------------------------------- Phase 2 presets

function goldenJellyfish(): SceneDocument {
  return scene({
    meta: {
      name: 'Golden Jellyfish',
      description: 'A pulsing jellyfish: spring-driven soft bell, jet propulsion on contraction, Verlet tentacles and oral arms dragged by divergence-free ocean currents, among GPU plankton in the same flow.',
      nature: 'mixed',
      tags: ['creature', 'verlet', 'soft-body', 'currents'],
    },
    seed: 21,
    camera: { target: [0, 0.2, 0], distance: 6.5, yaw: 15, pitch: 8, fov: 45, far: 60 },
    lighting: { azimuth: 30, elevation: 65, intensity: 0.9, ambient: 0.18, rim: 1.1, specular: 0.6, shadows: false, ao: true },
    forces: { currentStrength: 0.55, currentScale: 0.35, currentSpeed: 0.12, gravity: [0, -9.81, 0] },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1.05, valueTint: 0.45, exposure: 1.15, bg: [0.01, 0.02, 0.04] },
    dither: { algorithm: 'bluenoise', strength: 0.6 },
    effects: [createEffect('bloom', { threshold: 0.45, intensity: 0.7, radius: 1.8 })],
    objects: [
      creature('Jellyfish', {
        species: 'jellyfish', render: 'solid', control: 'fleePointer', roam: 2.2, speed: 1, position: [0, 0, 0],
        'c.bellRadius': 0.85, 'c.bellHeight': 0.65, 'c.pulseRate': 0.55, 'c.contraction': 0.32, 'c.tentacles': 12, 'c.tentacleLength': 2.8,
        color: [1, 0.95, 0.7], color2: [1, 0.72, 0.26], colorMode: 'gradient', emissive: 1.2, bodyBlend: 0.1,
      }),
      particles('Plankton', {
        count: 24000, emitterShape: 'box', emitterSize: 6, lifetime: 9, lifeVariance: 0.6, speed: 0.05, drag: 1.5, currents: 1.2, turbulence: 0.15,
        render: 'density', size: 0.03, brightness: 0.05, colorBy: 'random', color: [0.5, 0.95, 1], color2: [1, 0.85, 0.45], collide: true, bounce: 0.2,
      }),
    ],
  });
}

function mechanicalSpider(): SceneDocument {
  return scene({
    meta: {
      name: 'Mechanical Spider',
      description: 'Eight legs solved with analytic two-bone IK, alternating tetrapod gait, feet planted on an analytic hill field, body height and tilt from the foot plane; avoids rocks and flees the pointer.',
      nature: 'mixed',
      tags: ['creature', 'ik', 'locomotion', 'terrain'],
    },
    seed: 4,
    camera: { target: [0, 0.4, 0], distance: 6.5, yaw: 30, pitch: 35, fov: 45, far: 60 },
    lighting: { azimuth: 50, elevation: 40, intensity: 1.4, ambient: 0.05, rim: 0.4, specular: 0.8, shadows: true, shadowSoftness: 10, ao: true },
    render: { mode: 'ascii', cellSize: 12, cellAspect: 0.55, charset: 'classic', edges: true, edgeThreshold: 0.75, edgeDepth: 10, edgeNormal: 0.4, colorMode: 'source', saturation: 0.9, valueTint: 0.5, exposure: 1.1 },
    dither: { algorithm: 'bayer4', strength: 0.8 },
    objects: [
      sdf('Ground', { shape: 'hills', 's.amp': 0.45, 's.freq': 0.55, color: [0.22, 0.2, 0.18], specular: 0.05 }),
      sdf('Rock A', { shape: 'sphere', 's.radius': 0.7, position: [2.6, 0.1, 1.2], displace: 0.08, displaceFreq: 3, displaceSpeed: 0, color: [0.5, 0.48, 0.45] }),
      sdf('Rock B', { shape: 'box', 's.sx': 0.6, 's.sy': 0.5, 's.sz': 0.9, 's.round': 0.12, position: [-2.4, 0.2, -1.6], rotation: [0, 35, 8], color: [0.45, 0.45, 0.47] }),
      creature('Spider', {
        species: 'spider', render: 'solid', control: 'fleePointer', roam: 4.5, speed: 1.1, turnRate: 1.2,
        'c.size': 1, 'c.legLength': 1.4, 'c.stepHeight': 0.28, 'c.stepDuration': 0.16,
        color: [0.85, 0.8, 0.72], color2: [0.35, 0.33, 0.32], colorMode: 'gradient', emissive: 1.2, specular: 1, bodyBlend: 0.03,
      }),
    ],
  });
}

function cosmicSerpent(): SceneDocument {
  return scene({
    meta: {
      name: 'Cosmic Serpent',
      description: 'A 64-segment serpent: the head is steered (it follows your pointer across the dunes) and undulates laterally; the body replays the head path, so the wave propagates tail-wards. Segments collide with the terrain and obstacles.',
      nature: 'mixed',
      tags: ['creature', 'follow-the-leader', 'collision'],
    },
    seed: 9,
    camera: { target: [0, 0, 0], distance: 11, yaw: 0, pitch: 48, fov: 45, far: 80 },
    lighting: { azimuth: -40, elevation: 30, intensity: 1.3, ambient: 0.1, rim: 0.8, specular: 0.7, shadows: true, ao: true },
    render: { mode: 'blocks', cellSize: 9, colorMode: 'source', saturation: 1.1, valueTint: 0.4, exposure: 1.2, bg: [0.01, 0.01, 0.02] },
    dither: { algorithm: 'bluenoise', strength: 1 },
    effects: [createEffect('bloom', { threshold: 0.5, intensity: 0.6 })],
    objects: [
      sdf('Dunes', { shape: 'hills', 's.amp': 0.6, 's.freq': 0.35, color: [0.16, 0.13, 0.12], specular: 0 }),
      sdf('Monolith', { shape: 'box', 's.sx': 0.4, 's.sy': 1.6, 's.sz': 0.4, 's.round': 0.05, position: [3, 0.6, -2], color: [0.3, 0.3, 0.32], emissive: 0.05 }),
      creature('Serpent', {
        species: 'snake', render: 'solid', control: 'seekPointer', roam: 6, speed: 1.1, turnRate: 1.3,
        'c.segments': 64, 'c.length': 8, 'c.radius': 0.22, 'c.taper': 0.85, 'c.waveAmp': 1.0, 'c.waveFreq': 0.55,
        color: [1, 0.78, 0.3], color2: [0.15, 0.75, 0.7], colorMode: 'gradient', emissive: 0.8, specular: 0.9, bodyBlend: 0.06,
      }),
      pts('Stars', { surface: 'sphere', 'a.radius': 60, count: 2000, sampling: 'random', render: 'density', size: 0.05, brightness: 1.2 }),
    ],
  });
}

function flockingBirds(): SceneDocument {
  return scene({
    meta: {
      name: 'Flocking Birds',
      description: '1 200 boids (separation, alignment, cohesion on a spatial hash) cycling between free flight, ring, sphere shell and vee formations. Each bird is a native glyph oriented by its screen-space velocity; the pointer is a threat.',
      nature: 'mixed',
      tags: ['boids', 'formations', 'native-glyphs'],
    },
    seed: 12,
    camera: { target: [0, 1, 0], distance: 16, yaw: 10, pitch: 18, fov: 50, far: 80 },
    render: { mode: 'ascii', cellSize: 14, bg: [0.02, 0.02, 0.03] },
    effects: [createEffect('feedback', { decay: 0.5, zoom: 0 })],
    objects: [
      flock('Birds', {
        species: 'birds', count: 1200, maxSpeed: 5, perception: 1.1, separationDist: 0.4, boundsRadius: 9, position: [0, 1, 0],
        formation: 'free', formationCycle: true, cycleSeconds: 10, formationStrength: 1.2, pointerThreat: true, fleeRadius: 3,
        render: 'glyph', size: 0.09, minPx: 9, glyphCharset: 'chevrons', glyphValue: 'speed', glyphRotate: 'velocity', brightness: 1.3,
        colorBy: 'depth', color: [0.95, 0.92, 0.85], color2: [0.45, 0.42, 0.4],
      }),
    ],
  });
}

function deepSeaEcosystem(): SceneDocument {
  const jelly = (name: string, position: [number, number, number], scale: number, variant: number, render: string, hue: [number, number, number]) =>
    creature(name, {
      species: 'jellyfish', render, pointRender: 'glyph', pointCount: 9000, size: 0.035, minPx: 5, glyphCharset: 'stipple',
      control: 'wander', roam: 3, position, scale, 'c.variant': variant, 'c.tentacles': 9, 'c.pulseRate': 0.45 + variant * 0.07,
      color: hue, color2: [0.2, 0.3, 0.8], colorMode: 'gradient', emissive: 1.1, bodyBlend: 0.1,
    });
  return scene({
    meta: {
      name: 'Deep Sea Ecosystem',
      description: 'Three jellyfish (two volumetric, one as glyph points of the same simulation), a 700-fish school fleeing a predator and the pointer, and plankton — all advected by one shared curl-noise current over a lit seabed.',
      nature: 'mixed',
      tags: ['ecosystem', 'boids', 'creatures', 'particles'],
    },
    seed: 33,
    camera: { target: [0, 0.5, 0], distance: 13, yaw: 25, pitch: 12, fov: 50, far: 70 },
    lighting: { azimuth: 10, elevation: 75, intensity: 0.9, ambient: 0.2, rim: 0.9, specular: 0.5, shadows: true, ao: true, fog: 0.06 },
    forces: { currentStrength: 0.7, currentScale: 0.25, currentSpeed: 0.1, currentBias: [0.15, 0, 0] },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1, valueTint: 0.5, exposure: 1.2, bg: [0.005, 0.015, 0.03] },
    dither: { algorithm: 'bluenoise', strength: 0.6 },
    effects: [createEffect('bloom', { threshold: 0.45, intensity: 0.6, radius: 1.6 })],
    objects: [
      sdf('Seabed', { shape: 'hills', 's.amp': 0.7, 's.freq': 0.3, position: [0, -3.2, 0], color: [0.25, 0.32, 0.38], specular: 0 }),
      jelly('Jelly A', [-3, 1.2, 0], 1, 1, 'solid', [1, 0.75, 0.4]),
      jelly('Jelly B', [3.2, 0.4, -1.5], 0.7, 2, 'solid', [0.95, 0.5, 0.75]),
      jelly('Jelly C', [0.5, 2.2, -3], 0.8, 3, 'surface', [0.5, 0.9, 1]),
      flock('School', {
        species: 'fish', count: 700, maxSpeed: 3.2, perception: 0.9, separationDist: 0.3, cohesion: 1.1, boundsRadius: 6, position: [0, -0.5, 1],
        predator: true, predatorSpeed: 1.1, pointerThreat: true, fleeRadius: 2.2, currentInfluence: 0.8, obstacleAvoid: true,
        render: 'glyph', size: 0.07, minPx: 7, glyphCharset: 'chevrons', glyphValue: 'speed', glyphRotate: 'velocity', brightness: 1.2,
        colorBy: 'speed', color: [0.75, 0.95, 1], color2: [1, 0.35, 0.25],
      }),
      particles('Marine snow', {
        count: 30000, emitterShape: 'box', emitterSize: 9, lifetime: 12, speed: 0.02, gravityScale: 0.01, drag: 1.2, currents: 1, turbulence: 0.1,
        render: 'density', size: 0.03, brightness: 0.05, colorBy: 'random', color: [0.8, 0.95, 1], color2: [0.5, 0.7, 1], collide: true, bounce: 0,
      }),
    ],
  });
}

function artificialOrganism(): SceneDocument {
  return scene({
    meta: {
      name: 'Artificial Organism',
      description: 'Anatomy generated from a seed: branching limbs driven by forward kinematics with travelling waves, a pulsing morphing core, growth cycles — and the limb closest to your pointer reaches for it with FABRIK inverse kinematics.',
      nature: 'artistic',
      tags: ['creature', 'fk', 'fabrik', 'procedural-anatomy'],
    },
    seed: 77,
    camera: { target: [0, 0, 0], distance: 7.5, yaw: 0, pitch: 12, fov: 45, autoRotate: 5, far: 40 },
    lighting: { azimuth: 40, elevation: 35, intensity: 1.3, ambient: 0.15, rim: 1, specular: 0.8, shadows: false, ao: true },
    render: { mode: 'ascii', cellSize: 12, cellAspect: 0.55, charset: 'circles', colorMode: 'source', saturation: 1.15, valueTint: 0.45, exposure: 1.2, bg: [0.015, 0.012, 0.01] },
    dither: { algorithm: 'bluenoise', strength: 0.7 },
    effects: [createEffect('bloom', { threshold: 0.5, intensity: 0.5 }), createEffect('chromatic', { amount: 0.0015 })],
    objects: [
      creature('Organism', {
        species: 'alien', render: 'solid', control: 'wander', roam: 1, speed: 0.4,
        'c.variant': 42, 'c.limbs': 7, 'c.branching': 1, 'c.limbSegments': 9, 'c.limbLength': 1.8, 'c.coreRadius': 0.6, 'c.growthRate': 0.07, 'c.pulse': 0.4,
        color: [0.55, 0.95, 0.6], color2: [0.95, 0.75, 0.3], colorMode: 'gradient', emissive: 1.4, specular: 0.8, bodyBlend: 0.22,
      }),
      particles('Spores', {
        count: 12000, emitterShape: 'sphere', emitterSize: 0.8, lifetime: 5, speed: 0.6, spread: 1, drag: 0.6, turbulence: 0.8, turbFreq: 0.6,
        render: 'glyph', size: 0.05, minPx: 5, glyphCharset: 'geometric', glyphValue: 'life', brightness: 1, colorBy: 'life', color: [0.95, 0.85, 0.5], color2: [0.4, 0.9, 0.6],
        pointerForce: 6, pointerRadius: 1.5,
      }),
    ],
  });
}

function digitalTornado(): SceneDocument {
  return scene({
    meta: {
      name: 'Digital Tornado',
      description: '262 144 GPU particles lifted from a ground disk into a vortex with radial inflow and curl-noise turbulence, colliding with the ground SDF. Artistic vortex model — not a fluid solver.',
      nature: 'artistic',
      tags: ['particles', 'vortex', 'gpu', 'collision'],
    },
    seed: 5,
    camera: { target: [0, 3, 0], distance: 14, yaw: 20, pitch: 10, fov: 50, far: 80 },
    lighting: { azimuth: 30, elevation: 40, intensity: 1, ambient: 0.25, shadows: false },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'classic', colorMode: 'source', saturation: 0.7, exposure: 1, gamma: 0.85, bg: [0.02, 0.02, 0.025] },
    dither: { algorithm: 'bayer8', strength: 0.7 },
    effects: [createEffect('feedback', { decay: 0.45, zoom: 0 }), createEffect('bloom', { threshold: 0.5, intensity: 0.5 })],
    objects: [
      sdf('Ground', { shape: 'plane', 's.height': 0, color: [0.4, 0.38, 0.35], specular: 0 }),
      particles('Vortex', {
        count: 262144, emitterShape: 'disk', emitterSize: 1.6, position: [0, 0.05, 0], lifetime: 6, lifeVariance: 0.5, speed: 3.5, direction: [0, 1, 0], spread: 0.1,
        gravityScale: 0.05, drag: 0.25, vortex: 20, vortexRadius: 2.2, turbulence: 1.5, turbFreq: 0.5, turbSpeed: 0.6, attract: 0,
        collide: true, bounce: 0.3, friction: 0.4, bounds: 40, pointerForce: 30, pointerRadius: 2.5, burst: 3,
        render: 'density', size: 0.03, brightness: 0.02, colorBy: 'speed', color: [1, 0.85, 0.55], color2: [0.35, 0.4, 0.5],
      }),
    ],
  });
}

function digitalRainstorm(): SceneDocument {
  return scene({
    meta: {
      name: 'Digital Rainstorm',
      description: 'Raindrops rendered as velocity streaks, pushed by wind, colliding with the terrain and rooftops (SDF collision on the GPU) and dying on impact.',
      nature: 'mixed',
      tags: ['particles', 'streaks', 'collision', 'wind'],
    },
    seed: 14,
    camera: { target: [0, 1.5, 0], distance: 12, yaw: 25, pitch: 14, fov: 50, far: 80 },
    lighting: { azimuth: -30, elevation: 55, intensity: 0.9, ambient: 0.22, rim: 0.4, shadows: true, ao: true, fog: 0.05 },
    forces: { wind: [2.5, 0, 0.8] },
    render: { mode: 'ascii', cellSize: 12, cellAspect: 0.55, charset: 'rain', edges: true, edgeThreshold: 0.4, edgeDepth: 6, colorMode: 'gradient', fg: [0.75, 0.9, 1], colorLow: [0.1, 0.15, 0.25], exposure: 1.3, bg: [0.01, 0.015, 0.025] },
    dither: { algorithm: 'bayer4', strength: 0.6 },
    effects: [createEffect('crt', { scanlines: 0.25, vignette: 0.6, curvature: 0.02, noise: 0.03 })],
    objects: [
      sdf('Ground', { shape: 'hills', 's.amp': 0.25, 's.freq': 0.4, color: [0.5, 0.5, 0.55], specular: 0.6 }),
      sdf('Tower', { shape: 'box', 's.sx': 0.9, 's.sy': 2.2, 's.sz': 0.9, 's.round': 0.04, position: [-1.5, 2, -1], color: [0.6, 0.6, 0.65] }),
      sdf('Block', { shape: 'box', 's.sx': 1.4, 's.sy': 1, 's.sz': 0.9, 's.round': 0.04, position: [1.8, 0.9, 0.5], rotation: [0, 20, 0], color: [0.55, 0.55, 0.6] }),
      particles('Rain', {
        count: 3000, emitterShape: 'box', emitterSize: 7, position: [0, 12, 0], lifetime: 2.2, lifeVariance: 0.3, speed: 14, direction: [0, -1, 0], spread: 0.02,
        gravityScale: 1, drag: 0.08, turbulence: 0, collide: true, killOnHit: true, bounce: 0.1, bounds: 30,
        render: 'streak', streak: 0.035, size: 0.03, brightness: 0.5, colorBy: 'solid', color: [0.8, 0.92, 1],
      }),
    ],
  });
}

function flowField(): SceneDocument {
  return scene({
    meta: {
      name: 'Flow Field',
      description: 'The scene current (divergence-free curl noise) made visible: a lattice of native glyphs, each oriented along the local flow and chosen by its speed, with GPU tracer particles advected by the very same field.',
      nature: 'mixed',
      tags: ['vector-field', 'curl-noise', 'native-glyphs'],
    },
    seed: 8,
    camera: { target: [0, 0, 0], distance: 9, yaw: 0, pitch: 55, fov: 45, autoRotate: 3, far: 60 },
    forces: { currentStrength: 1.2, currentScale: 0.35, currentSpeed: 0.08 },
    render: { mode: 'ascii', cellSize: 13, bg: [0.015, 0.015, 0.02] },
    effects: [createEffect('bloom', { threshold: 0.5, intensity: 0.4 })],
    objects: [
      pts('Field lattice', {
        surface: 'plane', 'a.size': 10, sampling: 'lattice', count: 3600, render: 'glyph', size: 0.07, minPx: 9,
        motionFrom: 'flow', flowGain: 1, glyphCharset: 'chevrons', glyphValue: 'speed', glyphRotate: 'velocity', blend: 'max',
        colorBy: 'solid', color: [0.85, 0.8, 0.7], brightness: 0.9,
      }),
      particles('Tracers', {
        count: 8000, emitterShape: 'box', emitterSize: 5, lifetime: 5, lifeVariance: 0.5, speed: 0, drag: 3, currents: 1, turbulence: 0,
        render: 'glyph', size: 0.05, minPx: 6, glyphCharset: 'dense', glyphValue: 'life', glyphRotate: 'velocity', brightness: 1.2,
        colorBy: 'life', color: [1, 0.78, 0.3], color2: [0.5, 0.3, 0.1], scale: 1, position: [0, 0, 0],
      }),
    ],
  });
}

// ------------------------------------------------------------------------- Phase 3 presets

const TOP = { pitch: 82, yaw: 0, fov: 40 };

function reactionDiffusion(): SceneDocument {
  return scene({
    meta: { name: 'Reaction Diffusion', description: 'Gray–Scott reaction–diffusion on a 384² GPU grid (feed 0.0545, kill 0.062: coral growth), 8 explicit iterations per step, raised into a relief and printed as glyphs. Press on the plane to inject chemical B.', nature: 'physical', tags: ['gray-scott', 'gpu-grid'] },
    seed: 41,
    camera: { ...TOP, distance: 11 },
    lighting: { azimuth: 30, elevation: 50, intensity: 1.2, ambient: 0.2, shadows: false, ao: false },
    render: { mode: 'ascii', cellSize: 10, cellAspect: 0.55, charset: 'dense', colorMode: 'gradient', fg: [1, 0.86, 0.5], colorLow: [0.12, 0.2, 0.35], exposure: 1.1, bg: [0.01, 0.012, 0.02] },
    objects: [grid('Gray–Scott', { rule: 'grayscott', resolution: 384, feed: 0.0545, kill: 0.062, iterations: 10, planeSize: 10, height: 0.3, cut: 0.05, render: 'field', size: 0.04, brightness: 1.3, colorBy: 'life' })],
  });
}

function cellularLife(): SceneDocument {
  return scene({
    meta: { name: 'Cellular Life', description: "Conway's Game of Life (B3/S23) on a toroidal 160² GPU grid at 12 generations/s; dying cells leave a fading trace. Press on the grid to seed new life.", nature: 'physical', tags: ['cellular-automata', 'life'] },
    seed: 3,
    camera: { ...TOP, distance: 12, projection: 'ortho', orthoSize: 10.5 },
    render: { mode: 'blocks', cellSize: 8, colorMode: 'source', saturation: 1, valueTint: 0.2, bg: [0.01, 0.01, 0.012] },
    lighting: { ambient: 0.4, shadows: false, ao: false },
    objects: [grid('Life', { rule: 'life', resolution: 160, rate: 12, density: 0.22, planeSize: 10, height: 0, cut: 0.05, render: 'field', size: 0.07, colorBy: 'life', color: [0.95, 0.95, 0.85], color2: [0.25, 0.35, 0.6] })],
  });
}

function slimeMold(): SceneDocument {
  return scene({
    meta: { name: 'Slime Mold', description: '131 072 Physarum agents sense, turn and move on a diffusing, decaying trail map (Jones 2010 model) on the GPU, self-organising into transport networks. Press to drop food (trail) under the pointer.', nature: 'mixed', tags: ['physarum', 'agents', 'gpu-grid'] },
    seed: 17,
    camera: { ...TOP, distance: 11, projection: 'ortho', orthoSize: 10 },
    render: { mode: 'ascii', cellSize: 9, cellAspect: 0.55, charset: 'stipple', colorMode: 'gradient', fg: [1, 0.9, 0.55], colorLow: [0.4, 0.2, 0.05], exposure: 1.2, bg: [0.012, 0.01, 0.008] },
    lighting: { ambient: 0.5, shadows: false, ao: false },
    objects: [grid('Physarum', { rule: 'physarum', resolution: 384, agents: 131072, sensorAngle: 30, sensorDist: 9, turn: 30, speed: 1, deposit: 1, decay: 0.9, diffuse: 0.5, planeSize: 10, height: 0, cut: 0.03, render: 'field', size: 0.035, colorBy: 'life' })],
  });
}

function crystalGrowth(): SceneDocument {
  return scene({
    meta: { name: 'Crystal Growth', description: "Reiter's cellular model of snow crystals on a hexagonal 256² grid (α = 1, β = 0.4, γ = 0.001): vapour diffuses, receptive cells accrete, and dendritic six-fold arms emerge.", nature: 'physical', tags: ['reiter', 'hexagonal', 'gpu-grid'] },
    seed: 2,
    camera: { ...TOP, distance: 11, projection: 'ortho', orthoSize: 9.5 },
    render: { mode: 'braille', cellSize: 10, colorMode: 'gradient', fg: [0.85, 0.95, 1], colorLow: [0.2, 0.35, 0.6], exposure: 1.2, bg: [0.01, 0.015, 0.03] },
    lighting: { ambient: 0.5, shadows: false, ao: false },
    effects: [createEffect('bloom', { threshold: 0.6, intensity: 0.4 })],
    objects: [grid('Snow crystal', { rule: 'crystal', resolution: 256, alpha: 1, beta: 0.4, gamma: 0.001, iterations: 12, planeSize: 10, height: 0.15, cut: 0.32, render: 'field', size: 0.05, colorBy: 'life' })],
  });
}

function gravitationalCollapse(): SceneDocument {
  return scene({
    meta: { name: 'Gravitational Collapse', description: 'Cold collapse of a uniform sphere of 2 048 bodies under Newtonian gravity (direct summation, Plummer softening, symplectic Euler). Free-fall time ≈ 5.8 s in these units; the sphere collapses, bounces and virialises.', nature: 'physical', tags: ['n-body', 'gravity'] },
    seed: 9,
    camera: { distance: 11, pitch: 15, yaw: 20, fov: 45, autoRotate: 4, far: 80 },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'stipple', colorMode: 'source', exposure: 1, gamma: 0.8, bg: [0.008, 0.008, 0.012] },
    dither: { algorithm: 'bluenoise', strength: 0.7 },
    effects: [createEffect('bloom', { threshold: 0.35, intensity: 0.6, radius: 1.6 })],
    animation: { duration: 20, loop: 'once' },
    objects: [nbody('Sphere', { setup: 'collapse', count: 2048, radius: 3, mass: 1, G: 1, softening: 0.06, render: 'density', size: 0.03, brightness: 0.35, colorBy: 'speed' })],
  });
}

function cosmicCollision(): SceneDocument {
  return scene({
    meta: { name: 'Cosmic Collision', description: 'Two Plummer star clusters on a collision course (2 048 bodies, direct-summation gravity). Tidal tails and a merged core form; units are arbitrary.', nature: 'physical', tags: ['n-body', 'collision'] },
    seed: 23,
    camera: { distance: 16, pitch: 40, yaw: 10, fov: 45, far: 120 },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'stipple', colorMode: 'source', exposure: 1, gamma: 0.8, bg: [0.006, 0.006, 0.01] },
    dither: { algorithm: 'bluenoise', strength: 0.7 },
    effects: [createEffect('bloom', { threshold: 0.35, intensity: 0.6 }), createEffect('feedback', { decay: 0.35, zoom: 0 })],
    objects: [nbody('Clusters', { setup: 'collision', count: 2048, radius: 3, mass: 1.5, G: 1, softening: 0.08, render: 'density', size: 0.03, brightness: 0.3, colorBy: 'speed', color: [1, 0.85, 0.6], color2: [0.4, 0.55, 1] })],
  });
}

function chaoticPendulum(): SceneDocument {
  const pend = (name: string, x: number, a2: number, col: [number, number, number]) =>
    creature(name, { species: 'pendulum', render: 'solid', position: [x, 1.4, 0], 'c.angle1': 125, 'c.angle2': a2, 'c.length1': 1.1, 'c.length2': 1, color: col, color2: [0.6, 0.6, 0.62], colorMode: 'gradient', emissive: 1.5, bodyBlend: 0 });
  return scene({
    meta: { name: 'Chaotic Pendulum', description: 'Three double pendulums whose initial angles differ by 0.05°: Lagrangian equations integrated with RK4 at 120 Hz. Their paths agree for a few seconds, then diverge — sensitive dependence on initial conditions. Energy drift is below 0.1 % over 30 s (tested).', nature: 'physical', tags: ['chaos', 'rk4', 'mechanics'] },
    camera: { target: [0, 0.6, 0], distance: 7, pitch: 0, yaw: 0, fov: 40, projection: 'ortho', orthoSize: 6.5 },
    lighting: { azimuth: 20, elevation: 40, intensity: 1, ambient: 0.3, shadows: false },
    render: { mode: 'ascii', cellSize: 10, cellAspect: 0.55, charset: 'classic', colorMode: 'source', saturation: 1.2, exposure: 1.2, bg: [0.01, 0.01, 0.012] },
    effects: [createEffect('feedback', { decay: 0.93, zoom: 0, blend: 'max' })],
    objects: [pend('Pendulum A', 0, -20, [1, 0.8, 0.3]), pend('Pendulum B', 0, -20.05, [0.4, 0.85, 1]), pend('Pendulum C', 0, -20.1, [1, 0.4, 0.5])],
  });
}

function roboticArm(): SceneDocument {
  return scene({
    meta: { name: 'Robotic Arm', description: 'A turntable arm whose three links are solved with FABRIK every frame; a critically damped servo spring drives the target. It follows your pointer across the floor and closes the gripper when it arrives.', nature: 'mixed', tags: ['ik', 'fabrik', 'mechanism'] },
    camera: { target: [0, 1, 0], distance: 7.5, pitch: 22, yaw: 35, fov: 45 },
    lighting: { azimuth: 40, elevation: 45, intensity: 1.4, ambient: 0.1, specular: 0.9, shadows: true, ao: true },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'classic', edges: true, edgeThreshold: 0.6, edgeDepth: 10, edgeNormal: 0.6, colorMode: 'source', saturation: 0.8, exposure: 1.1 },
    dither: { algorithm: 'bayer4', strength: 0.6 },
    objects: [
      sdf('Floor', { shape: 'plane', 's.height': 0, color: [0.2, 0.2, 0.22] }),
      sdf('Crate', { shape: 'box', 's.sx': 0.4, 's.sy': 0.4, 's.sz': 0.4, 's.round': 0.04, position: [1.8, 0.4, 0.6], color: [0.7, 0.55, 0.3] }),
      creature('Arm', { species: 'robotArm', render: 'solid', control: 'seekPointer', roam: 2, speed: 1, 'c.reach': 2.6, color: [1, 0.75, 0.2], color2: [0.25, 0.25, 0.27], colorMode: 'gradient', emissive: 0.4, specular: 1.2, bodyBlend: 0.02 }),
    ],
  });
}

function proceduralForest(): SceneDocument {
  return scene({
    meta: { name: 'Procedural Forest', description: 'Nine trees grown from a stochastic bracketed L-system (turtle with pitch, yaw and roll), planted on analytic hills; branches sway with forward kinematics, more at higher branching depth.', nature: 'artistic', tags: ['l-system', 'fk'] },
    seed: 12,
    camera: { target: [0, 1.6, 0], distance: 10, pitch: 10, yaw: 25, fov: 50, autoRotate: 3, far: 60 },
    lighting: { azimuth: -40, elevation: 35, intensity: 1.3, ambient: 0.12, shadows: true, ao: true, fog: 0.05 },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1, exposure: 1.15 },
    dither: { algorithm: 'bluenoise', strength: 0.6 },
    objects: [
      sdf('Ground', { shape: 'hills', 's.amp': 0.35, 's.freq': 0.4, color: [0.25, 0.3, 0.18] }),
      creature('Forest', { species: 'tree', render: 'solid', roam: 4.5, 'c.trees': 9, 'c.iterations': 3, 'c.branchAngle': 24, 'c.height': 1.3, 'c.sway': 0.6, color: [0.45, 0.75, 0.3], color2: [0.35, 0.22, 0.12], colorMode: 'gradient', emissive: 0.1, specular: 0.1, bodyBlend: 0.03 }),
    ],
  });
}

function neuralNetwork(): SceneDocument {
  const net = creature('Network', { species: 'network', render: 'solid', 'c.layers': 5, 'c.width': 7, 'c.density': 0.5, 'c.rate': 1.4, color: [1, 0.8, 0.35], color2: [0.3, 0.6, 1], colorMode: 'gradient', emissive: 2.5, specular: 0.4, bodyBlend: 0.04 });
  const bloom = createEffect('bloom', { threshold: 0.45, intensity: 0.7, radius: 1.8 });
  return scene({
    meta: { name: 'Neural Network', description: 'A 5-layer network: input neurons oscillate (and fire when the pointer is near), hidden layers integrate tanh of weighted sums, and pulses travel along the edges. The node graph modulates bloom with an LFO and the pulse rate with the audio input.', nature: 'artistic', tags: ['graph', 'node-graph', 'glow'] },
    seed: 6,
    camera: { distance: 8, pitch: 12, yaw: 30, fov: 45, autoRotate: 6 },
    lighting: { ambient: 0.25, rim: 0.6 },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'circles', colorMode: 'source', saturation: 1.1, exposure: 1.1, bg: [0.008, 0.01, 0.016] },
    effects: [bloom],
    objects: [net],
    graph: {
      nodes: [node('lfo', 'lfo', { freq: 0.25, amp: 0.4, offset: 0.8 }), node('aud', 'audio', { gain: 2 }), node('rate', 'mapRange', { inMin: 0, inMax: 1, outMin: 1.2, outMax: 4 })],
      edges: [edge('e1', 'lfo', 'out', `fx:${bloom.id}`, 'intensity'), edge('e2', 'aud', 'bass', 'rate', 'in'), edge('e3', 'rate', 'out', `obj:${net.id}`, 'c.rate')],
      layout: { lfo: [20, 20], aud: [20, 150], rate: [240, 150] },
    },
  });
}

function cyberpunkCity(): SceneDocument {
  return scene({
    meta: { name: 'Cyberpunk City', description: 'Domain-repeated SDF city with seeded tower heights and lit window grids, rain streaks hitting the rooftops, a drone swarm — and a 24-second camera flythrough keyed on the timeline.', nature: 'artistic', tags: ['sdf', 'timeline', 'camera-animation'] },
    seed: 77,
    camera: { target: [0, 3, 0], distance: 14, yaw: 30, pitch: 18, fov: 55, far: 90 },
    lighting: { azimuth: -60, elevation: 25, intensity: 0.5, ambient: 0.08, rim: 0.3, specular: 0.4, shadows: false, ao: true, fog: 0.035 },
    forces: { wind: [1.5, 0, 0.5] },
    render: { mode: 'ascii', cellSize: 10, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1.2, exposure: 1.4, bg: [0.01, 0.008, 0.02] },
    dither: { algorithm: 'bayer4', strength: 0.5 },
    effects: [createEffect('bloom', { threshold: 0.4, intensity: 0.8, radius: 1.6 }), createEffect('chromatic', { amount: 0.002 }), createEffect('crt', { scanlines: 0.2, vignette: 0.5, curvature: 0.02 })],
    objects: [
      sdf('City', { shape: 'city', 's.block': 2.2, 's.height': 7, 's.street': 0.45, 's.empty': 0.5, colorMode: 'windows', color: [0.08, 0.08, 0.1], color2: [1, 0.75, 0.35], colorScale: 2.5, emissive: 1.1, specular: 0.5 }),
      particles('Rain', { count: 4000, emitterShape: 'box', emitterSize: 14, position: [0, 18, 0], lifetime: 2, speed: 16, direction: [0, -1, 0], spread: 0.02, gravityScale: 1, drag: 0.05, turbulence: 0, collide: true, killOnHit: true, render: 'streak', streak: 0.03, brightness: 0.35, colorBy: 'solid', color: [0.6, 0.8, 1] }),
      flock('Drones', { species: 'birds', count: 80, maxSpeed: 3, boundsRadius: 6, position: [0, 9, 0], render: 'glyph', size: 0.08, minPx: 7, glyphCharset: 'chevrons', glyphValue: 'speed', glyphRotate: 'velocity', brightness: 2, colorBy: 'solid', color: [1, 0.3, 0.5], pointerThreat: false, obstacleAvoid: true }),
    ],
    animation: {
      duration: 24,
      loop: 'loop',
      tracks: [
        track('sec:camera', 'yaw', [{ t: 0, v: 30 }, { t: 8, v: 110 }, { t: 16, v: 200 }, { t: 24, v: 390 }]),
        track('sec:camera', 'pitch', [{ t: 0, v: 18 }, { t: 8, v: 6 }, { t: 16, v: 35 }, { t: 24, v: 18 }]),
        track('sec:camera', 'distance', [{ t: 0, v: 14 }, { t: 8, v: 9 }, { t: 16, v: 20 }, { t: 24, v: 14 }]),
        track('sec:camera', 'target', [{ t: 0, v: [0, 3, 0] }, { t: 12, v: [4, 2, -3] }, { t: 24, v: [0, 3, 0] }]),
      ],
    },
  });
}

function blackHole(): SceneDocument {
  return scene({
    meta: { name: 'Black Hole', description: 'Artistic black hole: an event-horizon sphere, a thin emissive photon ring and an accretion disk of GPU particles spiralling inwards (vortex + attraction) and vanishing at the horizon. No gravitational lensing yet — that is Phase 4.', nature: 'artistic', tags: ['particles', 'vortex'] },
    seed: 13,
    camera: { distance: 11, pitch: 14, yaw: 0, fov: 45, far: 100 },
    lighting: { ambient: 0, intensity: 0.2, rim: 0, specular: 0, shadows: false, ao: false },
    render: { mode: 'ascii', cellSize: 10, cellAspect: 0.55, charset: 'dense', colorMode: 'source', saturation: 1.1, exposure: 1.1, gamma: 0.85, bg: [0.004, 0.004, 0.006] },
    dither: { algorithm: 'bluenoise', strength: 0.6 },
    effects: [createEffect('bloom', { threshold: 0.3, intensity: 1, radius: 2 })],
    objects: [
      sdf('Horizon', { shape: 'sphere', 's.radius': 1, color: [0, 0, 0], specular: 0 }),
      sdf('Photon ring', { shape: 'torus', 's.major': 1.5, 's.minor': 0.025, rotation: [8, 0, 0], color: [1, 0.85, 0.55], emissive: 3 }),
      particles('Accretion disk', { count: 120000, emitterShape: 'ring', emitterSize: 5, rotation: [8, 0, 0], lifetime: 8, lifeVariance: 0.6, speed: 0.2, spread: 0.2, drag: 0.02, vortex: 9, vortexRadius: 4, attract: 1.6, turbulence: 0.25, collide: true, killOnHit: true, bounds: 12, render: 'density', size: 0.03, brightness: 0.06, colorBy: 'speed', color: [1, 0.95, 0.8], color2: [0.9, 0.35, 0.1] }),
      pts('Stars', { surface: 'sphere', 'a.radius': 50, count: 2000, sampling: 'random', render: 'density', size: 0.05, brightness: 1 }),
    ],
  });
}

function solarFlare(): SceneDocument {
  return scene({
    meta: { name: 'Solar Flare', description: 'Artistic star: a noise-displaced emissive sphere, a plasma corona of GPU particles pulled back towards the surface into arcs, and timeline events that fire coronal-mass-ejection bursts at fixed times.', nature: 'artistic', tags: ['particles', 'timeline-events'] },
    seed: 31,
    camera: { distance: 9, pitch: 5, yaw: 0, fov: 45, autoRotate: 3 },
    lighting: { ambient: 0.3, intensity: 0.4, rim: 1, shadows: false },
    render: { mode: 'halftone', cellSize: 8, halftoneAngle: 15, colorMode: 'source', saturation: 1.3, exposure: 1.1, bg: [0.02, 0.005, 0.002] },
    effects: [createEffect('bloom', { threshold: 0.4, intensity: 0.9, radius: 2 })],
    objects: [
      sdf('Sun', { shape: 'sphere', 's.radius': 1.6, displace: 0.05, displaceFreq: 2.5, displaceSpeed: 0.4, colorMode: 'noise', color: [1, 0.75, 0.25], color2: [0.9, 0.25, 0.05], colorScale: 2, emissive: 1.3 }),
      particles('Corona', { count: 60000, emitterShape: 'sphere', emitterSize: 1.65, lifetime: 3, lifeVariance: 0.7, speed: 2.4, spread: 1, drag: 0.1, attract: 3.2, turbulence: 1.2, turbFreq: 1.2, collide: true, killOnHit: true, burst: 4, render: 'density', size: 0.03, brightness: 0.12, colorBy: 'life', color: [1, 0.9, 0.5], color2: [1, 0.3, 0.05] }),
    ],
    animation: {
      duration: 12,
      loop: 'loop',
      events: [
        { id: 'cme1', t: 2, action: 'burst', target: '', param: '', value: null, label: 'CME' },
        { id: 'cme2', t: 6.5, action: 'burst', target: '', param: '', value: null, label: 'CME' },
        { id: 'cme3', t: 9, action: 'burst', target: '', param: '', value: null, label: 'CME' },
      ],
    },
  });
}

function entropyEngine(): SceneDocument {
  const core = sdf('Core', { shape: 'menger', 's.size': 1.1, 's.iter': 3, color: [0.9, 0.9, 0.92], specular: 0.8 });
  const dust = particles('Entropy', { count: 90000, emitterShape: 'box', emitterSize: 1.2, lifetime: 5, lifeVariance: 0.6, speed: 1.2, spread: 1, drag: 0.4, turbulence: 2, turbFreq: 0.7, collide: true, bounce: 0.5, render: 'density', size: 0.03, brightness: 0.05, colorBy: 'life' });
  return scene({
    meta: { name: 'Entropy Engine', description: 'A node-graph showcase: time → LFO drives particle turbulence, a noise → HSV chain recolours them, an Integrate node spins the Menger core, and a Delay feedback loop smooths an audio-reactive glyph weight. Exposure is keyed on the timeline.', nature: 'artistic', tags: ['node-graph', 'feedback', 'timeline'] },
    seed: 99,
    camera: { distance: 6, pitch: 20, yaw: 30, fov: 45 },
    lighting: { azimuth: 35, elevation: 40, intensity: 1.3, ambient: 0.12, rim: 0.6, shadows: true, ao: true },
    render: { mode: 'ascii', cellSize: 11, cellAspect: 0.55, charset: 'classic', edges: true, edgeThreshold: 0.6, colorMode: 'source', saturation: 1.1, exposure: 1.1 },
    effects: [createEffect('bloom', { threshold: 0.5, intensity: 0.5 })],
    objects: [core, dust],
    graph: {
      nodes: [
        node('t', 'time'),
        node('lfo', 'lfo', { freq: 0.15, amp: 3, offset: 3.5 }),
        node('nz', 'noise', { speed: 0.2, amp: 0.5, offset: 0.5 }),
        node('hsv', 'hsv', { s: 0.75, v: 1 }),
        node('spin', 'integrate', { in: 40, reset: 360 }),
        node('rot', 'vec3', { x: 20 }),
        node('aud', 'audio', { gain: 1 }),
        node('mix', 'mix', { t: 0.15 }),
        node('fb', 'delay'),
        node('w', 'mapRange', { inMin: 0, inMax: 1, outMin: -0.05, outMax: 0.2 }),
      ],
      edges: [
        edge('a', 'lfo', 'out', `obj:${dust.id}`, 'turbulence'),
        edge('b', 'nz', 'out', 'hsv', 'h'),
        edge('c', 'hsv', 'out', `obj:${dust.id}`, 'color'),
        edge('d', 'spin', 'out', 'rot', 'y'),
        edge('e', 'rot', 'out', `obj:${core.id}`, 'rotation'),
        edge('f', 'fb', 'out', 'mix', 'a'),
        edge('g', 'aud', 'level', 'mix', 'b'),
        edge('h', 'mix', 'out', 'fb', 'in'),
        edge('i', 'mix', 'out', 'w', 'in'),
        edge('j', 'w', 'out', 'sec:render', 'glyphWeight'),
      ],
      layout: { t: [20, 20], lfo: [20, 110], nz: [20, 260], hsv: [240, 260], spin: [20, 400], rot: [240, 400], aud: [20, 540], mix: [240, 540], fb: [240, 680], w: [460, 540] },
    },
    animation: { duration: 16, loop: 'pingpong', tracks: [track('sec:render', 'exposure', [{ t: 0, v: 0.9 }, { t: 8, v: 1.5 }, { t: 16, v: 1.1 }])] },
  });
}

export const PRESETS: PresetEntry[] = [
  { id: 'ascii-planet', name: 'ASCII Planet', summary: 'Ridged planet, moon on a hierarchy, starfield', nature: 'artistic', features: ['SDF planet', 'Scene graph', 'Density ramp', 'Blue noise'], build: asciiPlanet },
  { id: 'fractal-dimension', name: 'Fractal Dimension', summary: 'Modulated Mandelbulb in Braille', nature: 'artistic', features: ['Fractal SDF', 'Braille 2×4', 'Param modulation'], build: fractalDimension },
  { id: 'infinite-tunnel', name: 'Infinite Tunnel', summary: 'Depth glyphs, Sobel edges, feedback', nature: 'artistic', features: ['Edge glyphs', 'Depth mapping', 'Feedback', 'CRT'], build: infiniteTunnel },
  { id: 'dithering-landscape', name: 'Dithering Landscape', summary: 'Heightfield, soft shadows, amber palette', nature: 'artistic', features: ['Terrain SDF', 'Pixel palette', 'Soft shadows'], build: ditheringLandscape },
  { id: 'organic-metamorphosis', name: 'Organic Metamorphosis', summary: 'Native glyph cloud morphing shapes', nature: 'artistic', features: ['Native glyphs', 'Surface morph', 'Stagger'], build: organicMetamorphosis },
  { id: 'alien-heart', name: 'Alien Heart', summary: 'Pulsing metaballs as halftone', nature: 'artistic', features: ['Smooth union', 'Pulse', 'Halftone'], build: alienHeart },
  { id: 'quantum-field', name: 'Quantum Field', summary: 'Wave lattice reacting to the pointer', nature: 'artistic', features: ['Lattice points', 'Speed glyphs', 'Pointer'], build: quantumField },
  { id: 'artificial-galaxy', name: 'Artificial Galaxy', summary: 'Additive log-spiral star density', nature: 'artistic', features: ['Additive density', 'Hierarchy spin'], build: artificialGalaxy },
  { id: 'golden-jellyfish', name: 'Golden Jellyfish', summary: 'Soft bell, Verlet tentacles in currents', nature: 'mixed', features: ['Soft body', 'Verlet', 'Currents', 'GPU plankton'], build: goldenJellyfish },
  { id: 'mechanical-spider', name: 'Mechanical Spider', summary: '8-leg IK gait on hills, flees the pointer', nature: 'mixed', features: ['Two-bone IK', 'Gait', 'Terrain'], build: mechanicalSpider },
  { id: 'cosmic-serpent', name: 'Cosmic Serpent', summary: 'Undulating snake that follows the pointer', nature: 'mixed', features: ['Follow-the-leader', 'Collision', 'Blocks'], build: cosmicSerpent },
  { id: 'flocking-birds', name: 'Flocking Birds', summary: '1 200 boids cycling formations', nature: 'mixed', features: ['Boids', 'Spatial hash', 'Formations'], build: flockingBirds },
  { id: 'deep-sea-ecosystem', name: 'Deep Sea Ecosystem', summary: 'Jellyfish, fish school, predator, plankton', nature: 'mixed', features: ['Ecosystem', 'Predator', 'Shared currents'], build: deepSeaEcosystem },
  { id: 'artificial-organism', name: 'Artificial Organism', summary: 'Seeded anatomy, FK waves, FABRIK reach', nature: 'artistic', features: ['FK', 'FABRIK', 'Growth'], build: artificialOrganism },
  { id: 'digital-tornado', name: 'Digital Tornado', summary: '262k GPU particles in a vortex', nature: 'artistic', features: ['GPU particles', 'Vortex', 'SDF collision'], build: digitalTornado },
  { id: 'flow-field', name: 'Flow Field', summary: 'Curl-noise currents as oriented glyphs', nature: 'mixed', features: ['Vector field', 'Advection', 'Native glyphs'], build: flowField },
  { id: 'reaction-diffusion', name: 'Reaction Diffusion', summary: 'Gray–Scott coral on a 384² GPU grid', nature: 'physical', features: ['Gray–Scott', 'GPU grid', 'Paint'], build: reactionDiffusion },
  { id: 'cellular-life', name: 'Cellular Life', summary: "Conway's Life as quadrant blocks", nature: 'physical', features: ['Cellular automata', 'Blocks'], build: cellularLife },
  { id: 'slime-mold', name: 'Slime Mold', summary: '131k Physarum agents build networks', nature: 'mixed', features: ['Agents', 'Trail diffusion'], build: slimeMold },
  { id: 'crystal-growth', name: 'Crystal Growth', summary: 'Reiter hexagonal snow crystal', nature: 'physical', features: ['Hex CA', 'Braille'], build: crystalGrowth },
  { id: 'gravitational-collapse', name: 'Gravitational Collapse', summary: 'Cold collapse of 2 048 bodies', nature: 'physical', features: ['N-body', 'Softening'], build: gravitationalCollapse },
  { id: 'cosmic-collision', name: 'Cosmic Collision', summary: 'Two star clusters merging', nature: 'physical', features: ['N-body', 'Tidal tails'], build: cosmicCollision },
  { id: 'chaotic-pendulum', name: 'Chaotic Pendulum', summary: 'Three double pendulums diverge', nature: 'physical', features: ['RK4', 'Chaos', 'Trails'], build: chaoticPendulum },
  { id: 'robotic-arm', name: 'Robotic Arm', summary: 'FABRIK arm follows the pointer', nature: 'mixed', features: ['FABRIK', 'Servo spring'], build: roboticArm },
  { id: 'procedural-forest', name: 'Procedural Forest', summary: 'L-system trees swaying on hills', nature: 'artistic', features: ['L-system', 'FK sway'], build: proceduralForest },
  { id: 'neural-network', name: 'Neural Network', summary: 'Pulses through a layered net', nature: 'artistic', features: ['Node graph', 'Audio'], build: neuralNetwork },
  { id: 'cyberpunk-city', name: 'Cyberpunk City', summary: 'SDF city, rain, drones, camera flythrough', nature: 'artistic', features: ['Timeline camera', 'City SDF'], build: cyberpunkCity },
  { id: 'black-hole', name: 'Black Hole', summary: 'Accretion disk spiralling into a horizon', nature: 'artistic', features: ['Vortex particles', 'Photon ring'], build: blackHole },
  { id: 'solar-flare', name: 'Solar Flare', summary: 'Plasma arcs and timed ejections', nature: 'artistic', features: ['Timeline events', 'Halftone'], build: solarFlare },
  { id: 'entropy-engine', name: 'Entropy Engine', summary: 'Node graph drives everything', nature: 'artistic', features: ['Node graph', 'Delay feedback'], build: entropyEngine },
  { id: 'digital-rainstorm', name: 'Digital Rainstorm', summary: 'Wind-driven rain streaks hitting roofs', nature: 'mixed', features: ['Streaks', 'Wind', 'Kill on hit'], build: digitalRainstorm },
];

export function presetById(id: string): PresetEntry | undefined {
  return PRESETS.find((p) => p.id === id);
}
