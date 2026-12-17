/** Deterministic test signals. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Four-on-the-floor: pitched kick on every beat, clap on 2 & 4, hats on off-beats. */
export function drumLoop(bpm: number, seconds: number, sr: number, opts: { offsetS?: number; noise?: number } = {}): Float32Array {
  const n = Math.floor(seconds * sr);
  const y = new Float32Array(n);
  const rand = rng(7);
  const beat = 60 / bpm;
  const offset = opts.offsetS ?? 0.05;
  for (let b = 0; offset + b * beat < seconds; b++) {
    const t0 = offset + b * beat;
    const i0 = Math.floor(t0 * sr);
    // Kick: 55 Hz body with pitch drop, 180 ms.
    for (let i = 0; i < 0.18 * sr && i0 + i < n; i++) {
      const t = i / sr;
      const f = 55 + 90 * Math.exp(-t * 30);
      y[i0 + i] += 0.8 * Math.exp(-t * 18) * Math.sin(2 * Math.PI * f * t);
    }
    // Clap on 2 and 4: band noise 120 ms.
    if (b % 2 === 1) for (let i = 0; i < 0.12 * sr && i0 + i < n; i++) y[i0 + i] += 0.35 * Math.exp(-(i / sr) * 30) * (rand() * 2 - 1);
    // Hat on the off-beat.
    const h0 = Math.floor((t0 + beat / 2) * sr);
    let prev = 0;
    for (let i = 0; i < 0.04 * sr && h0 + i < n; i++) {
      const w = rand() * 2 - 1;
      y[h0 + i] += 0.15 * Math.exp(-(i / sr) * 90) * (w - prev);
      prev = w;
    }
  }
  const noise = opts.noise ?? 0.01;
  for (let i = 0; i < n; i++) y[i] += noise * (rand() * 2 - 1);
  return y;
}

const NOTE = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Sustained chord tones (sum of sines with 3 harmonics). */
export function chord(midiNotes: number[], seconds: number, sr: number): Float32Array {
  const n = Math.floor(seconds * sr);
  const y = new Float32Array(n);
  for (const m of midiNotes) {
    const f = NOTE(m);
    for (let h = 1; h <= 3; h++) for (let i = 0; i < n; i++) y[i] += (0.2 / h) * Math.sin((2 * Math.PI * f * h * i) / sr);
  }
  return y;
}
