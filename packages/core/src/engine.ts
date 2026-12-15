/**
 * Real-time analysis engine: push mono samples of any block size, get an AnalysisFrame per hop.
 *
 * Three tiers, as in the Python app (src/analysis/tiers + src/engine/processing_worker.py):
 *   FAST   every hop (256 samples, ~5.8 ms @ 44.1 kHz): instant energy, band spectral flux,
 *          onset / kick / snare / hi-hat with adaptive thresholds (mean + k·std).
 *   MEDIUM every hop with ~25 ms smoothing: bass / mid / high energy (each relative to its own
 *          decaying peak, so it adapts to loudness), brightness (centroid), deltas.
 *   SLOW   every 150 ms: amplitude, RMS, spectral densities, energy stats / trend, key.
 *   TEMPO  BPM consensus every `bpmIntervalS` on the last `bpmWindowS` (3 detectors), then a
 *          phase-locked beat clock nudged by kicks (beat_phase, beat / bar events).
 *
 * Allocation-free per hop. Cost: ~2-4 µs per hop of FFT + bookkeeping, plus one BPM pass
 * (~5-20 ms on 10 s at 22 kHz) every 2 s, which `runBpmInline: false` lets a caller move to
 * another worker (see `bpmInput()` / `setBpm()`).
 */
import { RealFFT } from "./fft";
import { clamp, clamp01, hann, mean, peakAbs, rms, slope, variance } from "./dsp";
import { analyzeBpm, consensusBpm, type BPMEstimate } from "./bpm";
import { KeyDetector, keyHue } from "./key";
import { EVENT_COUNT, EVENT_INDEX, SIGNAL_COUNT, SIGNAL_INDEX as S, type AnalysisFrame, type EventId } from "./signals";

export interface EngineOptions {
  sampleRate: number;
  hop?: number;
  fftSize?: number;
  slowWindowMs?: number;
  bpmWindowS?: number;
  bpmIntervalS?: number;
  minBpm?: number;
  maxBpm?: number;
  /** Run the BPM detectors inside `push` (default true). */
  runBpmInline?: boolean;
  /** Key detection on/off (costs one 8192 FFT every slow step). */
  key?: boolean;
  silenceThreshold?: number;
}

/** Adaptive onset detector: value > mean + k·std of its recent history, with a refractory gap. */
class AdaptiveOnset {
  private readonly hist: Float64Array;
  private idx = 0;
  private filled = 0;
  private sinceLast = 1e9;
  constructor(size: number, private readonly k: number, private readonly minGapHops: number, private readonly floor: number) {
    this.hist = new Float64Array(size);
  }
  /** Returns strength (0-1) if an onset fired this hop, else 0. */
  step(v: number): number {
    this.sinceLast++;
    let m = 0;
    let sd = 0;
    if (this.filled > 4) {
      let s = 0;
      for (let i = 0; i < this.filled; i++) s += this.hist[i];
      m = s / this.filled;
      let q = 0;
      for (let i = 0; i < this.filled; i++) q += (this.hist[i] - m) ** 2;
      sd = Math.sqrt(q / this.filled);
    }
    this.hist[this.idx] = v;
    this.idx = (this.idx + 1) % this.hist.length;
    if (this.filled < this.hist.length) this.filled++;
    const threshold = Math.max(this.floor, m + this.k * sd);
    if (this.filled > 8 && v > threshold && this.sinceLast >= this.minGapHops) {
      this.sinceLast = 0;
      return clamp01((v - threshold) / (threshold + 1e-9) + 0.5);
    }
    return 0;
  }
  /** Normalised position of v against the threshold (continuous onset strength). */
  level(v: number): number {
    if (this.filled < 4) return 0;
    let s = 0;
    for (let i = 0; i < this.filled; i++) s += this.hist[i];
    const m = s / this.filled;
    return clamp01((v - m) / (m * 3 + 1e-9));
  }
}

