/**
 * Scene runtime: evaluates the hierarchy and per-object motion at a given simulation time.
 * Pure function of (document, t) → deterministic.
 */
import { mat4FromTRS, mat4Identity, mat4Multiply, type Mat4, type Vec3 } from '../core/math';
import { P } from './params';
import type { SceneDocument, SceneObject } from './document';
import { hierarchyOrder } from './document';

export interface ObjectRuntime {
  obj: SceneObject;
  world: Mat4;
  visible: boolean; // own + ancestors
  depth: number;
}

function localMatrix(o: SceneObject, t: number, bass: number): Mat4 {
  const pos = P.vec3(o.params, 'position');
  const rot = P.vec3(o.params, 'rotation');
  const spin = P.vec3(o.params, 'spin');
  const s = P.num(o.params, 'scale', 1);
  const pulse = P.num(o.params, 'pulse');
  const freq = P.num(o.params, 'pulseFreq', 1);
  const phase = P.num(o.params, 'phase');
  const r: Vec3 = [rot[0] + spin[0] * t, rot[1] + spin[1] * t, rot[2] + spin[2] * t];
  const audio = 1 + P.num(o.params, 'audioPulse') * bass;
  const scale = s * (1 + pulse * Math.sin(2 * Math.PI * (freq * t + phase))) * audio;
  return mat4FromTRS(pos, r, Math.max(1e-4, scale));
}

/** @param bass audio bass level in [0, 1] (0 when no audio input: fully deterministic). */
export function evaluateScene(doc: SceneDocument, t: number, bass = 0): ObjectRuntime[] {
  const order = hierarchyOrder(doc.objects);
  const worlds = new Map<string, { m: Mat4; vis: boolean }>();
  const out: ObjectRuntime[] = [];
  for (const { obj, depth } of order) {
    const parent = obj.parent ? worlds.get(obj.parent) : undefined;
    const local = localMatrix(obj, t, bass);
    const world = parent ? mat4Multiply(parent.m, local) : local;
    const visible = obj.visible && (parent ? parent.vis : true);
    worlds.set(obj.id, { m: world, vis: visible });
    out.push({ obj, world, visible, depth });
  }
  return out;
}

export const IDENTITY = mat4Identity();
