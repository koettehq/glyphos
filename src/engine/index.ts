/** GLYPHOS engine — public API (usable without the editor). */
export { Engine, GpuUnavailableError, type EngineOptions, type LogEntry, type EngineEvents } from './engine';
export type { FrameStats } from './core/profiler';
export * from './scene/document';
export * from './scene/params';
export * from './scene/schema';
export { SDF_SHAPES } from './geometry/sdf-library';
export { SURFACES } from './geometry/surfaces';
export { CHARSETS } from './glyph/charsets';
export { DITHER_ALGOS, DITHER_MAP } from './dither/algorithms';
export { PRESETS, type PresetEntry } from './presets';
export * from './anim/types';
export * as animOps from './anim/ops';
export { NODE_DEFS, NODE_MAP, nodeSchema, validateConnection, outputType, inputType, type NodeDef, type PortType } from './anim/graph';
export { animationTime, evaluateTrack } from './anim/timeline';
export { EASES, ease } from './anim/easing';