/** Decaying-peak normaliser: value / max(recent peak), peak releases over `releaseS`. */
class PeakNormaliser {
  private peak = 1e-6;
  constructor(private readonly release: number) {}
  step(v: number): number {
    this.peak = Math.max(v, this.peak * this.release, 1e-6);
    return clamp01(v / this.peak);
  }
}

export class AnalysisEngine {
  readonly sampleRate: number;
  readonly hop: number;
  readonly fftSize: number;
  readonly signals = new Float32Array(SIGNAL_COUNT);
  readonly eventCounts = new Uint32Array(EVENT_COUNT);
  key: string | null = null;
  bpmEstimates: Record<string, BPMEstimate> = {};

  private readonly opts: Required<EngineOptions>;
  private readonly ring: Float32Array; // last bpmWindowS seconds, mono
  private ringPos = 0;
  private ringFilled = 0;
  private readonly hopBuf: Float32Array;
  private hopFill = 0;
  private readonly frame: Float32Array; // last fftSize samples, contiguous
  private timeS = 0;
  private hopCount = 0;

  private readonly fft: RealFFT;
  private readonly win: Float64Array;
  private readonly mag: Float64Array;
  private readonly prevMag: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly binHz: number;

  private readonly onsetAll: AdaptiveOnset;
  private readonly onsetKick: AdaptiveOnset;
  private readonly onsetSnare: AdaptiveOnset;
  private readonly onsetHat: AdaptiveOnset;
  private readonly normBass: PeakNormaliser;
  private readonly normMid: PeakNormaliser;
  private readonly normHigh: PeakNormaliser;
  private readonly hitDecay: number;
  private readonly smoothMed: number;

  private prevImmediate = 0;
  private prevBass = 0;
  private prevOverall = 0;
  private slowEveryHops: number;
  private readonly energyHist: number[] = [];
  private silent = true;
  private readonly keyDet: KeyDetector | null;

  // Tempo / beat clock
  private bpm = 0;
  private bpmConf = 0;
  private phase = 0;
  private beatIndex = 0;
  private lastBpmAtS = -1e9;
  private kicksSinceBpm = 0;

  constructor(options: EngineOptions) {
    this.opts = {
      hop: 256,
      fftSize: 1024,
      slowWindowMs: 150,
      bpmWindowS: 10,
      bpmIntervalS: 3,
      minBpm: 60,
      maxBpm: 200,
      runBpmInline: true,
      key: true,
      silenceThreshold: 0.003,
      ...options,
    };
    const o = this.opts;
    this.sampleRate = o.sampleRate;
    this.hop = o.hop;
    this.fftSize = o.fftSize;
    this.ring = new Float32Array(Math.ceil(o.bpmWindowS * o.sampleRate));
    this.hopBuf = new Float32Array(o.hop);
    this.frame = new Float32Array(Math.max(o.fftSize, 8192));
    this.fft = new RealFFT(o.fftSize);
    this.win = hann(o.fftSize);
    const bins = o.fftSize / 2 + 1;
    this.mag = new Float64Array(bins);
    this.prevMag = new Float64Array(bins);
    this.re = new Float64Array(bins);
    this.im = new Float64Array(bins);
    this.binHz = o.sampleRate / o.fftSize;
    const hopsPerS = o.sampleRate / o.hop;
    const hist = Math.round(hopsPerS * 1.0);
    this.onsetAll = new AdaptiveOnset(hist, 2.0, Math.round(hopsPerS * 0.05), 1e-4);
    this.onsetKick = new AdaptiveOnset(hist, 1.8, Math.round(hopsPerS * 0.12), 1e-4);
    this.onsetSnare = new AdaptiveOnset(hist, 2.2, Math.round(hopsPerS * 0.09), 1e-4);
    this.onsetHat = new AdaptiveOnset(hist, 2.2, Math.round(hopsPerS * 0.05), 1e-5);
    const release = Math.exp(-1 / (hopsPerS * 3)); // peaks fall by 1/e in 3 s
    this.normBass = new PeakNormaliser(release);
    this.normMid = new PeakNormaliser(release);
    this.normHigh = new PeakNormaliser(release);
    this.hitDecay = Math.exp(-1 / (hopsPerS * 0.06)); // hit envelopes: 1/e in 60 ms
    this.smoothMed = Math.exp(-1 / (hopsPerS * 0.025));
    this.slowEveryHops = Math.max(1, Math.round((o.slowWindowMs / 1000) * hopsPerS));
    this.keyDet = o.key ? new KeyDetector(o.sampleRate) : null;
  }

