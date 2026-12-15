/**
 * Independent BPM detectors + consensus, ported from `src/analysis/bpm_detectors.py`.
 *
 * - dynamic_kick_band: find the loudest low-frequency peak (the kick's pitch), narrow
 *   band-pass around it, autocorrelate the onset envelope.
 * - comb_filter_bank: score every candidate BPM (0.5 BPM grid) with the normalised lagged
 *   autocorrelation of the loudness envelope; robust to octave errors.
 * - onset_dp_tracker: replaces librosa.beat_track: spectral-flux onset envelope, tempo
 *   from a log-Gaussian weighted autocorrelation, then Ellis' dynamic-programming beat
 *   tracker; confidence = regularity of the tracked beats.
 *
 * All share `(y, sr, minBpm, maxBpm) => BPMEstimate`, so they can run in parallel workers.
 */
import { RealFFT } from "./fft";
import {
  autocorrelation,
  butterBandpassSOS,
  clamp01,
  energyEnvelope,
  hann,
  mean,
  onsetEnvelope,
  sosFiltFilt,
  welch,
  type Samples,
} from "./dsp";

export const DEFAULT_MIN_BPM = 60;
export const DEFAULT_MAX_BPM = 200;
/** Double tempo wins when its periodicity is at least this fraction of the slower one's. */
export const METRICAL_RATIO = 0.4;

export interface BPMEstimate {
  method: string;
  bpm: number | null;
  /** 0-1, method-specific but roughly comparable. */
  confidence: number;
  available?: boolean;
  error?: string;
  extra?: Record<string, number>;
}

export type DetectorFn = (y: Samples, sr: number, minBpm: number, maxBpm: number) => BPMEstimate;

/** Best periodicity of `envelope` within [minBpm, maxBpm]; only true local maxima count. */
export function autocorrelationBpm(envelope: Float64Array, rate: number, minBpm: number, maxBpm: number): [number | null, number] {
  const m = mean(envelope);
  const env = new Float64Array(envelope.length);
  let energy = 0;
  for (let i = 0; i < env.length; i++) {
    env[i] = envelope[i] - m;
    energy += env[i] * env[i];
  }
  if (energy <= 1e-12) return [null, 0];
  const ac = autocorrelation(env);
  const minLag = Math.max(1, Math.floor((rate * 60) / maxBpm));
  const maxLag = Math.min(Math.floor((rate * 60) / minBpm), ac.length - 2);
  if (minLag >= maxLag || maxLag - minLag + 1 < 3) return [null, 0];

  let bestIdx = -1;
  let bestVal = -Infinity;
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (ac[lag] > ac[lag - 1] && ac[lag] > ac[lag + 1] && ac[lag] > bestVal) {
      bestVal = ac[lag];
      bestIdx = lag;
    }
  }
  if (bestIdx < 0 || bestVal <= 0) return [null, 0];
  // Metrical level: prefer the half lag (double tempo) while it is still a clear local peak.
  while (bestIdx / 2 > minLag) {
    const h = Math.round(bestIdx / 2);
    let c = h;
    for (const j of [h - 1, h + 1]) if (ac[j] > ac[c]) c = j;
    const isPeak = ac[c] > ac[c - 1] && ac[c] > ac[c + 1];
    if (!isPeak || ac[c] < METRICAL_RATIO * bestVal) break;
    bestIdx = c;
    bestVal = ac[c];
  }
  const y0 = ac[bestIdx - 1];
  const y1 = ac[bestIdx];
  const y2 = ac[bestIdx + 1];
  const denom = y0 - 2 * y1 + y2;
  const delta = denom !== 0 ? (0.5 * (y0 - y2)) / denom : 0;
  const lag = bestIdx + delta;
  if (lag <= 0) return [null, 0];
  return [(60 * rate) / lag, clamp01(bestVal / energy)];
}

