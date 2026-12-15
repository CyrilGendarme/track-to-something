/**
 * Mobile audio input -> analysis, all on the device (react-native-audio-api, dev build).
 *
 * - Mic: AudioRecorder delivers 1024-sample mono blocks at 44.1 kHz; each block goes straight
 *   into the shared AnalysisEngine (packages/core).
 * - File: decoded once, played through an AudioBufferSourceNode (looped); every tick the engine
 *   is fed the decoded samples between the last and the current playback position, so analysis
 *   follows what you hear without tapping the native graph.
 *
 * BPM: the three detectors run on the JS thread, one detector per slice (a few ms each on
 * ~11 kHz input), spread over successive ticks so no single frame stalls.
 */
import { AudioContext, AudioManager, AudioRecorder, type AudioBuffer, type AudioBufferSourceNode } from "react-native-audio-api";
import { AnalysisEngine, ALL_DETECTORS, EVENTS, SIGNALS, type BPMEstimate } from "@tts/core";

export type InputKind = "none" | "mic" | "file";

const SAMPLE_RATE = 44100;
const BLOCK = 1024;
const BPM_EVERY_MS = 4000;

export class MobileAudio {
  readonly engine = new AnalysisEngine({ sampleRate: SAMPLE_RATE, runBpmInline: false });
  kind: InputKind = "none";
  fileName: string | null = null;
  /** CPU spent in analysis over the last second, % of one core. */
  cpu = 0;

  private ctx: AudioContext | null = null;
  private recorder: AudioRecorder | null = null;
  private source: AudioBufferSourceNode | null = null;
  private fileBuf: AudioBuffer | null = null;
  private fileMono: Float32Array | null = null;
  private fileStartCtxTime = 0;
  private fileReadPos = 0;
  private busyMs = 0;
  private windowStart = Date.now();
  private lastBpmAt = Date.now();
  private bpmJob: { samples: Float32Array; sampleRate: number; detectors: string[]; out: Record<string, BPMEstimate> } | null = null;

  get signals(): Float32Array {
    return this.engine.signals;
  }
  get events(): Uint32Array {
    return this.engine.eventCounts;
  }
  get key(): string | null {
    return this.engine.key;
  }
  get bpm(): number {
    return this.engine.signals[SIGNALS.findIndex((s) => s.id === "bpm")] ?? 0;
  }

  private context(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    return this.ctx;
  }

  async useMic(): Promise<void> {
    await this.stop();
    const perm = await AudioManager.requestRecordingPermissions();
    if (perm !== "Granted") throw new Error("Microphone permission was refused. Allow it in the system settings.");
    AudioManager.setSystemOptions({ ios: { category: "playAndRecord", mode: "measurement", options: ["defaultToSpeaker", "allowBluetoothA2DP"] } });
    await AudioManager.setAudioSessionActivity(true);
    const rec = new AudioRecorder();
    rec.onAudioReady({ sampleRate: SAMPLE_RATE, bufferLength: BLOCK, channelCount: 1 }, ({ buffer }) => {
      if (this.kind !== "mic") return;
      this.feed(buffer.getChannelData(0));
    });
    const r = await rec.start();
    if (r && "status" in r && r.status === "error") throw new Error(`Could not start the microphone: ${"message" in r ? String(r.message) : "unknown error"}`);
    this.recorder = rec;
    this.kind = "mic";
    this.fileName = null;
  }

  async useFile(uri: string, name: string): Promise<void> {
    await this.stop();
    AudioManager.setSystemOptions({ ios: { category: "playback", mode: "default", options: [] } });
    await AudioManager.setAudioSessionActivity(true);
    const ctx = this.context();
    const buf = await ctx.decodeAudioData(uri);
    const n = buf.length;
    const mono = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < n; i++) mono[i] += ch[i] / buf.numberOfChannels;
    }
    this.fileBuf = buf;
    this.fileMono = mono;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(ctx.destination);
    if (ctx.state === "suspended") await ctx.resume();
    this.fileStartCtxTime = ctx.currentTime;
    this.fileReadPos = 0;
    src.start();
    this.source = src;
    this.kind = "file";
    this.fileName = name;
  }

  /** Call once per rendered frame: file feeding, CPU accounting, sliced BPM. */
  tick(): void {
    if (this.kind === "file" && this.ctx && this.fileMono && this.fileBuf) {
      const mono = this.fileMono;
      const sr = this.fileBuf.sampleRate;
      const target = Math.floor((this.ctx.currentTime - this.fileStartCtxTime) * sr);
      let todo = Math.min(target - this.fileReadPos, sr); // never more than 1 s per tick
      while (todo > 0) {
        const at = this.fileReadPos % mono.length;
        const len = Math.min(todo, mono.length - at);
        this.feed(sr === SAMPLE_RATE ? mono.subarray(at, at + len) : resampleBlock(mono.subarray(at, at + len), sr, SAMPLE_RATE));
        this.fileReadPos += len;
        todo -= len;
      }
      if (target - this.fileReadPos > sr) this.fileReadPos = target;
    }
    this.stepBpm();
    const now = Date.now();
    if (now - this.windowStart >= 1000) {
      this.cpu = (this.busyMs / (now - this.windowStart)) * 100;
      this.busyMs = 0;
      this.windowStart = now;
    }
  }

  private feed(samples: Float32Array): void {
    const t0 = performance.now();
    this.engine.push(samples);
    this.busyMs += performance.now() - t0;
  }

  private stepBpm(): void {
    if (this.kind === "none") return;
    const now = Date.now();
    if (!this.bpmJob) {
      if (now - this.lastBpmAt < BPM_EVERY_MS || this.engine.time < 4) return;
      const { samples, sampleRate } = this.engine.bpmInput();
      this.bpmJob = { samples, sampleRate, detectors: Object.keys(ALL_DETECTORS), out: {} };
      this.lastBpmAt = now;
      return;
    }
    const t0 = performance.now();
    const name = this.bpmJob.detectors.shift();
    if (name) this.bpmJob.out[name] = ALL_DETECTORS[name](this.bpmJob.samples, this.bpmJob.sampleRate, 60, 200);
    if (!this.bpmJob.detectors.length) {
      this.engine.setBpm(this.bpmJob.out);
      this.bpmJob = null;
    }
    this.busyMs += performance.now() - t0;
  }

  async stop(): Promise<void> {
    this.kind = "none";
    try {
      await this.recorder?.stop();
    } catch {
      /* not recording */
    }
    this.recorder = null;
    try {
      this.source?.stop();
    } catch {
      /* not started */
    }
    this.source = null;
    this.fileBuf = null;
    this.fileMono = null;
    this.bpmJob = null;
    this.engine.reset();
  }
}

function resampleBlock(x: Float32Array, from: number, to: number): Float32Array {
  const n = Math.max(1, Math.round((x.length * to) / from));
  const out = new Float32Array(n);
  const step = from / to;
  for (let i = 0; i < n; i++) {
    const p = i * step;
    const i0 = Math.floor(p);
    const f = p - i0;
    const a = x[Math.min(i0, x.length - 1)];
    const b = x[Math.min(i0 + 1, x.length - 1)];
    out[i] = a + (b - a) * f;
  }
  return out;
}

export const EVENT_COUNT = EVENTS.length;
