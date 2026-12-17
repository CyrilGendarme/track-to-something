/**
 * The frame loop: read analysis -> evaluate the animation model -> render on the GPU ->
 * present, then feed the enabled outputs (MIDI, recording, desktop streams / LEDs).
 * Nothing here touches React state per frame.
 */
import { LedStripRenderer, MidiCcSender, ModelRunner, SIGNAL_INDEX, keyHue, type AnimationModel } from "@tts/core";
import { VisualEngine, type GeneratedPattern } from "@tts/visuals";
import type { AudioPipeline } from "../audio/AudioPipeline";
import { desktop } from "../desktop";
import { StreamEncoder } from "./StreamEncoder";

export interface FrameStats {
  fps: number;
  frameMs: number;
}

export class Visualizer {
  readonly engine: VisualEngine;
  readonly runner: ModelRunner;
  private raf = 0;
  private frames = 0;
  private lastFpsAt = performance.now();
  private workMs = 0;
  stats: FrameStats = { fps: 0, frameMs: 0 };
  private video: HTMLVideoElement | null = null;
  private midiOut: MIDIOutput | null = null;
  private readonly midi = new MidiCcSender(60);
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  stream: StreamEncoder | null = null;
  private leds: LedStripRenderer | null = null;
  private ledEveryMs = 1000 / 40;
  private lastLedAt = 0;
  private lastFrameAt = 0;
  onStats: ((s: FrameStats) => void) | null = null;

  constructor(readonly canvas: HTMLCanvasElement, public audio: AudioPipeline | null, model: AnimationModel, resolution: [number, number] = [1280, 720]) {
    // No `desynchronized`: a low-latency canvas cannot be wrapped in a VideoFrame (stream output).
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available in this browser.");
    this.engine = new VisualEngine(gl, resolution[0], resolution[1]);
    this.runner = new ModelRunner(model);
  }

  setModel(model: AnimationModel): void {
    this.runner.setModel(model);
  }

  setPattern(p: GeneratedPattern): void {
    this.video?.pause();
    this.video = null;
    this.engine.setPattern(p);
  }

  async setImage(file: Blob): Promise<void> {
    const bmp = await createImageBitmap(file);
    this.video?.pause();
    this.video = null;
    this.engine.setTextureSource(bmp, bmp.width, bmp.height);
  }

  /** Video file or camera stream as background (uploaded every frame). */
  async setVideo(src: Blob | MediaStream): Promise<void> {
    this.video?.pause();
    const v = document.createElement("video");
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    if (src instanceof MediaStream) v.srcObject = src;
    else v.src = URL.createObjectURL(src);
    await v.play();
    this.video = v;
    this.engine.setTextureSource(v, v.videoWidth, v.videoHeight);
  }

  setMidiOutput(out: MIDIOutput | null): void {
    this.midiOut = out;
  }

  setResolution(w: number, h: number): void {
    this.engine.setResolution(w, h);
  }

  start(): void {
    const loop = (t: number) => {
      this.raf = requestAnimationFrame(loop);
      this.frame(t);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }

  private frame(nowMs: number): void {
    const t0 = performance.now();
    const a = this.audio;
    if (a) a.poll();
    const signals = a?.signals ?? new Float32Array(25);
    const events = a?.events ?? new Uint32Array(11);
    const values = this.runner.update(signals, events, nowMs);
    if (this.video && this.video.readyState >= 2) this.engine.setTextureSource(this.video, this.video.videoWidth, this.video.videoHeight);
    const hue = keyHue(a?.key ?? null);
    this.engine.render({ values, timeS: nowMs / 1000, keyHue: hue, bass: signals[SIGNAL_INDEX.bass_energy] });

    const c = this.canvas;
    // While streaming the canvas backing store is exactly the output size (the encoder reads
    // it as is); otherwise it follows the on-screen size.
    const w = this.stream ? this.engine.width : Math.round(c.clientWidth * devicePixelRatio);
    const h = this.stream ? this.engine.height : Math.round(c.clientHeight * devicePixelRatio);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    this.engine.present(c.width, c.height);

    if (this.midiOut) for (const msg of this.midi.collect(values, nowMs)) this.midiOut.send(msg);
    if (this.stream) this.stream.frame(this.engine, nowMs);
    if (this.leds && desktop && nowMs - this.lastLedAt >= this.ledEveryMs) {
      desktop.outputs.sendDdp(this.leds.render(values, hue, (nowMs - this.lastLedAt) / 1000));
      this.lastLedAt = nowMs;
    }

    this.workMs += performance.now() - t0;
    this.frames++;
    this.lastFrameAt = nowMs;
    if (nowMs - this.lastFpsAt >= 1000) {
      this.stats = { fps: (this.frames * 1000) / (nowMs - this.lastFpsAt), frameMs: this.workMs / this.frames };
      this.frames = 0;
      this.workMs = 0;
      this.lastFpsAt = nowMs;
      this.onStats?.(this.stats);
    }
  }

  get lastFrame(): number {
    return this.lastFrameAt;
  }

  // ── Recording (all platforms with MediaRecorder) ─────────────────────────
  get recording(): boolean {
    return !!this.recorder;
  }

  startRecording(): void {
    const stream = this.canvas.captureStream(60);
    if (this.audio) this.audio.recordDest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    const types = ["video/mp4;codecs=avc1.640032,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t));
    this.chunks = [];
    this.recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(1000);
  }

  stopRecording(): Promise<Blob | null> {
    const r = this.recorder;
    this.recorder = null;
    if (!r) return Promise.resolve(null);
    return new Promise((resolve) => {
      r.onstop = () => resolve(new Blob(this.chunks, { type: r.mimeType || "video/webm" }));
      r.stop();
    });
  }

  // ── Desktop outputs ──────────────────────────────────────────────────────
  enableLeds(pixels: number | null, fps = 40): void {
    this.leds = pixels ? new LedStripRenderer(pixels) : null;
    this.ledEveryMs = 1000 / fps;
  }

  dispose(): void {
    this.stop();
    this.stream?.close();
    this.engine.dispose();
  }
}
