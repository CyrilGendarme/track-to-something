/** Small DSP toolbox shared by the analysers (pure functions, typed arrays). */
import { RealFFT, nextPowerOfTwo, ComplexFFT } from "./fft";

export type Samples = Float32Array | Float64Array;

const hannCache = new Map<number, Float64Array>();
/** Periodic Hann window (scipy `hann(n, sym=False)`), cached per size. */
export function hann(n: number): Float64Array {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    hannCache.set(n, w);
  }
  return w;
}

export function mean(x: ArrayLike<number>, start = 0, end = x.length): number {
  if (end <= start) return 0;
  let s = 0;
  for (let i = start; i < end; i++) s += x[i];
  return s / (end - start);
}

export function rms(x: ArrayLike<number>, start = 0, end = x.length): number {
  if (end <= start) return 0;
  let s = 0;
  for (let i = start; i < end; i++) s += x[i] * x[i];
  return Math.sqrt(s / (end - start));
}

export function peakAbs(x: ArrayLike<number>, start = 0, end = x.length): number {
  let p = 0;
  for (let i = start; i < end; i++) {
    const a = Math.abs(x[i]);
    if (a > p) p = a;
  }
  return p;
}

export function variance(x: ArrayLike<number>): number {
  const m = mean(x);
  let s = 0;
  for (let i = 0; i < x.length; i++) s += (x[i] - m) ** 2;
  return x.length ? s / x.length : 0;
}

export function std(x: ArrayLike<number>): number {
  return Math.sqrt(variance(x));
}

/** Least-squares slope of y over x = 0..n-1 (numpy polyfit(deg=1)[0]). */
export function slope(y: ArrayLike<number>): number {
  const n = y.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = mean(y);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (y[i] - my);
    den += (i - mx) ** 2;
  }
  return den ? num / den : 0;
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Mixes interleaved stereo (or any channel count) to mono. */
export function toMono(interleaved: Samples, channels: number): Float32Array {
  if (channels === 1) return interleaved instanceof Float32Array ? interleaved : Float32Array.from(interleaved);
  const n = Math.floor(interleaved.length / channels);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += interleaved[i * channels + c];
    out[i] = s / channels;
  }
  return out;
}

// ─── Biquads (RBJ cookbook) ────────────────────────────────────────────────

/** Normalised biquad coefficients [b0, b1, b2, a1, a2] (a0 = 1). */
export type Biquad = [number, number, number, number, number];

export function lowpassBiquad(fc: number, sr: number, q: number): Biquad {
  const w = (2 * Math.PI * fc) / sr;
  const c = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return [((1 - c) / 2) / a0, (1 - c) / a0, ((1 - c) / 2) / a0, (-2 * c) / a0, (1 - alpha) / a0];
}

export function highpassBiquad(fc: number, sr: number, q: number): Biquad {
  const w = (2 * Math.PI * fc) / sr;
  const c = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return [((1 + c) / 2) / a0, (-(1 + c)) / a0, ((1 + c) / 2) / a0, (-2 * c) / a0, (1 - alpha) / a0];
}

/** Q of each biquad of an even-order Butterworth filter. */
export function butterworthQs(order: number): number[] {
  const qs: number[] = [];
  for (let k = 0; k < order / 2; k++) qs.push(1 / (2 * Math.sin(((2 * k + 1) * Math.PI) / (2 * order))));
  return qs;
}

/** Butterworth band-pass as cascaded high-pass + low-pass sections (order per edge). */
export function butterBandpassSOS(lowHz: number, highHz: number, sr: number, order = 4): Biquad[] {
  const nyq = sr / 2;
  const lo = Math.max(1e-4 * nyq, lowHz);
  const hi = Math.min(0.999 * nyq, highHz);
  if (lo >= hi) throw new Error(`invalid band [${lowHz}, ${highHz}] Hz for sr=${sr}`);
  const qs = butterworthQs(order);
  return [...qs.map((q) => highpassBiquad(lo, sr, q)), ...qs.map((q) => lowpassBiquad(hi, sr, q))];
}

/** Applies biquad sections in series (Direct Form II transposed), in place. */
export function sosFilter(sos: Biquad[], x: Float64Array): Float64Array {
  for (const [b0, b1, b2, a1, a2] of sos) {
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const y = b0 * xi + z1;
      z1 = b1 * xi - a1 * y + z2;
      z2 = b2 * xi - a2 * y;
      x[i] = y;
    }
  }
  return x;
}

/** Zero-phase filtering (forward + backward), like scipy `sosfiltfilt` without edge padding. */
export function sosFiltFilt(sos: Biquad[], input: Samples): Float64Array {
  const x = Float64Array.from(input);
  sosFilter(sos, x);
  x.reverse();
  sosFilter(sos, x);
  x.reverse();
  return x;
}

