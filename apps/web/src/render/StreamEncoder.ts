/**
 * Feeds the desktop stream output (SRT / RTMP through the ffmpeg sidecar).
 *
 * Fast path: WebCodecs VideoEncoder (hardware H.264, CBR, GOP 1 s, no B-frames, realtime
 * latency mode) encodes straight from the WebGL canvas; only the compressed bitstream crosses
 * IPC and ffmpeg just remuxes it (-c:v copy). No pixel read-back, no CPU encode.
 * Fallback (no WebCodecs H.264): raw RGBA read-back, ffmpeg encodes (NVENC/AMF/QSV/x264).
 */
import { webCodecsH264Config } from "@tts/core";
import type { VisualEngine } from "@tts/visuals";
import { desktop } from "../desktop";

export class StreamEncoder {
  private encoder: VideoEncoder | null = null;
  private frameIndex = 0;
  private readonly frameMs: number;
  private nextAt = 0;
  private rgba: Uint8Array | null = null;
  private dropped = 0;
  readonly mode: "h264" | "rgba";

  private constructor(private readonly kind: "srt" | "rtmp", private readonly source: HTMLCanvasElement, readonly width: number, readonly height: number, readonly fps: number, mode: "h264" | "rgba") {
    this.frameMs = 1000 / fps;
    this.mode = mode;
  }

  static async supportsH264(width: number, height: number, fps: number): Promise<boolean> {
    if (typeof VideoEncoder === "undefined") return false;
    try {
      const r = await VideoEncoder.isConfigSupported(webCodecsH264Config("srt", width, height, fps) as VideoEncoderConfig);
      return !!r.supported;
    } catch {
      return false;
    }
  }

  static async create(kind: "srt" | "rtmp", source: HTMLCanvasElement, width: number, height: number, fps: number): Promise<StreamEncoder> {
    const h264 = await StreamEncoder.supportsH264(width, height, fps);
    const s = new StreamEncoder(kind, source, width, height, fps, h264 ? "h264" : "rgba");
    if (h264) s.openEncoder();
    return s;
  }

  private openEncoder(): void {
    const cfg = webCodecsH264Config(this.kind, this.width, this.height, this.fps);
    this.encoder = new VideoEncoder({
      output: (chunk) => {
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);
        desktop?.outputs.sendVideo(buf);
      },
      error: (e) => console.error("[stream] encoder error", e),
    });
    const { keyframeEveryFrames: _k, ...config } = cfg;
    this.encoder.configure(config as VideoEncoderConfig);
  }

  /** Called by the render loop after each rendered frame; paces to the stream's fps. */
  frame(engine: VisualEngine, nowMs: number): void {
    if (nowMs < this.nextAt) return;
    this.nextAt = Math.max(this.nextAt + this.frameMs, nowMs - this.frameMs);
    if (this.mode === "h264" && this.encoder) {
      if (this.encoder.encodeQueueSize > 2) {
        this.dropped++;
        return;
      }
      const keyFrame = this.frameIndex % Math.round(this.fps * (this.kind === "srt" ? 1 : 2)) === 0;
      try {
        const frame = new VideoFrame(this.source, { timestamp: Math.round((this.frameIndex * 1e6) / this.fps) });
        this.encoder.encode(frame, { keyFrame });
        frame.close();
      } catch (e) {
        this.dropped++;
        if (this.dropped % 300 === 1) console.error("[stream] encode failed", String(e));
      }
    } else {
      const bytes = engine.width * engine.height * 4;
      if (!this.rgba || this.rgba.length !== bytes) this.rgba = new Uint8Array(bytes);
      engine.readPixels(this.rgba);
      desktop?.outputs.sendVideo(this.rgba, { width: engine.width, height: engine.height });
    }
    this.frameIndex++;
  }

  get droppedFrames(): number {
    return this.dropped;
  }

  close(): void {
    try {
      this.encoder?.close();
    } catch {
      /* already closed */
    }
    this.encoder = null;
  }
}
