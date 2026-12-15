/// <reference lib="es2022" />
/**
 * AudioWorklet: mixes the input to mono and hands it to the analysis worker.
 * With a SharedArrayBuffer ring (cross-origin isolated) it writes straight into shared memory;
 * otherwise it posts 1024-sample batches over its port (transferred, no copy).
 */
import { AudioRing } from "@tts/core";

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

const BATCH = 1024;

class CaptureProcessor extends AudioWorkletProcessor {
  private ring: AudioRing | null = null;
  private batch = new Float32Array(BATCH);
  private fill = 0;
  private mono = new Float32Array(128);

  constructor(options: { processorOptions?: { ring?: SharedArrayBuffer } }) {
    super();
    const sab = options?.processorOptions?.ring;
    if (sab) this.ring = new AudioRing(sab);
    this.port.postMessage({ type: "ready", sampleRate, shared: !!sab });
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const n = input[0].length;
    if (this.mono.length !== n) this.mono = new Float32Array(n);
    const m = this.mono;
    const ch = input.length;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < ch; c++) s += input[c][i];
      m[i] = s / ch;
    }
    if (this.ring) {
      this.ring.write(m);
      return true;
    }
    for (let i = 0; i < n; i++) {
      this.batch[this.fill++] = m[i];
      if (this.fill === BATCH) {
        this.port.postMessage(this.batch, [this.batch.buffer]);
        this.batch = new Float32Array(BATCH);
        this.fill = 0;
      }
    }
    return true;
  }
}

registerProcessor("tts-capture", CaptureProcessor);
