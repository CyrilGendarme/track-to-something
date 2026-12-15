/// <reference lib="webworker" />
/**
 * Analysis worker: pulls mono audio (shared ring or posted batches), runs the core
 * AnalysisEngine and publishes signals/events into the SignalBlock (shared or posted).
 */
import { AnalysisEngine, AudioRing, SignalBlock, keyToCode, type BPMEstimate } from "@tts/core";
import BpmWorker from "./bpm.worker.ts?worker";

declare const self: DedicatedWorkerGlobalScope;

interface InitMsg {
  type: "init";
  sampleRate: number;
  ring?: SharedArrayBuffer;
  signals?: SharedArrayBuffer;
  port?: MessagePort;
}

let engine: AnalysisEngine | null = null;
let block: SignalBlock | null = null;
let shared = false;
let busyMs = 0;
let audioMs = 0;
let lastStats = performance.now();
let lastBpmSent = 0;
// BPM consensus runs in a nested worker every BPM_INTERVAL_S (its CPU is counted in `bpmMs`).
const BPM_INTERVAL_S = 3;
let bpmWorker: Worker | null = null;
let bpmBusy = false;
let lastBpmAt = -1e9;
let bpmMs = 0;

function publish(): void {
  if (!engine || !block) return;
  block.publish(engine.signals, engine.eventCounts, keyToCode(engine.key));
  if (!shared) {
    self.postMessage({ type: "frame", signals: engine.signals.slice(), events: engine.eventCounts.slice(), key: engine.key });
  }
}

function feed(samples: Float32Array): void {
  if (!engine) return;
  const t0 = performance.now();
  engine.push(samples);
  publish();
  if (bpmWorker && !bpmBusy && engine.time - lastBpmAt >= BPM_INTERVAL_S && engine.time > 4) {
    lastBpmAt = engine.time;
    bpmBusy = true;
    const input = engine.bpmInput();
    bpmWorker.postMessage(input, [input.samples.buffer]);
  }
  busyMs += performance.now() - t0;
  audioMs += (samples.length / engine.sampleRate) * 1000;
  const now = performance.now();
  if (now - lastStats > 1000) {
    const est = engine.bpmEstimates as Record<string, BPMEstimate>;
    self.postMessage({
      type: "stats",
      // Share of one CPU core spent on analysis (busy time / audio time).
      cpu: audioMs > 0 ? (busyMs + bpmMs) / audioMs : 0,
      key: engine.key,
      bpmEstimates: engine.time - lastBpmSent > 0 ? Object.fromEntries(Object.entries(est).map(([k, e]) => [k, { bpm: e.bpm, confidence: e.confidence }])) : undefined,
    });
    lastBpmSent = engine.time;
    busyMs = audioMs = bpmMs = 0;
    lastStats = now;
  }
}

async function pump(ring: AudioRing): Promise<void> {
  const buf = new Float32Array(4096);
  for (;;) {
    const n = ring.read(buf);
    if (n > 0) feed(buf.subarray(0, n));
    else await new Promise((r) => setTimeout(r, 4));
  }
}

self.onmessage = (e: MessageEvent<InitMsg | { type: "reset" }>) => {
  const msg = e.data;
  if (msg.type === "reset") {
    engine?.reset();
    return;
  }
  if (msg.type !== "init") return;
  engine = new AnalysisEngine({ sampleRate: msg.sampleRate, runBpmInline: false });
  bpmWorker = new BpmWorker();
  bpmWorker.onmessage = (ev: MessageEvent<{ estimates: Record<string, BPMEstimate>; ms: number }>) => {
    bpmBusy = false;
    bpmMs += ev.data.ms;
    engine?.setBpm(ev.data.estimates);
  };
  shared = !!(msg.ring && msg.signals);
  block = msg.signals ? new SignalBlock(msg.signals) : SignalBlock.create(false);
  if (msg.ring) void pump(new AudioRing(msg.ring));
  if (msg.port) {
    msg.port.onmessage = (ev: MessageEvent) => {
      if (ev.data instanceof Float32Array) feed(ev.data);
    };
  }
  self.postMessage({ type: "ready", shared });
};
