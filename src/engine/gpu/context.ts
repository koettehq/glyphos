/**
 * GPU context: capability detection and tracked resource creation for WebGL2.
 * Every texture/target/program created here is tracked so it can be released
 * deterministically and reported by the profiler.
 */
import { Program } from './program';

export interface GpuCaps {
  webgl2: boolean;
  floatRenderTarget: boolean; // EXT_color_buffer_float → RGBA16F field buffer
  timerQuery: boolean;
  webgpuAvailable: boolean; // navigator.gpu present (backend not used in Phase 1)
  maxTextureSize: number;
  maxDrawBuffers: number;
  maxFragmentUniformVectors: number;
  maxPointSize: number;
  renderer: string;
}

export type TexFormat = 'rgba32f' | 'rgba16f' | 'rgba8' | 'r8' | 'r16f';

export interface TextureDesc {
  width: number;
  height: number;
  format: TexFormat;
  filter?: 'nearest' | 'linear' | 'mipmap';
  wrap?: 'clamp' | 'repeat';
  data?: ArrayBufferView | null;
}

export class GpuUnavailableError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'GpuUnavailableError';
  }
}

const FORMATS = (gl: WebGL2RenderingContext) => ({
  rgba32f: { internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, bpp: 16 },
  rgba16f: { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT, bpp: 8 },
  rgba8: { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, bpp: 4 },
  r8: { internal: gl.R8, format: gl.RED, type: gl.UNSIGNED_BYTE, bpp: 1 },
  r16f: { internal: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, bpp: 2 },
});

export class Texture {
  constructor(
    readonly handle: WebGLTexture,
    public width: number,
    public height: number,
    readonly format: TexFormat,
    readonly bytes: number,
  ) {}
}

export class RenderTarget {
  constructor(
    readonly fbo: WebGLFramebuffer,
    readonly textures: Texture[],
    readonly depth: WebGLRenderbuffer | null,
    readonly width: number,
    readonly height: number,
  ) {}
}

export class Gpu {
  readonly gl: WebGL2RenderingContext;
  readonly caps: GpuCaps;
  readonly emptyVao: WebGLVertexArrayObject;
  private readonly textures = new Set<Texture>();
  private readonly targets = new Set<RenderTarget>();
  private readonly programs = new Map<string, Program>();
  private readonly fmt: ReturnType<typeof FORMATS>;

