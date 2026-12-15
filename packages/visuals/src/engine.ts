/**
 * WebGL2 visual engine. Works on any WebGL2RenderingContext: browser canvas, OffscreenCanvas,
 * Electron, and expo-gl (GLES 3) on mobile.
 *
 * Frame = background pass (generated pattern or user texture, cover fit) -> effects pass
 * (ping-pong for feedback) -> present to the canvas (letterboxed). Rendering happens at a fixed
 * output resolution (e.g. 1920x1080 for streaming) independent of the preview size, and never
 * reads pixels back unless an output asks for it (`readPixels`).
 */
import { BACKGROUND_FS, EFFECTS_FS, FULLSCREEN_VS, PRESENT_FS } from "./shaders";

export type GeneratedPattern = "plasma" | "gradient" | "tunnel" | "nebula";
export const GENERATED_PATTERNS: { id: GeneratedPattern; label: string }[] = [
  { id: "plasma", label: "Plasma" },
  { id: "gradient", label: "Gradient" },
  { id: "tunnel", label: "Tunnel" },
  { id: "nebula", label: "Nebula" },
];
const PATTERN_MODE: Record<GeneratedPattern, number> = { plasma: 1, gradient: 2, tunnel: 3, nebula: 4 };

/** Uniform name for each `video.*` control. */
const CONTROL_UNIFORMS: Record<string, string> = {
  "video.brightness": "uBrightness",
  "video.hue_amount": "uHueAmount",
  "video.hue": "uHue",
  "video.saturation": "uSaturation",
  "video.posterize": "uPosterize",
  "video.solarize": "uSolarize",
  "video.bleach": "uBleach",
  "video.flash": "uFlash",
  "video.zoom": "uZoom",
  "video.rotate": "uRotate",
  "video.shake": "uShake",
  "video.wobble": "uWobble",
  "video.melt": "uMelt",
  "video.bulge": "uBulge",
  "video.displace": "uDisplace",
  "video.kaleido": "uKaleido",
  "video.rgb_shift": "uRgb",
  "video.slices": "uSlices",
  "video.glitch": "uGlitch",
  "video.glow": "uGlow",
  "video.grain": "uGrain",
  "video.feedback": "uFeedback",
};

interface Program {
  prog: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

interface Target {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
}

export interface FrameInput {
  /** Control values (`video.*`), 0-1; missing ones use their defaults. */
  values: Record<string, number>;
  timeS: number;
  keyHue: number;
  bass?: number;
}

export class VisualEngine {
  readonly gl: WebGL2RenderingContext;
  width: number;
  height: number;
  private readonly vao: WebGLVertexArrayObject;
  private readonly bgProg: Program;
  private readonly fxProg: Program;
  private readonly presentProg: Program;
  private bgTarget!: Target;
  private ping!: Target;
  private pong!: Target;
  private readonly userTex: WebGLTexture;
  private userTexSize: [number, number] = [1, 1];
  private mode = PATTERN_MODE.plasma;
  private motionT = 0;
  private lastTime = -1;
  /** Texture holding the latest finished frame (for presenting / reading). */
  output!: WebGLTexture;

  constructor(gl: WebGL2RenderingContext, width = 1280, height = 720) {
    this.gl = gl;
    this.width = width;
    this.height = height;
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) throw new Error("WebGL2: cannot allocate buffers");
    this.vao = vao;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.bgProg = this.program(BACKGROUND_FS, ["uTex", "uMode", "uRes", "uTexSize", "uT", "uKeyHue", "uBass"]);
    this.fxProg = this.program(EFFECTS_FS, ["uBg", "uPrev", "uRes", "uTime", "uT", "uKeyHue", ...Object.values(CONTROL_UNIFORMS)]);
    this.presentProg = this.program(PRESENT_FS, ["uTex", "uScale", "uFlipY"]);
    for (const p of [this.bgProg, this.fxProg, this.presentProg]) {
      const loc = gl.getAttribLocation(p.prog, "aPos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }
    this.userTex = this.texture(1, 1, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, this.userTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([17, 17, 17, 255]));
    this.allocTargets();
  }

  private shader(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const s = gl.createShader(type);
    if (!s) throw new Error("createShader failed");
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`Shader compile error: ${gl.getShaderInfoLog(s)}`);
    return s;
  }

