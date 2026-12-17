/**
 * Output protocols (pure, platform-free): MIDI CC, DDP LED packets, LED strip renderer,
 * ffmpeg command lines for the SRT / RTMP video outputs.
 */
import { parseMidiTarget } from "./controls";

// ─── MIDI CC ─────────────────────────────────────────────────────────────────

/**
 * Turns control values into MIDI CC messages, sending only changed values and at most
 * `maxHz` per CC (MoshPro chokes on floods).
 */
export class MidiCcSender {
  private readonly last = new Map<string, { value: number; at: number }>();
  constructor(private readonly maxHz = 60) {}

  /** Returns raw MIDI messages [status, cc, value] to send now. */
  collect(values: Record<string, number>, nowMs: number): number[][] {
    const out: number[][] = [];
    const minGap = 1000 / this.maxHz;
    for (const key in values) {
      const t = parseMidiTarget(key);
      if (!t) continue;
      const value = Math.max(0, Math.min(127, Math.round(values[key] * 127)));
      const prev = this.last.get(key);
      if (prev && (prev.value === value || nowMs - prev.at < minGap)) continue;
      this.last.set(key, { value, at: nowMs });
      out.push([0xb0 | t.channel, t.cc, value]);
    }
    return out;
  }
}

// ─── DDP (WLED / xLights / FPP / pi_agent) ──────────────────────────────────

export const DDP_PORT = 4048;
const DDP_MAX_DATA = 1440;

/** Splits one RGB frame into DDP v1 packets (PUSH flag on the last). Port of moshpro lights/ddp.py. */
export function encodeDdpFrame(rgb: Uint8Array, sequence: number): Uint8Array[] {
  const seq = (sequence % 15) + 1;
  const packets: Uint8Array[] = [];
  let offset = 0;
  do {
    const len = Math.min(DDP_MAX_DATA, rgb.length - offset);
    const last = offset + len >= rgb.length;
    const p = new Uint8Array(10 + len);
    const dv = new DataView(p.buffer);
    dv.setUint8(0, 0x40 | (last ? 0x01 : 0));
    dv.setUint8(1, seq);
    dv.setUint8(2, 0x0b);
    dv.setUint8(3, 1);
    dv.setUint32(4, offset);
    dv.setUint16(8, len);
    p.set(rgb.subarray(offset, offset + len), 10);
    packets.push(p);
    offset += len;
  } while (offset < rgb.length);
  return packets;
}

export function decodeDdpPacket(p: Uint8Array): { offset: number; data: Uint8Array; push: boolean } {
  if (p.length < 10) throw new Error("packet too short");
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const flags = dv.getUint8(0);
  if ((flags & 0xc0) !== 0x40) throw new Error("not a DDP v1 packet");
  const length = dv.getUint16(8);
  return { offset: dv.getUint32(4), data: p.subarray(10, 10 + length), push: (flags & 1) === 1 };
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const m = ((i % 6) + 6) % 6;
  const [r, g, b] = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][m];
  return [r, g, b];
}

/** LED strip renderer driven by `lights.*` controls (port of moshpro lights/renderer.py). */
export class LedStripRenderer {
  readonly rgb: Uint8Array;
  private chasePos = 0;
  constructor(readonly pixels: number, private readonly rand: () => number = Math.random) {
    this.rgb = new Uint8Array(pixels * 3);
  }

  render(v: Record<string, number>, keyHue: number, dtS: number): Uint8Array {
    const n = this.pixels;
    const intensity = v["lights.intensity"] ?? 1;
    const hue = ((v["lights.hue"] ?? 0) + keyHue) % 1;
    const sat = v["lights.saturation"] ?? 1;
    const fill = v["lights.fill"] ?? 1;
    const chase = v["lights.chase"] ?? 0;
    const sparkle = v["lights.sparkle"] ?? 0;
    const strobe = v["lights.strobe"] ?? 0;
    this.chasePos = (this.chasePos + dtS * chase * 2) % 1;
    const [r0, g0, b0] = hsvToRgb(hue, sat, 1);
    const centre = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const dist = n > 1 ? Math.abs(i - centre) / centre : 0;
      let level = dist <= fill ? intensity : 0;
      if (chase > 0) level *= 0.5 + 0.5 * Math.sin(2 * Math.PI * (i / n - this.chasePos) * 3);
      let r = r0 * level;
      let g = g0 * level;
      let b = b0 * level;
      if (sparkle > 0 && this.rand() < sparkle * 0.08) r = g = b = 1;
      if (strobe > 0) {
        r += (1 - r) * strobe;
        g += (1 - g) * strobe;
        b += (1 - b) * strobe;
      }
      this.rgb[i * 3] = Math.round(Math.min(1, r) * 255);
      this.rgb[i * 3 + 1] = Math.round(Math.min(1, g) * 255);
      this.rgb[i * 3 + 2] = Math.round(Math.min(1, b) * 255);
    }
    return this.rgb;
  }
}

// ─── Video streams (ffmpeg sidecar, desktop) ────────────────────────────────