export function detectDynamicKickBand(y: Samples, sr: number, minBpm = DEFAULT_MIN_BPM, maxBpm = DEFAULT_MAX_BPM, searchLowHz = 30, searchHighHz = 180): BPMEstimate {
  const method = "dynamic_kick_band";
  try {
    if (y.length < sr * 2) return { method, bpm: null, confidence: 0, error: "need >= 2s of audio" };
    const [freqs, psd] = welch(y, sr, Math.min(y.length, 8192));
    let peakFreq = -1;
    let peakVal = -Infinity;
    for (let k = 0; k < freqs.length; k++) {
      if (freqs[k] >= searchLowHz && freqs[k] <= searchHighHz && psd[k] > peakVal) {
        peakVal = psd[k];
        peakFreq = freqs[k];
      }
    }
    if (peakFreq < 0) return { method, bpm: null, confidence: 0, error: "no low-frequency content in range" };
    const bw = Math.max(10, peakFreq * 0.35);
    const low = Math.max(20, peakFreq - bw);
    const high = Math.min(sr / 2 - 1, peakFreq + bw);
    const filtered = sosFiltFilt(butterBandpassSOS(low, high, sr, 4), y);
    const [env, rate] = onsetEnvelope(filtered, sr);
    const [bpm, confidence] = autocorrelationBpm(env, rate, minBpm, maxBpm);
    return { method, bpm, confidence, extra: { kick_frequency_hz: peakFreq, band_low_hz: low, band_high_hz: high } };
  } catch (e) {
    return { method, bpm: null, confidence: 0, error: String(e) };
  }
}

export function detectCombFilterBank(y: Samples, sr: number, minBpm = DEFAULT_MIN_BPM, maxBpm = DEFAULT_MAX_BPM, stepBpm = 0.5): BPMEstimate {
  const method = "comb_filter_bank";
  try {
    if (y.length < sr * 2) return { method, bpm: null, confidence: 0, error: "need >= 2s of audio" };
    const [raw, rate] = energyEnvelope(y, sr);
    const n = raw.length;
    if (n < 10) return { method, bpm: null, confidence: 0, error: "envelope too short" };
    const m = mean(raw);
    const env = new Float64Array(n);
    for (let i = 0; i < n; i++) env[i] = raw[i] - m;
    // Prefix sums of squares make each candidate's norms O(1).
    const sq = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) sq[i + 1] = sq[i] + env[i] * env[i];

    const scoreAt = (bpm: number): number => {
      const lag = Math.round((rate * 60) / bpm);
      if (lag <= 0 || lag >= n - 1) return -1;
      const denom = Math.sqrt(sq[n - lag]) * Math.sqrt(sq[n] - sq[lag]);
      if (denom <= 1e-12) return -1;
      let dot = 0;
      for (let i = 0; i < n - lag; i++) dot += env[i] * env[i + lag];
      return dot / denom;
    };
    let bestBpm = 0;
    let best = -1;
    for (let bpm = minBpm; bpm <= maxBpm + stepBpm / 2; bpm += stepBpm) {
      const score = scoreAt(bpm);
      if (score > best) {
        best = score;
        bestBpm = bpm;
      }
    }
    // Metrical level: a backbeat (snare on 2 and 4) makes the 2-beat period the strongest,
    // so prefer the double tempo whenever it is still a clear pulse on its own.
    while (bestBpm * 2 <= maxBpm) {
      const s2 = scoreAt(bestBpm * 2);
      if (s2 < METRICAL_RATIO * best) break;
      bestBpm *= 2;
      best = s2;
    }
    if (best <= 0) return { method, bpm: null, confidence: 0, error: "no periodic candidate found" };
    return { method, bpm: bestBpm, confidence: clamp01(best) };
  } catch (e) {
    return { method, bpm: null, confidence: 0, error: String(e) };
  }
}