/** Streaming biquad state for real-time per-block filtering. */
export class BiquadChain {
  private readonly z: Float64Array;
  constructor(private readonly sos: Biquad[]) {
    this.z = new Float64Array(sos.length * 2);
  }
  /** Filters `x` into `out` (may alias). */
  process(x: ArrayLike<number>, out: Float64Array, start = 0, end = x.length): Float64Array {
    for (let i = start; i < end; i++) out[i - start] = x[i];
    const n = end - start;
    for (let s = 0; s < this.sos.length; s++) {
      const [b0, b1, b2, a1, a2] = this.sos[s];
      let z1 = this.z[2 * s];
      let z2 = this.z[2 * s + 1];
      for (let i = 0; i < n; i++) {
        const xi = out[i];
        const y = b0 * xi + z1;
        z1 = b1 * xi - a1 * y + z2;
        z2 = b2 * xi - a2 * y;
        out[i] = y;
      }
      this.z[2 * s] = z1;
      this.z[2 * s + 1] = z2;
    }
    return out;
  }
}

// ─── Spectra & envelopes ───────────────────────────────────────────────────

/** Welch PSD (Hann, 50 % overlap). Returns [freqs, psd] (psd unscaled: only shape matters here). */
export function welch(x: Samples, sr: number, nperseg: number): [Float64Array, Float64Array] {
  const n = nextPowerOfTwo(Math.min(nperseg, x.length));
  const seg = Math.min(n, x.length);
  const fft = new RealFFT(n);
  const win = hann(seg);
  const bins = n / 2 + 1;
  const psd = new Float64Array(bins);
  const re = new Float64Array(bins);
  const im = new Float64Array(bins);
  const buf = new Float64Array(n);
  const step = Math.max(1, seg >> 1);
  let count = 0;
  for (let start = 0; start + seg <= x.length; start += step) {
    let m = 0;
    for (let i = 0; i < seg; i++) m += x[start + i];
    m /= seg;
    for (let i = 0; i < seg; i++) buf[i] = (x[start + i] - m) * win[i];
    for (let i = seg; i < n; i++) buf[i] = 0;
    fft.forward(buf, re, im);
    for (let k = 0; k < bins; k++) psd[k] += re[k] * re[k] + im[k] * im[k];
    count++;
  }
  if (count) for (let k = 0; k < bins; k++) psd[k] /= count;
  const freqs = new Float64Array(bins);
  for (let k = 0; k < bins; k++) freqs[k] = (k * sr) / n;
  return [freqs, psd];
}

/** Framed RMS like `librosa.feature.rms(center=True)` (zero padding at the edges). */
export function framedRms(x: Samples, frameLen: number, hop: number): Float64Array {
  const pad = frameLen >> 1;
  const nFrames = 1 + Math.floor(x.length / hop);
  const out = new Float64Array(nFrames);
  // Running sum of squares for O(n).
  const sq = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sq[i + 1] = sq[i] + x[i] * x[i];
  for (let f = 0; f < nFrames; f++) {
    const a = Math.max(0, f * hop - pad);
    const b = Math.min(x.length, f * hop - pad + frameLen);
    out[f] = b > a ? Math.sqrt(Math.max(0, sq[b] - sq[a]) / frameLen) : 0;
  }
  return out;
}

/** Half-wave rectified RMS flux at ~`rateHz` (attacks). Returns [envelope, actualRate]. */
export function onsetEnvelope(x: Samples, sr: number, rateHz = 200): [Float64Array, number] {
  const hop = Math.max(1, Math.round(sr / rateHz));
  const frameLen = Math.max(hop * 2, 32);
  const r = framedRms(x, frameLen, hop);
  const out = new Float64Array(r.length);
  for (let i = 1; i < r.length; i++) out[i] = Math.max(0, r[i] - r[i - 1]);
  return [out, sr / hop];
}

/** Raw RMS contour at ~`rateHz` (loudness pulsing). */
export function energyEnvelope(x: Samples, sr: number, rateHz = 200): [Float64Array, number] {
  const hop = Math.max(1, Math.round(sr / rateHz));
  const frameLen = Math.max(hop * 2, 32);
  return [framedRms(x, frameLen, hop), sr / hop];
}

/** Autocorrelation for lags 0..n-1 (`np.correlate(x, x, 'full')[n-1:]`) via FFT. */
export function autocorrelation(x: Float64Array): Float64Array {
  const n = x.length;
  const size = nextPowerOfTwo(2 * n);
  const fft = new ComplexFFT(size);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  re.set(x);
  fft.transform(re, im);
  for (let i = 0; i < size; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i];
    im[i] = 0;
  }
  fft.transform(re, im, true);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = re[i] / size;
  return out;
}

/** Linear-interpolated resampling (good enough for analysis-rate decimation). */
export function resampleLinear(x: Samples, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return x instanceof Float32Array ? x : Float32Array.from(x);
  const n = Math.floor((x.length * toRate) / fromRate);
  const out = new Float32Array(n);
  const r = fromRate / toRate;
  for (let i = 0; i < n; i++) {
    const p = i * r;
    const i0 = Math.floor(p);
    const f = p - i0;
    const a = x[i0] ?? 0;
    const b = x[i0 + 1] ?? a;
    out[i] = a + (b - a) * f;
  }
  return out;
}
