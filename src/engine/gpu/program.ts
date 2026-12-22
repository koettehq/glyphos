/** GLSL program wrapper with annotated compile errors and cached uniform locations. */

export class ShaderError extends Error {
  constructor(
    readonly programName: string,
    readonly stage: 'vertex' | 'fragment' | 'link',
    readonly log: string,
    readonly source: string,
  ) {
    super(`[${programName}] ${stage} shader error:\n${log}\n${annotate(source, log)}`);
    this.name = 'ShaderError';
  }
}

/** Show the offending lines (± 2) referenced by the driver log. */
function annotate(source: string, log: string): string {
  const lines = source.split('\n');
  const out: string[] = [];
  const seen = new Set<number>();
  for (const m of log.matchAll(/ERROR:\s*\d+:(\d+)/g)) {
    const ln = Number(m[1]);
    for (let i = Math.max(1, ln - 2); i <= Math.min(lines.length, ln + 2); i++) {
      if (seen.has(i)) continue;
      seen.add(i);
      out.push(`${i === ln ? '>>' : '  '} ${String(i).padStart(4)} | ${lines[i - 1]}`);
    }
    out.push('   ...');
  }
  return out.join('\n');
}

function compile(gl: WebGL2RenderingContext, name: string, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type);
  if (!sh) throw new Error(`[${name}] createShader failed (context lost?)`);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) ?? 'unknown error';
    gl.deleteShader(sh);
    throw new ShaderError(name, type === gl.VERTEX_SHADER ? 'vertex' : 'fragment', log, src);
  }
  return sh;
}

export class Program {
  readonly handle: WebGLProgram;
  private readonly locs = new Map<string, WebGLUniformLocation | null>();
  readonly compileMs: number;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly name: string,
    vs: string,
    fs: string,
  ) {
    const t0 = performance.now();
    const v = compile(gl, name, gl.VERTEX_SHADER, vs);
    const f = compile(gl, name, gl.FRAGMENT_SHADER, fs);
    const p = gl.createProgram();
    if (!p) throw new Error(`[${name}] createProgram failed`);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p) ?? 'link failed';
      gl.deleteProgram(p);
      throw new ShaderError(name, 'link', log, fs);
    }
    this.handle = p;
    this.compileMs = performance.now() - t0;
  }

  use(): this {
    this.gl.useProgram(this.handle);
    return this;
  }

  loc(name: string): WebGLUniformLocation | null {
    let l = this.locs.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.handle, name);
      this.locs.set(name, l);
    }
    return l;
  }

  f1(n: string, x: number): this { this.gl.uniform1f(this.loc(n), x); return this; }
  f2(n: string, x: number, y: number): this { this.gl.uniform2f(this.loc(n), x, y); return this; }
  f3(n: string, x: number, y: number, z: number): this { this.gl.uniform3f(this.loc(n), x, y, z); return this; }
  f4(n: string, x: number, y: number, z: number, w: number): this { this.gl.uniform4f(this.loc(n), x, y, z, w); return this; }
  v3(n: string, v: ArrayLike<number>): this { this.gl.uniform3f(this.loc(n), v[0], v[1], v[2]); return this; }
  v4(n: string, v: ArrayLike<number>): this { this.gl.uniform4f(this.loc(n), v[0], v[1], v[2], v[3]); return this; }
  i1(n: string, x: number): this { this.gl.uniform1i(this.loc(n), x); return this; }
  i4(n: string, x: number, y: number, z: number, w: number): this { this.gl.uniform4i(this.loc(n), x, y, z, w); return this; }
  m4(n: string, m: Float32Array): this { this.gl.uniformMatrix4fv(this.loc(n), false, m); return this; }

  /** Bind a texture to a unit and point the sampler uniform at it. */
  tex(n: string, unit: number, texture: WebGLTexture): this {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(this.loc(n), unit);
    return this;
  }

  dispose(): void {
    this.gl.deleteProgram(this.handle);
  }
}
