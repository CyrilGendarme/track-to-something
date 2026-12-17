/**
 * Musical key from a chromagram + Krumhansl-Kessler profiles (port of SlowAnalyzer._detect_key).
 *
 * Fixes vs. the Python: the profile rotation now matches the key name (Python rolled the chroma
 * the wrong way, so it reported the key a mirror image away), the score is a Pearson
 * correlation, and both modes feed the confidence.
 */
import { RealFFT } from "./fft";
import { hann } from "./dsp";

export const PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: ArrayLike<number>, b: ArrayLike<number>, rot: number): number {
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[(i + rot) % 12];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[(i + rot) % 12] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

export class KeyDetector {
  private readonly fft: RealFFT;
  private readonly mag: Float64Array;
  private readonly binClass: Int8Array;
  private readonly binWeight: Float64Array;
  private readonly win: Float64Array;
  readonly chroma = new Float64Array(12);
  private readonly history: { key: string; conf: number }[] = [];

  constructor(readonly sampleRate: number, readonly nFft = 8192, readonly historySize = 15) {
    this.fft = new RealFFT(nFft);
    this.mag = new Float64Array(nFft / 2 + 1);
    this.win = hann(nFft);
    this.binClass = new Int8Array(this.mag.length).fill(-1);
    this.binWeight = new Float64Array(this.mag.length);
    for (let k = 1; k < this.mag.length; k++) {
      const f = (k * sampleRate) / nFft;
      if (f < 55 || f > 2000) continue;
      const midi = 69 + 12 * Math.log2(f / 440);
      const nearest = Math.round(midi);
      // Only bins close to a semitone centre count (cuts smearing between classes).
      const dist = Math.abs(midi - nearest);
      if (dist > 0.4) continue;
      this.binClass[k] = ((nearest % 12) + 12) % 12;
      this.binWeight[k] = 1 - dist / 0.4;
    }
  }

  /** Raw estimate on the last nFft samples of `x` ending at `end`. */
  detect(x: ArrayLike<number>, end = x.length): { key: string | null; confidence: number } {
    const start = end - this.nFft;
    if (start < 0) return { key: null, confidence: 0 };
    this.fft.magnitude(x, this.mag, this.win, undefined, undefined, start);
    const c = this.chroma;
    c.fill(0);
    for (let k = 0; k < this.mag.length; k++) {
      const pc = this.binClass[k];
      if (pc >= 0) c[pc] += this.mag[k] * this.mag[k] * this.binWeight[k];
    }
    let total = 0;
    for (let i = 0; i < 12; i++) total += c[i];
    if (total <= 1e-12) return { key: null, confidence: 0 };
    for (let i = 0; i < 12; i++) c[i] /= total;

    let best = -2;
    let second = -2;
    let key: string | null = null;
    for (let t = 0; t < 12; t++) {
      for (const [profile, suffix] of [
        [MAJOR, ""],
        [MINOR, "m"],
      ] as const) {
        const r = pearson(c, profile, t);
        if (r > best) {
          second = best;
          best = r;
          key = PITCH_CLASSES[t] + suffix;
        } else if (r > second) second = r;
      }
    }
    const confidence = Math.max(0, Math.min(1, best * 0.6 + (best - second) * 4));
    return { key, confidence };
  }

  /** Majority vote over the last `historySize` detections (as SlowAnalyzer._smooth_tonality). */
  smooth(key: string | null, confidence: number): { key: string | null; confidence: number } {
    if (key) {
      this.history.push({ key, conf: confidence });
      if (this.history.length > this.historySize) this.history.shift();
    }
    if (this.history.length < 3) return { key, confidence };
    const counts = new Map<string, number>();
    for (const h of this.history) counts.set(h.key, (counts.get(h.key) ?? 0) + 1);
    let bestKey = key;
    let bestCount = -1;
    for (const [k, n] of counts) if (n > bestCount) [bestKey, bestCount] = [k, n];
    const confs = this.history.filter((h) => h.key === bestKey).map((h) => h.conf);
    return { key: bestKey, confidence: confs.reduce((a, b) => a + b, 0) / confs.length };
  }
}

const FIFTHS_ORDER = ["C", "G", "D", "A", "E", "B", "F#", "C#", "G#", "D#", "A#", "F"];

/** Position (0-11) of the key's root on the circle of fifths (minor keys use their root). */
export function circleOfFifthsPosition(key: string): number {
  const root = key.endsWith("m") ? key.slice(0, -1) : key;
  return FIFTHS_ORDER.indexOf(root);
}

/** Hue (0-1) of a key: adjacent keys on the circle of fifths get adjacent colours (tonality config_1). */
export function keyHue(key: string | null): number {
  if (!key) return 0;
  const p = circleOfFifthsPosition(key);
  return p < 0 ? 0 : p / 12;
}
