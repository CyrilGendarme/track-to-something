/// <reference lib="webworker" />
/** BPM worker: runs the three detectors on the last 10 s (≈11 kHz) so the analysis worker never stalls. */
import { analyzeBpm } from "@tts/core";

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = (e: MessageEvent<{ samples: Float32Array; sampleRate: number }>) => {
  const t0 = performance.now();
  const estimates = analyzeBpm(e.data.samples, e.data.sampleRate);
  self.postMessage({ estimates, ms: performance.now() - t0 });
};
