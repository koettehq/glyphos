/**
 * Uploads the per-object uniforms of a compiled SDF scene (shared by the raymarcher and the
 * GPU particle collision shader so both see exactly the same geometry).
 */
import { mat4RigidInverse, mat4UniformScale, type Vec3 } from '../core/math';
import type { Program } from '../gpu/program';
import type { Texture } from '../gpu/context';
import { shapeDef } from '../geometry/sdf-library';
import { P, type ParamValues } from '../scene/params';
import type { ObjectRuntime } from '../scene/runtime';

const COLOR_MODE: Record<string, number> = { solid: 0, gradient: 1, radial: 2, noise: 3, windows: 4 };

/** A creature rendered as an SDF solid (capsule texture uploaded by the simulation system). */
export interface CapsuleSetGpu {
  id: string;
  tex: Texture;
  groups: number;
  bound: [number, number, number, number];
  params: ParamValues;
}

export function uploadSdfUniforms(
  p: Program,
  objs: ObjectRuntime[],
  caps: CapsuleSetGpu[],
  time: number,
  seedV: Vec3,
  baseUnit: number,
): void {
  p.f1('uTime', time).v3('uSeedV', seedV);
  const inv = new Float32Array(16);
  objs.forEach((o, i) => {
    const pr = o.obj.params;
    mat4RigidInverse(o.world, inv);
    const shape = shapeDef(P.str(pr, 'shape'));
    const k = shape.params.map((d) => P.num(pr, d.key, d.default));
    while (k.length < 4) k.push(0);
    const mod = P.num(pr, 'modAmp');
    if (mod !== 0 && shape.params.length) {
      const d0 = shape.params[0];
      k[0] = Math.min(d0.max, Math.max(d0.min, k[0] + mod * Math.sin(2 * Math.PI * P.num(pr, 'modFreq') * time)));
    }
    const col = P.vec3(pr, 'color'), col2 = P.vec3(pr, 'color2');
    p.m4(`uInv${i}`, inv)
      .f4(`uA${i}`, mat4UniformScale(o.world), P.num(pr, 'blend'), P.num(pr, 'emissive'), P.num(pr, 'specular', 0.4))
      .f4(`uB${i}`, P.num(pr, 'displace'), P.num(pr, 'displaceFreq', 3), P.num(pr, 'displaceSpeed'), P.num(pr, 'twist'))
      .f4(`uK${i}`, k[0], k[1], k[2], k[3])
      .f4(`uC${i}`, col[0], col[1], col[2], COLOR_MODE[P.str(pr, 'colorMode')] ?? 0)
      .f4(`uE${i}`, col2[0], col2[1], col2[2], P.num(pr, 'colorScale', 1));
  });
  caps.forEach((c, i) => {
    const pr = c.params;
    p.tex(`uCap${i}`, baseUnit + i, c.tex.handle)
      .i1(`uCapG${i}`, c.groups)
      .v4(`uCapB${i}`, c.bound)
      .f4(`uCapA${i}`, P.num(pr, 'bodyBlend', 0.08), P.num(pr, 'emissive'), P.num(pr, 'specular', 0.4), P.str(pr, 'colorMode') === 'solid' ? 0 : 1)
      .v3(`uCapC${i}`, P.vec3(pr, 'color'))
      .v3(`uCapE${i}`, P.vec3(pr, 'color2'));
  });
}