  get time(): number {
    return this.timeS;
  }

  reset(): void {
    this.ring.fill(0);
    this.ringPos = this.ringFilled = this.hopFill = 0;
    this.signals.fill(0);
    this.bpm = this.bpmConf = this.phase = 0;
    this.key = null;
  }

  /**
   * Feeds mono samples. Calls `onFrame` after every hop (optional: signals/eventCounts are
   * also readable directly). Returns the number of hops processed.
   */
  push(samples: ArrayLike<number>, onFrame?: (f: AnalysisFrame) => void): number {
    let hops = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      this.hopBuf[this.hopFill++] = v;
      this.ring[this.ringPos] = v;
      this.ringPos = (this.ringPos + 1) % this.ring.length;
      if (this.ringFilled < this.ring.length) this.ringFilled++;
      if (this.hopFill === this.hop) {
        this.hopFill = 0;
        this.processHop();
        hops++;
        onFrame?.(this.snapshot());
      }
    }
    return hops;
  }

  snapshot(): AnalysisFrame {
    return { timeS: this.timeS, signals: this.signals, eventCounts: this.eventCounts, key: this.key };
  }

  private fire(e: EventId): void {
    this.eventCounts[EVENT_INDEX[e]]++;
  }

  /** Copies the latest `n` samples of the ring into `this.frame` (contiguous, oldest first). */
  private latest(n: number): Float32Array {
    const out = this.frame.subarray(this.frame.length - n);
    const len = this.ring.length;
    let p = (this.ringPos - n + len * 2) % len;
    for (let i = 0; i < n; i++) {
      out[i] = this.ring[p];
      p = p + 1 === len ? 0 : p + 1;
    }
    return out;
  }

  /** The last `bpmWindowS` seconds, decimated to ~11 kHz (box filter; enough for tempo). */
  bpmInput(): { samples: Float32Array; sampleRate: number } {
    const n = this.ringFilled;
    const factor = Math.max(1, Math.round(this.sampleRate / 11025));
    const out = new Float32Array(Math.floor(n / factor));
    const len = this.ring.length;
    let p = (this.ringPos - n + len) % len;
    for (let i = 0; i < out.length; i++) {
      let s = 0;
      for (let f = 0; f < factor; f++) {
        s += this.ring[p];
        p = p + 1 === len ? 0 : p + 1;
      }
      out[i] = s / factor;
    }
    return { samples: out, sampleRate: this.sampleRate / factor };
  }

  /** Feeds a BPM consensus computed elsewhere. */
  setBpm(estimates: Record<string, BPMEstimate>): void {
    this.bpmEstimates = estimates;
    const [bpm, conf] = consensusBpm(estimates);
    if (bpm && bpm > 0) {
      // Keep the clock continuous: only snap when the tempo really moved.
      this.bpm = this.bpm && Math.abs(bpm - this.bpm) < 1.5 ? this.bpm * 0.6 + bpm * 0.4 : bpm;
      this.bpmConf = conf;
    } else {
      this.bpmConf *= 0.8;
    }
    this.kicksSinceBpm = 0;
  }

  private processHop(): void {
    const o = this.opts;
    const sr = this.sampleRate;
    const dt = this.hop / sr;
    this.timeS += dt;
    this.hopCount++;
    const sig = this.signals;

    // ── FAST ──────────────────────────────────────────────────────────────
    const fastN = Math.min(this.ringFilled, Math.round(sr * 0.01));
    const frame = this.latest(this.fftSize);
    const immediate = clamp01(rms(frame, this.fftSize - fastN, this.fftSize) * 2);
    this.fft.forward(frame, this.re, this.im, this.win);
    const mag = this.mag;
    let total = 0;
    let centroidNum = 0;
    let fluxAll = 0;
    let fluxKick = 0;
    let fluxSnare = 0;
    let fluxHat = 0;
    let eBass = 0;
    let eMid = 0;
    let eHigh = 0;
    let sumBass = 0;
    let sumMid = 0;
    let sumHigh = 0;
    for (let k = 1; k < mag.length; k++) {
      const re = this.re[k];
      const im = this.im[k];
      const m = Math.sqrt(re * re + im * im);
      mag[k] = m;
      const f = k * this.binHz;
      // prevMag holds log-compressed magnitudes of the previous hop.
      const lm = Math.log1p(100 * m);
      const d = lm - this.prevMag[k];
      this.prevMag[k] = lm;
      const pos = d > 0 ? d : 0;
      fluxAll += pos;
      if (f >= 30 && f <= 150) fluxKick += pos;
      else if (f >= 180 && f <= 4000) fluxSnare += pos;
      else if (f >= 6000) fluxHat += pos;
      const p = m * m;
      total += m;
      centroidNum += f * m;
      if (f >= 20 && f < 400) {
        eBass += p;
        sumBass += m;
      } else if (f >= 400 && f < 3600) {
        eMid += p;
        sumMid += m;
      } else if (f >= 3600) {
        eHigh += p;
        sumHigh += m;
      }
    }

    const onsetHit = this.onsetAll.step(fluxAll);
    const kickHit = this.onsetKick.step(fluxKick);
    const snareHit = this.onsetSnare.step(fluxSnare);
    const hatHit = this.onsetHat.step(fluxHat);
    const silent = immediate < o.silenceThreshold;
    const gate = silent ? 0 : 1;

    sig[S.immediate_energy] = immediate;
    sig[S.onset_strength] = gate * this.onsetAll.level(fluxAll);
    const decay = this.hitDecay;
    sig[S.kick] = Math.max(sig[S.kick] * decay, gate * kickHit);
    sig[S.snare] = Math.max(sig[S.snare] * decay, gate * snareHit);
    sig[S.hihat] = Math.max(sig[S.hihat] * decay, gate * hatHit);
    sig[S.percussive_peak] = Math.max(sig[S.percussive_peak] * decay, gate * Math.max(kickHit, snareHit, onsetHit) * Math.min(1, immediate * 4));
    if (!silent) {
      if (onsetHit) this.fire("onset");
      if (kickHit) {
        this.fire("kick");
        this.kicksSinceBpm++;
      }
      if (snareHit) this.fire("snare");
      if (hatHit) this.fire("hihat");
    }
    const dImm = (immediate - this.prevImmediate) / dt;
    if (dImm > 25 && immediate > 0.2) this.fire("energy_spike");
    if (dImm < -25 && this.prevImmediate > 0.2) this.fire("energy_drop");
    this.prevImmediate = immediate;

    // ── MEDIUM ────────────────────────────────────────────────────────────
    const a = this.smoothMed;
    const nb = this.normBass.step(Math.sqrt(eBass));
    const nm = this.normMid.step(Math.sqrt(eMid));
    const nh = this.normHigh.step(Math.sqrt(eHigh));
    const bass = gate ? sig[S.bass_energy] * a + nb * (1 - a) : sig[S.bass_energy] * a;
    const mid = gate ? sig[S.mid_energy] * a + nm * (1 - a) : sig[S.mid_energy] * a;
    const high = gate ? sig[S.high_energy] * a + nh * (1 - a) : sig[S.high_energy] * a;
    sig[S.bass_energy] = bass;
    sig[S.mid_energy] = mid;
    sig[S.high_energy] = high;
    const centroid = total > 0 ? centroidNum / total : 0;
    const bright = centroid > 0 ? clamp01(Math.log(centroid / 100) / Math.log(8000 / 100)) : 0;
    sig[S.brightness] = sig[S.brightness] * a + bright * (1 - a);
    const overall = Math.max(bass, mid, high);
    sig[S.bass_energy_delta] = clamp((bass - this.prevBass) / dt / 10, -1, 1);
    sig[S.overall_energy_delta] = clamp((overall - this.prevOverall) / dt / 10, -1, 1);
    this.prevBass = bass;
    this.prevOverall = overall;

    // ── SLOW ──────────────────────────────────────────────────────────────
    if (this.hopCount % this.slowEveryHops === 0) this.slowStep(sumBass, sumMid, sumHigh, total, silent);

    // ── TEMPO ─────────────────────────────────────────────────────────────
    if (o.runBpmInline && this.timeS - this.lastBpmAtS >= o.bpmIntervalS && this.ringFilled >= sr * 4) {
      this.lastBpmAtS = this.timeS;
      const { samples, sampleRate } = this.bpmInput();
      this.setBpm(analyzeBpm(samples, sampleRate, o.minBpm, o.maxBpm));
    }
    this.advanceBeatClock(dt, kickHit > 0 && !silent);
    sig[S.bpm] = this.bpm;
    sig[S.bpm_confidence] = this.bpmConf;
    sig[S.beat_phase] = this.phase;
  }

  private slowStep(sumBass: number, sumMid: number, sumHigh: number, total: number, silent: boolean): void {
    const sig = this.signals;
    const n = Math.min(this.ringFilled, Math.round((this.opts.slowWindowMs / 1000) * this.sampleRate));
    const w = this.latest(Math.max(n, 1));
    const amp = clamp01(peakAbs(w));
    const r = clamp01(rms(w));
    sig[S.overall_amplitude] = amp;
    sig[S.rms] = r;
    if (total > 0) {
      sig[S.spectral_density_low] = sumBass / total;
      sig[S.spectral_density_mid] = sumMid / total;
      sig[S.spectral_density_high] = sumHigh / total;
    }
    this.energyHist.push(r);
    if (this.energyHist.length > 10) this.energyHist.shift();
    sig[S.average_energy] = mean(this.energyHist);
    sig[S.energy_variance] = clamp01(variance(this.energyHist));
    sig[S.energy_trend] = this.energyHist.length > 2 ? clamp(slope(this.energyHist.slice(-3)) * 10, -1, 1) : 0;

    if (silent !== this.silent) {
      this.fire(silent ? "silence_started" : "silence_ended");
      this.silent = silent;
    }
    if (this.keyDet && !silent && this.ringFilled >= this.keyDet.nFft) {
      const x = this.latest(this.keyDet.nFft);
      const raw = this.keyDet.detect(x);
      const sm = this.keyDet.smooth(raw.key, raw.confidence);
      if (sm.key && sm.key !== this.key) {
        if (this.key) this.fire("key_change");
        this.key = sm.key;
      }
      sig[S.key_confidence] = sm.confidence;
      sig[S.key_hue] = keyHue(this.key);
    }
  }

  /** Beat clock: phase advances at the consensus BPM; kicks near a beat pull it into phase. */
  private advanceBeatClock(dt: number, kick: boolean): void {
    if (this.bpm <= 0 || this.bpmConf < 0.15) {
      // No tempo lock yet: kicks are the beats.
      if (kick) {
        this.fire("beat");
        if (++this.beatIndex % 4 === 0) this.fire("bar");
        this.phase = 0;
      } else {
        this.phase = Math.min(0.999, this.phase + dt * 2);
      }
      return;
    }
    this.phase += (dt * this.bpm) / 60;
    if (kick) {
      // Error to the nearest beat, in beats (-0.5..0.5). Only correct near a beat.
      const err = this.phase > 0.5 ? this.phase - 1 : this.phase;
      if (Math.abs(err) < 0.25) this.phase -= err * 0.35;
    }
    if (this.phase >= 1) {
      this.phase -= 1;
      this.fire("beat");
      if (++this.beatIndex % 4 === 0) this.fire("bar");
    } else if (this.phase < 0) this.phase += 1;
  }
}