  private program(fs: string, uniforms: string[]): Program {
    const gl = this.gl;
    const prog = gl.createProgram();
    if (!prog) throw new Error("createProgram failed");
    gl.attachShader(prog, this.shader(gl.VERTEX_SHADER, FULLSCREEN_VS));
    gl.attachShader(prog, this.shader(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(prog, 0, "aPos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
    const u: Record<string, WebGLUniformLocation | null> = {};
    for (const n of uniforms) u[n] = gl.getUniformLocation(prog, n);
    return { prog, uniforms: u };
  }

  private texture(w: number, h: number, filter: number): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("createTexture failed");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.MIRRORED_REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return tex;
  }

  private target(): Target {
    const gl = this.gl;
    const tex = this.texture(this.width, this.height, gl.LINEAR);
    const fb = gl.createFramebuffer();
    if (!fb) throw new Error("createFramebuffer failed");
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0.067, 0.067, 0.067, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, tex };
  }

  private allocTargets(): void {
    this.bgTarget = this.target();
    this.ping = this.target();
    this.pong = this.target();
    this.output = this.ping.tex;
  }

  private freeTarget(t: Target | undefined): void {
    if (!t) return;
    this.gl.deleteFramebuffer(t.fb);
    this.gl.deleteTexture(t.tex);
  }

  /** Changes the render (output) resolution. */
  setResolution(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = Math.max(16, Math.round(width));
    this.height = Math.max(16, Math.round(height));
    this.freeTarget(this.bgTarget);
    this.freeTarget(this.ping);
    this.freeTarget(this.pong);
    this.allocTargets();
  }

  setPattern(pattern: GeneratedPattern): void {
    this.mode = PATTERN_MODE[pattern];
  }

  /**
   * Uses an image / video frame / camera frame as background. Call again every frame for video.
   * On expo-gl, pass `{ localUri }` of an asset (expo-gl's texImage2D extension).
   */
  setTextureSource(source: TexImageSource | { localUri: string }, width: number, height: number): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.userTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    (gl.texImage2D as (...a: unknown[]) => void)(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.userTexSize = [width || 1, height || 1];
    this.mode = 0;
  }

  get usesTexture(): boolean {
    return this.mode === 0;
  }

  private quad(): void {
    this.gl.bindVertexArray(this.vao);
    this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Renders one frame into the internal output texture. */
  render(f: FrameInput): void {
    const gl = this.gl;
    const v = f.values;
    const dt = this.lastTime < 0 ? 0 : Math.min(0.1, Math.max(0, f.timeS - this.lastTime));
    this.lastTime = f.timeS;
    this.motionT += dt * (0.2 + (v["video.speed"] ?? 0.3) * 3);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    // Background
    let u = this.bgProg.uniforms;
    gl.useProgram(this.bgProg.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bgTarget.fb);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.userTex);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1i(u.uMode, this.mode);
    gl.uniform2f(u.uRes, this.width, this.height);
    gl.uniform2f(u.uTexSize, this.userTexSize[0], this.userTexSize[1]);
    gl.uniform1f(u.uT, this.motionT);
    gl.uniform1f(u.uKeyHue, f.keyHue);
    gl.uniform1f(u.uBass, f.bass ?? 0);
    this.quad();

    // Effects (ping-pong so feedback can read the previous frame)
    const [src, dst] = [this.ping, this.pong];
    u = this.fxProg.uniforms;
    gl.useProgram(this.fxProg.prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bgTarget.tex);
    gl.uniform1i(u.uBg, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(u.uPrev, 1);
    gl.uniform2f(u.uRes, this.width, this.height);
    gl.uniform1f(u.uTime, f.timeS);
    gl.uniform1f(u.uT, this.motionT);
    gl.uniform1f(u.uKeyHue, f.keyHue);
    for (const id in CONTROL_UNIFORMS) {
      const def = id === "video.brightness" ? 1 : id === "video.saturation" ? 0.5 : 0;
      gl.uniform1f(u[CONTROL_UNIFORMS[id]], v[id] ?? def);
    }
    this.quad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.ping = dst;
    this.pong = src;
    this.output = dst.tex;
  }

  /** Draws the latest frame into the default framebuffer (canvas), letterboxed. */
  present(canvasWidth: number, canvasHeight: number, flipY = false): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasWidth, canvasHeight);
    gl.useProgram(this.presentProg.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.output);
    const u = this.presentProg.uniforms;
    gl.uniform1i(u.uTex, 0);
    const ca = canvasWidth / canvasHeight;
    const ta = this.width / this.height;
    gl.uniform2f(u.uScale, ca > ta ? ta / ca : 1, ca > ta ? 1 : ca / ta);
    gl.uniform1f(u.uFlipY, flipY ? 1 : 0);
    this.quad();
  }

  /** Reads the latest frame as RGBA (bottom-up rows). Costs a GPU sync: outputs only. */
  readPixels(out: Uint8Array): Uint8Array {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ping.fb);
    gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  dispose(): void {
    const gl = this.gl;
    this.freeTarget(this.bgTarget);
    this.freeTarget(this.ping);
    this.freeTarget(this.pong);
    gl.deleteTexture(this.userTex);
    for (const p of [this.bgProg, this.fxProg, this.presentProg]) gl.deleteProgram(p.prog);
  }
}