  constructor(readonly canvas: HTMLCanvasElement, opts: { preserveDrawingBuffer?: boolean } = {}) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: opts.preserveDrawingBuffer ?? false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new GpuUnavailableError('WebGL2 is not available in this browser.');
    this.gl = gl;
    const floatRT = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    const timer = !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const ps = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.caps = {
      webgl2: true,
      floatRenderTarget: floatRT,
      timerQuery: timer,
      webgpuAvailable: typeof navigator !== 'undefined' && 'gpu' in navigator,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      maxDrawBuffers: gl.getParameter(gl.MAX_DRAW_BUFFERS) as number,
      maxFragmentUniformVectors: gl.getParameter(gl.MAX_FRAGMENT_UNIFORM_VECTORS) as number,
      maxPointSize: ps ? ps[1] : 64,
      renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER)),
    };
    if (this.caps.maxDrawBuffers < 3) throw new GpuUnavailableError('GPU does not support 3 draw buffers (MRT).');
    this.fmt = FORMATS(gl);
    const vao = gl.createVertexArray();
    if (!vao) throw new GpuUnavailableError('createVertexArray failed');
    this.emptyVao = vao;
  }

  /** Field format: half-float when renderable, RGBA8 fallback otherwise. */
  get fieldFormat(): TexFormat {
    return this.caps.floatRenderTarget ? 'rgba16f' : 'rgba8';
  }

  createTexture(d: TextureDesc): Texture {
    const gl = this.gl;
    const f = this.fmt[d.format];
    const h = gl.createTexture();
    if (!h) throw new Error('createTexture failed');
    gl.bindTexture(gl.TEXTURE_2D, h);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, d.width, d.height, 0, f.format, f.type, d.data ?? null);
    const filter = d.filter ?? 'nearest';
    const min = filter === 'mipmap' ? gl.LINEAR_MIPMAP_LINEAR : filter === 'linear' ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === 'nearest' ? gl.NEAREST : gl.LINEAR);
    const wrap = d.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    if (filter === 'mipmap') gl.generateMipmap(gl.TEXTURE_2D);
    const tex = new Texture(h, d.width, d.height, d.format, d.width * d.height * f.bpp * (filter === 'mipmap' ? 1.34 : 1));
    this.textures.add(tex);
    return tex;
  }

  /** Re-upload the full contents of an existing texture (same size/format). */
  uploadTexture(t: Texture, data: ArrayBufferView): void {
    const gl = this.gl;
    const f = this.fmt[t.format];
    gl.bindTexture(gl.TEXTURE_2D, t.handle);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, t.width, t.height, f.format, f.type, data);
  }

  createTarget(
    width: number,
    height: number,
    formats: TexFormat[],
    opts: { depth?: boolean; filter?: 'nearest' | 'linear' } = {},
  ): RenderTarget {
    const gl = this.gl;
    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('createFramebuffer failed');
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const textures = formats.map((format, i) => {
      const t = this.createTexture({ width, height, format, filter: opts.filter ?? 'nearest' });
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t.handle, 0);
      return t;
    });
    let depth: WebGLRenderbuffer | null = null;
    if (opts.depth) {
      depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    }
    gl.drawBuffers(formats.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Framebuffer incomplete (0x${status.toString(16)}) for formats ${formats.join(',')}`);
    }
    const rt = new RenderTarget(fbo, textures, depth, width, height);
    this.targets.add(rt);
    return rt;
  }

  /** Bind a target (or the canvas when null) and set the viewport to its full size. */
  bindTarget(rt: RenderTarget | null): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fbo : null);
    if (rt) gl.viewport(0, 0, rt.width, rt.height);
    else gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  releaseTarget(rt: RenderTarget | null | undefined): void {
    if (!rt || !this.targets.has(rt)) return;
    const gl = this.gl;
    for (const t of rt.textures) this.releaseTexture(t);
    if (rt.depth) gl.deleteRenderbuffer(rt.depth);
    gl.deleteFramebuffer(rt.fbo);
    this.targets.delete(rt);
  }

  releaseTexture(t: Texture | null | undefined): void {
    if (!t || !this.textures.has(t)) return;
    this.gl.deleteTexture(t.handle);
    this.textures.delete(t);
  }

  /** Programs are cached by full source: identical generated shaders are never recompiled. */
  program(name: string, vs: string, fs: string): Program {
    const key = `${vs}\u0000${fs}`;
    let p = this.programs.get(key);
    if (!p) {
      p = new Program(this.gl, name, vs, fs);
      this.programs.set(key, p);
    }
    return p;
  }

  releaseProgram(p: Program): void {
    for (const [k, v] of this.programs) {
      if (v === p) {
        p.dispose();
        this.programs.delete(k);
        return;
      }
    }
  }

  /** Fullscreen triangle generated from gl_VertexID (no buffers). */
  drawFullscreen(): void {
    const gl = this.gl;
    gl.bindVertexArray(this.emptyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  get stats(): { textures: number; targets: number; programs: number; textureMB: number } {
    let bytes = 0;
    for (const t of this.textures) bytes += t.bytes;
    return {
      textures: this.textures.size,
      targets: this.targets.size,
      programs: this.programs.size,
      textureMB: bytes / (1024 * 1024),
    };
  }

  dispose(): void {
    const gl = this.gl;
    for (const rt of [...this.targets]) this.releaseTarget(rt);
    for (const t of [...this.textures]) this.releaseTexture(t);
    for (const p of this.programs.values()) p.dispose();
    this.programs.clear();
    gl.deleteVertexArray(this.emptyVao);
  }
}

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