/** Spectral-flux onset strength (log magnitude, half-wave rectified) at sr/hop Hz. */
export function spectralFluxEnvelope(y: Samples, sr: number, nFft = 2048, hop = 512): [Float64Array, number] {
  const fft = new RealFFT(nFft);
  const win = hann(nFft);
  const bins = nFft / 2 + 1;
  const maxBin = Math.min(bins, Math.ceil((8000 * nFft) / sr));
  const nFrames = Math.max(0, Math.floor((y.length - nFft) / hop) + 1);
  const env = new Float64Array(nFrames);
  let prev = new Float64Array(bins);
  let cur = new Float64Array(bins);
  const re = new Float64Array(bins);
  const im = new Float64Array(bins);
  for (let f = 0; f < nFrames; f++) {
    fft.forward(y, re, im, win, f * hop);
    for (let k = 0; k < maxBin; k++) cur[k] = Math.log1p(10 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
    if (f > 0) {
      let s = 0;
      for (let k = 1; k < maxBin; k++) {
        const d = cur[k] - prev[k];
        if (d > 0) s += d;
      }
      env[f] = s;
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return [env, sr / hop];
}

/** Ellis (2007) dynamic-programming beat tracker on an onset envelope. Returns beat frames. */
export function trackBeats(env: Float64Array, rate: number, bpm: number, tightness = 100): number[] {
  const period = (60 * rate) / bpm;
  const n = env.length;
  if (n === 0 || period <= 1) return [];
  const sd = std(env);
  const norm = new Float64Array(n);
  for (let i = 0; i < n; i++) norm[i] = sd > 0 ? env[i] / sd : 0;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(-2 * period);
  const hi = Math.round(-period / 2);
  const pens = new Float64Array(hi - lo + 1);
  for (let o = lo; o <= hi; o++) pens[o - lo] = -tightness * Math.log(-o / period) ** 2;
  for (let i = 0; i < n; i++) {
    let best = -Infinity;
    let arg = -1;
    for (let o = Math.max(lo, -i); o <= hi; o++) {
      const j = i + o;
      const v = score[j] + pens[o - lo];
      if (v > best) {
        best = v;
        arg = j;
      }
    }
    score[i] = norm[i] + (arg >= 0 ? Math.max(0, best) : 0);
    back[i] = arg >= 0 && best > 0 ? arg : -1;
  }
  // Last beat: best score in the final period.
  let last = n - 1;
  let bestScore = -Infinity;
  for (let i = Math.max(0, n - Math.ceil(period)); i < n; i++) {
    if (score[i] > bestScore) {
      bestScore = score[i];
      last = i;
    }
  }
  const beats: number[] = [];
  for (let i = last; i >= 0; i = back[i]) {
    beats.push(i);
    if (back[i] < 0) break;
  }
  return beats.reverse();
}

function std(x: Float64Array): number {
  const m = mean(x);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - m) ** 2;
  return x.length ? Math.sqrt(s / x.length) : 0;
}

/** Tempo from the onset envelope's autocorrelation weighted by a log-Gaussian prior (librosa-like). */
export function priorWeightedTempo(env: Float64Array, rate: number, minBpm: number, maxBpm: number, startBpm = 120, stdOctaves = 1): number | null {
  const m = mean(env);
  const x = new Float64Array(env.length);
  for (let i = 0; i < x.length; i++) x[i] = env[i] - m;
  const ac = autocorrelation(x);
  const minLag = Math.max(1, Math.floor((rate * 60) / maxBpm));
  const maxLag = Math.min(ac.length - 1, Math.ceil((rate * 60) / minBpm));
  let best = -Infinity;
  let bestLag = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * rate) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / startBpm) / stdOctaves) ** 2);
    const v = ac[lag] * w;
    if (v > best) {
      best = v;
      bestLag = lag;
    }
  }
  if (bestLag <= 0 || best <= 0) return null;
  // Metrical level (see comb filter): prefer half the lag while it is still a clear peak.
  while (bestLag / 2 >= minLag) {
    const h = Math.round(bestLag / 2);
    const peak = Math.max(ac[h - 1] ?? 0, ac[h], ac[h + 1] ?? 0);
    if (peak < METRICAL_RATIO * ac[bestLag]) break;
    bestLag = ac[h - 1] === peak ? h - 1 : ac[h + 1] === peak ? h + 1 : h;
  }
  // Parabolic refinement.
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = ac[bestLag - 1];
    const y1 = ac[bestLag];
    const y2 = ac[bestLag + 1];
    const d = y0 - 2 * y1 + y2;
    const delta = d !== 0 ? (0.5 * (y0 - y2)) / d : 0;
    if (Math.abs(delta) < 1) return (60 * rate) / (bestLag + delta);
  }
  return (60 * rate) / bestLag;
}

