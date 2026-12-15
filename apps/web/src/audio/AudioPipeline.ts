/**
 * Audio input -> AudioWorklet -> analysis Worker -> SignalBlock read by the render loop.
 *
 * Sources: microphone / line in, an audio file (played to the speakers too), or tab / system
 * audio (getDisplayMedia; on desktop the Electron main process grants loopback audio).
 */
import { AudioRing, EVENT_COUNT, SIGNAL_COUNT, SignalBlock, codeToKey } from "@tts/core";
import workletUrl from "./capture.worklet.ts?worker&url";
import AnalysisWorker from "./analysis.worker.ts?worker";

export type SourceKind = "mic" | "file" | "system";

export interface PipelineStats {
  cpu: number;
  shared: boolean;
  sampleRate: number;
  latencyMs: number;
  bpmEstimates?: Record<string, { bpm: number | null; confidence: number }>;
}

export class AudioPipeline {
  readonly ctx: AudioContext;
  readonly signals = new Float32Array(SIGNAL_COUNT);
  readonly events = new Uint32Array(EVENT_COUNT);
  key: string | null = null;
  stats: PipelineStats;
  /** Everything audible (file playback) is also routed here, for recordings. */
  readonly recordDest: MediaStreamAudioDestinationNode;

  private readonly block: SignalBlock;
  private readonly shared: boolean;
  private worker!: Worker;
  private node!: AudioWorkletNode;
  private source: AudioNode | null = null;
  private stream: MediaStream | null = null;
  private media: HTMLAudioElement | null = null;
  private onStats: ((s: PipelineStats) => void) | null = null;

  private constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.shared = typeof SharedArrayBuffer !== "undefined" && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
    this.block = SignalBlock.create(this.shared);
    this.recordDest = ctx.createMediaStreamDestination();
    this.stats = { cpu: 0, shared: this.shared, sampleRate: ctx.sampleRate, latencyMs: 0 };
  }

  static async create(): Promise<AudioPipeline> {
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const p = new AudioPipeline(ctx);
    await p.init();
    return p;
  }

  private async init(): Promise<void> {
    await this.ctx.audioWorklet.addModule(workletUrl);
    const ring = this.shared ? AudioRing.create(this.ctx.sampleRate * 2, true) : null;
    this.node = new AudioWorkletNode(this.ctx, "tts-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: "explicit",
      processorOptions: ring ? { ring: ring.buffer } : {},
    });
    this.worker = new AnalysisWorker();
    const channel = new MessageChannel();
    this.worker.postMessage(
      { type: "init", sampleRate: this.ctx.sampleRate, ring: ring?.buffer, signals: this.shared ? this.block.buffer : undefined, port: ring ? undefined : channel.port2 },
      ring ? [] : [channel.port2],
    );
    if (!ring) {
      // No shared memory: the worklet posts batches straight to the worker through this channel.
      this.node.port.onmessage = (e) => {
        if (e.data instanceof Float32Array) channel.port1.postMessage(e.data, [e.data.buffer]);
      };
    }
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === "frame") {
        this.signals.set(m.signals);
        this.events.set(m.events);
        this.key = m.key;
      } else if (m.type === "stats") {
        this.stats = {
          ...this.stats,
          cpu: m.cpu,
          bpmEstimates: m.bpmEstimates ?? this.stats.bpmEstimates,
          latencyMs: ((this.ctx.baseLatency ?? 0) + ((this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0)) * 1000,
        };
        this.onStats?.(this.stats);
      }
    };
  }

  subscribeStats(fn: (s: PipelineStats) => void): () => void {
    this.onStats = fn;
    return () => {
      if (this.onStats === fn) this.onStats = null;
    };
  }

  /** Copies the latest frame into `signals` / `events`. Call once per rendered frame. */
  poll(): void {
    if (this.shared) {
      const r = this.block.read(this.signals, this.events);
      this.key = codeToKey(r.keyCode);
    }
  }

  private detach(): void {
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.media) {
      this.media.pause();
      this.media.src = "";
      this.media = null;
    }
  }

  async useMic(deviceId?: string): Promise<void> {
    this.detach();
    await this.ctx.resume();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
    });
    this.connect(this.ctx.createMediaStreamSource(this.stream));
  }

  /** Tab audio in browsers; system loopback audio in the desktop app. */
  async useSystem(): Promise<void> {
    this.detach();
    await this.ctx.resume();
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } as MediaTrackConstraints });
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!stream.getAudioTracks().length) throw new Error("No audio was shared. Tick “Share audio” in the picker.");
    this.stream = stream;
    this.connect(this.ctx.createMediaStreamSource(stream));
  }

  async useFile(file: File | string): Promise<HTMLAudioElement> {
    this.detach();
    await this.ctx.resume();
    const el = new Audio();
    el.crossOrigin = "anonymous";
    el.src = typeof file === "string" ? file : URL.createObjectURL(file);
    el.loop = true;
    this.media = el;
    const src = this.ctx.createMediaElementSource(el);
    src.connect(this.ctx.destination);
    src.connect(this.recordDest);
    this.connect(src);
    await el.play();
    return el;
  }

  private connect(src: AudioNode): void {
    this.source = src;
    src.connect(this.node);
    this.worker.postMessage({ type: "reset" });
  }

  get mediaElement(): HTMLAudioElement | null {
    return this.media;
  }

  async listInputs(): Promise<MediaDeviceInfo[]> {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "audioinput");
  }

  stop(): void {
    this.detach();
  }

  dispose(): void {
    this.detach();
    this.worker.terminate();
    void this.ctx.close();
  }
}
