/**
 * Native outputs of the desktop app (main process):
 *   - stream: ffmpeg sidecar -> SRT (MPEG-TS) or RTMP(S) (FLV). Video arrives either as H.264
 *     Annex-B from the renderer's WebCodecs encoder (remuxed, -c:v copy) or as raw RGBA (encoded
 *     here with the first working hardware encoder: NVENC / AMF / QSV / VideoToolbox / x264).
 *   - ddp: LED pixels over UDP (WLED / xLights / FPP / moshpro pi_agent).
 *   - spout / syphon: GPU texture sharing through an optional native addon.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import dgram from "node:dgram";
import fs from "node:fs";
import path from "node:path";
import { DDP_PORT, ENCODER_PREFERENCE, buildFfmpegArgs, encodeDdpFrame, type HwEncoder } from "@tts/core";

export interface OutputStatus {
  spout: { available: boolean; running: boolean; detail?: string };
  stream: { running: boolean; kind?: "srt" | "rtmp"; encoder?: string; detail?: string; videoBytes?: number; audioBytes?: number; dropped?: number; log?: string };
  ddp: { running: boolean; host?: string; pixels?: number };
  ffmpeg: { path: string | null; encoders: string[] };
}

export class Outputs {
  private ffmpegPath: string | null | undefined;
  private workingEncoders: HwEncoder[] | null = null;
  private proc: ChildProcess | null = null;
  private streamInfo: OutputStatus["stream"] = { running: false };
  private videoBackpressure = false;
  droppedVideo = 0;
  private videoBytes = 0;
  private audioBytes = 0;
  private errTail = "";
  private udp: dgram.Socket | null = null;
  private ddpHost = "";
  private ddpPixels = 0;
  private ddpSeq = 0;
  private spout: { sender: unknown; running: boolean } | null = null;

  constructor(private readonly resourcesDir: string) {}

  /** ffmpeg next to the app (resources/), $TTS_FFMPEG, or PATH. */
  findFfmpeg(): string | null {
    if (this.ffmpegPath !== undefined) return this.ffmpegPath;
    const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const candidates = [process.env.TTS_FFMPEG, path.join(this.resourcesDir, exe)].filter(Boolean) as string[];
    for (const c of candidates) if (fs.existsSync(c)) return (this.ffmpegPath = c);
    const r = spawnSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], { encoding: "utf8" });
    this.ffmpegPath = r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() || null : null;
    return this.ffmpegPath;
  }

  /** Encoders that actually work on this machine (listed AND able to encode one frame). */
  encoders(): HwEncoder[] {
    if (this.workingEncoders) return this.workingEncoders;
    const ff = this.findFfmpeg();
    if (!ff) return (this.workingEncoders = []);
    const listed = spawnSync(ff, ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout ?? "";
    this.workingEncoders = ENCODER_PREFERENCE.filter((e) => new RegExp(`\\b${e}\\b`).test(listed)).filter((e) => {
      const t = spawnSync(ff, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=30", "-frames:v", "3", "-c:v", e, "-f", "null", "-"], { timeout: 8000 });
      return t.status === 0;
    });
    return this.workingEncoders;
  }

  status(): OutputStatus {
    return {
      spout: this.spoutStatus(),
      stream: this.proc ? { ...this.streamInfo, videoBytes: this.videoBytes, audioBytes: this.audioBytes, dropped: this.droppedVideo, log: this.errTail.trim().split(/\r?\n/).slice(-2).join(" ") } : this.streamInfo,
      ddp: { running: !!this.udp, host: this.ddpHost || undefined, pixels: this.ddpPixels || undefined },
      ffmpeg: { path: this.findFfmpeg(), encoders: this.encoders() },
    };
  }

  // ── Stream ───────────────────────────────────────────────────────────────
  startStream(o: { kind: "srt" | "rtmp"; url: string; width: number; height: number; fps: number; video: "h264" | "rgba"; audio: boolean }): OutputStatus {
    this.stopStream();
    const ff = this.findFfmpeg();
    if (!ff) throw new Error("ffmpeg not found. Install it (winget install ffmpeg / brew install ffmpeg) or put it in the app's resources folder.");
    if (!/^(srt|rtmps?):\/\//.test(o.url)) throw new Error("The URL must start with srt://, rtmp:// or rtmps://");
    const encoder = o.video === "rgba" ? this.encoders()[0] ?? "libx264" : "copy";
    const args = buildFfmpegArgs({ kind: o.kind, url: o.url }, { video: o.video, width: o.width, height: o.height, fps: o.fps, audio: o.audio ? { sampleRate: 48000, channels: 2 } : undefined }, encoder === "copy" ? "libx264" : encoder);
    const proc = spawn(ff, args, { stdio: o.audio ? ["pipe", "ignore", "pipe", "pipe"] : ["pipe", "ignore", "pipe"], windowsHide: true });
    this.errTail = "";
    this.videoBytes = this.audioBytes = this.droppedVideo = 0;
    proc.stderr?.on("data", (d: Buffer) => (this.errTail = (this.errTail + d.toString()).slice(-2000)));
    proc.stdin?.on("drain", () => (this.videoBackpressure = false));
    proc.stdin?.on("error", () => undefined);
    proc.on("exit", (code) => {
      if (this.proc === proc) {
        this.proc = null;
        this.streamInfo = { running: false, detail: code ? `ffmpeg stopped (${code}): ${this.errTail.trim().split(/\r?\n/).slice(-3).join(" ")}` : undefined };
      }
    });
    this.proc = proc;
    this.streamInfo = { running: true, kind: o.kind, encoder: encoder === "copy" ? "WebCodecs H.264 (remux)" : encoder };
    return this.status();
  }

  /** Video data from the renderer: dropped (counted) while ffmpeg's stdin is backed up. */
  writeVideo(data: Uint8Array): void {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) return;
    if (this.videoBackpressure) {
      this.droppedVideo++;
      return;
    }
    this.videoBytes += data.byteLength;
    if (!stdin.write(data)) this.videoBackpressure = true;
  }

  writeAudio(data: Uint8Array): void {
    const pipe = this.proc?.stdio[3] as NodeJS.WritableStream | undefined;
    if (pipe && "write" in pipe) {
      this.audioBytes += data.byteLength;
      pipe.write(data);
    }
  }

  stopStream(): OutputStatus {
    const p = this.proc;
    this.proc = null;
    if (p) {
      p.stdin?.end();
      setTimeout(() => p.exitCode === null && p.kill(), 1500);
    }
    this.streamInfo = { running: false };
    return this.status();
  }

  // ── DDP LEDs ─────────────────────────────────────────────────────────────
  startDdp(o: { host: string; pixels: number }): OutputStatus {
    this.stopDdp();
    if (!/^[\w.:-]+$/.test(o.host)) throw new Error("Invalid controller address");
    this.udp = dgram.createSocket(o.host.includes(":") ? "udp6" : "udp4");
    this.udp.on("error", () => undefined);
    this.ddpHost = o.host;
    this.ddpPixels = o.pixels;
    return this.status();
  }

  sendDdp(rgb: Uint8Array): void {
    if (!this.udp) return;
    for (const p of encodeDdpFrame(rgb, this.ddpSeq++)) this.udp.send(p, DDP_PORT, this.ddpHost);
  }

  stopDdp(): OutputStatus {
    this.udp?.close();
    this.udp = null;
    this.ddpHost = "";
    this.ddpPixels = 0;
    return this.status();
  }

  // ── Spout (Windows) / Syphon (macOS) ─────────────────────────────────────
  private loadAddon(): { name: string; mod: unknown } | null {
    const name = process.platform === "win32" ? "electron-spout" : process.platform === "darwin" ? "node-syphon" : null;
    if (!name) return null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return { name, mod: require(name) };
    } catch {
      return null;
    }
  }

  private spoutStatus(): OutputStatus["spout"] {
    if (process.platform !== "win32" && process.platform !== "darwin") return { available: false, running: false, detail: "Spout / Syphon exist on Windows and macOS only." };
    const addon = this.loadAddon();
    if (!addon)
      return {
        available: false,
        running: false,
        detail: `${process.platform === "win32" ? "Spout2" : "Syphon"} needs the native addon (${process.platform === "win32" ? "electron-spout" : "node-syphon"}), not bundled in this build yet. Use SRT to 127.0.0.1 meanwhile (OBS reads it natively).`,
      };
    return { available: true, running: !!this.spout?.running };
  }

  startSpout(): OutputStatus {
    const st = this.spoutStatus();
    if (!st.available) throw new Error(st.detail);
    // The addon wiring (offscreen BrowserWindow paint -> shared texture) lands with the addon.
    throw new Error("Spout/Syphon sender wiring is not implemented yet.");
  }

  stopSpout(): OutputStatus {
    this.spout = null;
    return this.status();
  }

  dispose(): void {
    this.stopStream();
    this.stopDdp();
  }
}