/** The network video formats (plan §5). */
export const STREAM_FORMATS = {
  srt: { width: 1920, height: 1080, fps: 60, bitrateKbps: 8000, gopSeconds: 1, bFrames: 0, latencyMs: 80 },
  rtmp: { width: 1920, height: 1080, fps: 60, bitrateKbps: 6000, gopSeconds: 2, bFrames: 0, audioKbps: 160 },
  rtmp720: { width: 1280, height: 720, fps: 60, bitrateKbps: 4500, gopSeconds: 2, bFrames: 0, audioKbps: 160 },
} as const;

export type HwEncoder = "h264_nvenc" | "h264_amf" | "h264_qsv" | "h264_videotoolbox" | "libx264";
export const ENCODER_PREFERENCE: HwEncoder[] = ["h264_nvenc", "h264_amf", "h264_qsv", "h264_videotoolbox", "libx264"];

/** Picks the first hardware encoder present in `ffmpeg -encoders` output. */
export function pickEncoder(ffmpegEncodersOutput: string): HwEncoder {
  for (const e of ENCODER_PREFERENCE) if (new RegExp(`\\b${e}\\b`).test(ffmpegEncodersOutput)) return e;
  return "libx264";
}

function encoderArgs(enc: HwEncoder, kbps: number, fps: number, gopS: number): string[] {
  const gop = String(Math.round(fps * gopS));
  const rate = [`-b:v`, `${kbps}k`, `-maxrate`, `${kbps}k`, `-bufsize`, `${kbps}k`, "-g", gop, "-keyint_min", gop, "-bf", "0"];
  switch (enc) {
    case "h264_nvenc":
      return ["-c:v", enc, "-preset", "p4", "-tune", "ll", "-rc", "cbr", "-zerolatency", "1", ...rate];
    case "h264_amf":
      return ["-c:v", enc, "-usage", "ultralowlatency", "-rc", "cbr", ...rate];
    case "h264_qsv":
      return ["-c:v", enc, "-preset", "veryfast", "-low_power", "1", ...rate];
    case "h264_videotoolbox":
      return ["-c:v", enc, "-realtime", "1", "-allow_sw", "1", ...rate];
    default:
      return ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-x264-params", "nal-hrd=cbr", ...rate];
  }
}

export interface StreamInput {
  /** "h264": Annex-B H.264 already encoded by WebCodecs (copied, no re-encode). "rgba": raw frames. */
  video: "h264" | "rgba";
  width: number;
  height: number;
  fps: number;
  /** Raw s16le PCM on pipe:3 (RTMP needs audio). */
  audio?: { sampleRate: number; channels: number };
}

export function srtUrl(host: string, port: number, latencyMs: number, mode: "caller" | "listener" = "caller", streamId?: string): string {
  let q = `mode=${mode}&latency=${latencyMs * 1000}&pkt_size=1316`;
  if (streamId) q += `&streamid=${encodeURIComponent(streamId)}`;
  return `srt://${host}:${port}?${q}`;
}

/** ffmpeg arguments: stdin video (+ pipe:3 audio) -> MPEG-TS over SRT or FLV over RTMP(S). */
export function buildFfmpegArgs(target: { kind: "srt" | "rtmp"; url: string }, input: StreamInput, encoder: HwEncoder = "libx264"): string[] {
  const fmt = target.kind === "srt" ? STREAM_FORMATS.srt : input.height <= 720 ? STREAM_FORMATS.rtmp720 : STREAM_FORMATS.rtmp;
  const args = ["-hide_banner", "-loglevel", "warning", "-fflags", "nobuffer", "-probesize", "32", "-analyzeduration", "0"];
  if (input.video === "h264") args.push("-f", "h264", "-framerate", String(input.fps), "-i", "pipe:0");
  else args.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${input.width}x${input.height}`, "-framerate", String(input.fps), "-i", "pipe:0");
  if (input.audio) args.push("-f", "s16le", "-ar", String(input.audio.sampleRate), "-ac", String(input.audio.channels), "-i", "pipe:3");
  args.push("-map", "0:v");
  if (input.audio) args.push("-map", "1:a");
  if (input.video === "h264") args.push("-c:v", "copy");
  else args.push(...encoderArgs(encoder, fmt.bitrateKbps, input.fps, fmt.gopSeconds), "-pix_fmt", "yuv420p");
  if (input.audio) args.push("-c:a", "aac", "-b:a", `${"audioKbps" in fmt ? fmt.audioKbps : 160}k`);
  if (target.kind === "srt") args.push("-f", "mpegts", "-mpegts_flags", "resend_headers", target.url);
  else args.push("-f", "flv", target.url);
  return args;
}

/** WebCodecs VideoEncoder config matching the SRT/RTMP format (hardware preferred, no B-frames). */
export function webCodecsH264Config(kind: "srt" | "rtmp", width: number, height: number, fps: number) {
  const fmt = kind === "srt" ? STREAM_FORMATS.srt : STREAM_FORMATS.rtmp;
  return {
    codec: "avc1.640032", // High profile, level 5.0 (1080p60)
    width,
    height,
    framerate: fps,
    bitrate: fmt.bitrateKbps * 1000,
    bitrateMode: "constant" as const,
    latencyMode: "realtime" as const,
    hardwareAcceleration: "prefer-hardware" as const,
    avc: { format: "annexb" as const },
    keyframeEveryFrames: Math.round(fps * fmt.gopSeconds),
  };
}