export function detectOnsetDpTracker(y: Samples, sr: number, minBpm = DEFAULT_MIN_BPM, maxBpm = DEFAULT_MAX_BPM): BPMEstimate {
  const method = "onset_dp_tracker";
  try {
    if (y.length < sr * 2) return { method, bpm: null, confidence: 0, error: "need >= 2s of audio" };
    const [env, rate] = spectralFluxEnvelope(y, sr);
    const startBpm = Math.min(maxBpm, Math.max(minBpm, 120));
    const tempo = priorWeightedTempo(env, rate, minBpm, maxBpm, startBpm);
    if (!tempo) return { method, bpm: null, confidence: 0, error: "no tempo" };
    const beats = trackBeats(env, rate, tempo);
    let confidence = 0.25;
    if (beats.length >= 3) {
      const iv: number[] = [];
      for (let i = 1; i < beats.length; i++) iv.push((beats[i] - beats[i - 1]) / rate);
      const mi = iv.reduce((a, b) => a + b, 0) / iv.length;
      const sdv = Math.sqrt(iv.reduce((a, b) => a + (b - mi) ** 2, 0) / iv.length);
      confidence = clamp01(mi > 0 ? 1 - sdv / mi : 0);
    }
    return { method, bpm: tempo, confidence, extra: { n_beats: beats.length, first_beat_s: beats.length ? beats[0] / rate : -1 } };
  } catch (e) {
    return { method, bpm: null, confidence: 0, error: String(e) };
  }
}

export const ALL_DETECTORS: Record<string, DetectorFn> = {
  dynamic_kick_band: detectDynamicKickBand,
  comb_filter_bank: detectCombFilterBank,
  onset_dp_tracker: detectOnsetDpTracker,
};

/** Runs every detector on the same window (sequentially; workers can fan them out). */
export function analyzeBpm(y: Samples, sr: number, minBpm = DEFAULT_MIN_BPM, maxBpm = DEFAULT_MAX_BPM, detectors = ALL_DETECTORS): Record<string, BPMEstimate> {
  const out: Record<string, BPMEstimate> = {};
  for (const [name, fn] of Object.entries(detectors)) {
    try {
      out[name] = fn(y, sr, minBpm, maxBpm);
    } catch (e) {
      out[name] = { method: name, bpm: null, confidence: 0, error: String(e) };
    }
  }
  return out;
}

const same = (a: number, b: number, tol = 0.03) => Math.abs(a - b) <= tol * Math.max(a, b);

/**
 * Octave folding (not in the Python): detectors often agree on the pulse but not on the
 * metrical level (64 vs 128). The value with the most summed confidence among estimates that
 * agree on it exactly becomes the reference, and estimates at x2 / /2 of it are folded onto it.
 */
export function foldOctaves(estimates: BPMEstimate[]): BPMEstimate[] {
  let ref = estimates[0].bpm as number;
  let bestSupport = -1;
  for (const e of estimates) {
    const support = estimates.filter((o) => same(o.bpm as number, e.bpm as number)).reduce((a, o) => a + o.confidence, 0);
    if (support > bestSupport + 1e-9) {
      bestSupport = support;
      ref = e.bpm as number;
    }
  }
  return estimates.map((e) => {
    const b = e.bpm as number;
    if (same(b * 2, ref) || same(b / 2, ref)) return { ...e, bpm: b * (same(b * 2, ref) ? 2 : 0.5), extra: { ...e.extra, folded_from: b } };
    return e;
  });
}

/**
 * Consensus: the highest confidence tier with any estimate wins (0.95, then 0.90, ...);
 * estimates in that tier are averaged.
 */
export function consensusBpm(estimates: Record<string, BPMEstimate> | BPMEstimate[], startThreshold = 0.95, step = 0.05): [number | null, number] {
  const list = Array.isArray(estimates) ? estimates : Object.values(estimates);
  const raw = list.filter((e) => e.available !== false && e.bpm != null && e.confidence > 0);
  if (!raw.length) return [null, 0];
  const valid = foldOctaves(raw);
  const steps = Math.round(startThreshold / step) + 1;
  for (let i = 0; i < steps; i++) {
    const threshold = startThreshold - i * step - 1e-9;
    const matches = valid.filter((e) => e.confidence >= threshold);
    if (matches.length) {
      return [matches.reduce((a, e) => a + (e.bpm as number), 0) / matches.length, matches.reduce((a, e) => a + e.confidence, 0) / matches.length];
    }
  }
  const w = valid.reduce((a, e) => a + e.confidence, 0);
  return [valid.reduce((a, e) => a + (e.bpm as number) * e.confidence, 0) / w, Math.min(1, w / valid.length)];
}
