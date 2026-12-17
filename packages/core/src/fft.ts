/**
 * Fast radix-2 FFT on Float64Array/Float32Array, no allocation per call.
 *
 * `RealFFT` packs a real signal of size N into a complex FFT of size N/2 and untangles the
 * result, so a 2048-point magnitude spectrum costs one 1024-point complex transform.
 * Measured ~10-20 µs per 2048-point transform in V8, which is plenty for 60 Hz analysis.
 */

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** In-place iterative complex FFT (Cooley-Tukey, decimation in time). */
export class ComplexFFT {
  readonly size: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size)) throw new Error(`FFT size must be a power of two, got ${size}`);
    this.size = size;
    const bits = Math.log2(size) | 0;
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / size);
    }
  }

  /** Forward transform of (re, im) in place. `inverse` computes the unscaled inverse. */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    const rev = this.rev;
    const cosT = this.cos;
    const sinT = this.sin;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    const sign = inverse ? -1 : 1;
    // First stage (len 2) has trivial twiddles.
    for (let i = 0; i < n; i += 2) {
      const ar = re[i];
      const ai = im[i];
      const br = re[i + 1];
      const bi = im[i + 1];
      re[i] = ar + br;
      im[i] = ai + bi;
      re[i + 1] = ar - br;
      im[i + 1] = ai - bi;
    }
    for (let len = 4; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let k = 0; k < half; k++) {
        const wr = cosT[k * step];
        const wi = sign * sinT[k * step];
        for (let a = k; a < n; a += len) {
          const b = a + half;
          const rb = re[b];
          const ib = im[b];
          const xr = rb * wr - ib * wi;
          const xi = rb * wi + ib * wr;
          const ra = re[a];
          const ia = im[a];
          re[b] = ra - xr;
          im[b] = ia - xi;
          re[a] = ra + xr;
          im[a] = ia + xi;
        }
      }
    }
  }
}

/** Real-input FFT of size N via one complex FFT of size N/2. */
export class RealFFT {
  readonly size: number;
  private readonly half: ComplexFFT;
  private readonly zr: Float64Array;
  private readonly zi: Float64Array;
  private readonly twr: Float64Array;
  private readonly twi: Float64Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size) || size < 4) throw new Error(`RealFFT size must be a power of two >= 4, got ${size}`);
    this.size = size;
    const h = size / 2;
    this.half = new ComplexFFT(h);
    this.zr = new Float64Array(h);
    this.zi = new Float64Array(h);
    this.twr = new Float64Array(h);
    this.twi = new Float64Array(h);
    for (let k = 0; k < h; k++) {
      this.twr[k] = Math.cos((-2 * Math.PI * k) / size);
      this.twi[k] = Math.sin((-2 * Math.PI * k) / size);
    }
  }

  /**
   * Spectrum of `input` (length N, zero padded if shorter) into outRe/outIm of length N/2+1.
   * Optionally multiplies by `window` first.
   */
  forward(input: ArrayLike<number>, outRe: Float64Array, outIm: Float64Array, window?: ArrayLike<number>, offset = 0): void {
    const n = this.size;
    const h = n / 2;
    const zr = this.zr;
    const zi = this.zi;
    const len = input.length - offset;
    for (let i = 0; i < h; i++) {
      const i0 = 2 * i;
      const i1 = i0 + 1;
      let a = i0 < len ? input[offset + i0] : 0;
      let b = i1 < len ? input[offset + i1] : 0;
      if (window) {
        a *= window[i0];
        b *= window[i1];
      }
      zr[i] = a;
      zi[i] = b;
    }
    this.half.transform(zr, zi);
    // Untangle: X[k] = (Z[k] + conj(Z[h-k]))/2 + W^k (Z[k] - conj(Z[h-k]))/(2i)
    outRe[0] = zr[0] + zi[0];
    outIm[0] = 0;
    outRe[h] = zr[0] - zi[0];
    outIm[h] = 0;
    for (let k = 1; k < h; k++) {
      const ar = zr[k];
      const ai = zi[k];
      const br = zr[h - k];
      const bi = -zi[h - k];
      const er = 0.5 * (ar + br);
      const ei = 0.5 * (ai + bi);
      const or = 0.5 * (ai - bi);
      const oi = -0.5 * (ar - br);
      const wr = this.twr[k];
      const wi = this.twi[k];
      outRe[k] = er + (or * wr - oi * wi);
      outIm[k] = ei + (or * wi + oi * wr);
    }
  }

  /** Magnitude spectrum |X[k]|, k = 0..N/2. */
  magnitude(input: ArrayLike<number>, out: Float64Array, window?: ArrayLike<number>, scratchRe?: Float64Array, scratchIm?: Float64Array, offset = 0): Float64Array {
    const bins = this.size / 2 + 1;
    const re = scratchRe ?? new Float64Array(bins);
    const im = scratchIm ?? new Float64Array(bins);
    this.forward(input, re, im, window, offset);
    for (let k = 0; k < bins; k++) out[k] = Math.hypot(re[k], im[k]);
    return out;
  }
}

/** Frequencies (Hz) of the N/2+1 bins of an N-point real FFT. */
export function rfftFreqs(n: number, sampleRate: number): Float64Array {
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k < out.length; k++) out[k] = (k * sampleRate) / n;
  return out;
}
