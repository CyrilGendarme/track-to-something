/**
 * Lock-free single-producer / single-consumer structures on SharedArrayBuffer, so the
 * AudioWorklet, the analysis Worker and the render loop exchange data without postMessage.
 *
 *   AudioRing   worklet -> worker: mono float samples.
 *   SignalBlock worker -> renderer: latest signals + monotonically increasing event counters,
 *               guarded by a sequence number (seqlock: readers retry on a torn read).
 *
 * Both also work on a plain ArrayBuffer (no cross-origin isolation) for single-thread use.
 */
import { EVENT_COUNT, SIGNAL_COUNT } from "./signals";

type AnyBuffer = SharedArrayBuffer | ArrayBuffer;

const HEADER_INTS = 4; // [writeIndex, readIndex, overruns, reserved]

export class AudioRing {
  readonly buffer: AnyBuffer;
  private readonly header: Int32Array;
  private readonly data: Float32Array;
  readonly capacity: number;

  static bytesFor(capacity: number): number {
    return HEADER_INTS * 4 + capacity * 4;
  }

  static create(capacity: number, shared = typeof SharedArrayBuffer !== "undefined"): AudioRing {
    const bytes = AudioRing.bytesFor(capacity);
    return new AudioRing(shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes));
  }

  constructor(buffer: AnyBuffer) {
    this.buffer = buffer;
    this.header = new Int32Array(buffer, 0, HEADER_INTS);
    this.data = new Float32Array(buffer, HEADER_INTS * 4);
    this.capacity = this.data.length;
  }

  /** Producer side. Drops the oldest data on overrun (analysis prefers fresh audio). */
  write(samples: Float32Array): void {
    const cap = this.capacity;
    let w = Atomics.load(this.header, 0);
    const r = Atomics.load(this.header, 1);
    const used = (w - r + cap) % cap;
    if (used + samples.length >= cap) {
      Atomics.add(this.header, 2, 1);
      Atomics.store(this.header, 1, (w + samples.length + 1) % cap);
    }
    const first = Math.min(samples.length, cap - w);
    this.data.set(samples.subarray(0, first), w);
    if (first < samples.length) this.data.set(samples.subarray(first), 0);
    w = (w + samples.length) % cap;
    Atomics.store(this.header, 0, w);
  }

  available(): number {
    const w = Atomics.load(this.header, 0);
    const r = Atomics.load(this.header, 1);
    return (w - r + this.capacity) % this.capacity;
  }

  /** Consumer side: reads up to out.length samples, returns how many. */
  read(out: Float32Array): number {
    const cap = this.capacity;
    const w = Atomics.load(this.header, 0);
    let r = Atomics.load(this.header, 1);
    const n = Math.min(out.length, (w - r + cap) % cap);
    const first = Math.min(n, cap - r);
    out.set(this.data.subarray(r, r + first), 0);
    if (first < n) out.set(this.data.subarray(0, n - first), first);
    r = (r + n) % cap;
    Atomics.store(this.header, 1, r);
    return n;
  }

  get overruns(): number {
    return Atomics.load(this.header, 2);
  }
}

/** Layout: Int32 [seq, keyCode, reserved, reserved] | Float32 signals | Uint32 event counts. */
export class SignalBlock {
  readonly buffer: AnyBuffer;
  private readonly header: Int32Array;
  readonly signals: Float32Array;
  readonly events: Uint32Array;

  static bytes(): number {
    return 16 + SIGNAL_COUNT * 4 + EVENT_COUNT * 4;
  }

  static create(shared = typeof SharedArrayBuffer !== "undefined"): SignalBlock {
    return new SignalBlock(shared ? new SharedArrayBuffer(SignalBlock.bytes()) : new ArrayBuffer(SignalBlock.bytes()));
  }

  constructor(buffer: AnyBuffer) {
    this.buffer = buffer;
    this.header = new Int32Array(buffer, 0, 4);
    this.signals = new Float32Array(buffer, 16, SIGNAL_COUNT);
    this.events = new Uint32Array(buffer, 16 + SIGNAL_COUNT * 4, EVENT_COUNT);
  }

  /** Writer: publish a frame. `keyCode`: 0 = none, 1-12 major C.., 13-24 minor. */
  publish(signals: ArrayLike<number>, eventCounts: ArrayLike<number>, keyCode = 0): void {
    Atomics.add(this.header, 0, 1); // odd: writing
    for (let i = 0; i < SIGNAL_COUNT; i++) this.signals[i] = signals[i];
    for (let i = 0; i < EVENT_COUNT; i++) this.events[i] = eventCounts[i];
    Atomics.store(this.header, 1, keyCode);
    Atomics.add(this.header, 0, 1); // even: stable
  }

  /** Reader: copies a consistent frame into the outputs. Returns the sequence number. */
  read(signalsOut: Float32Array, eventsOut: Uint32Array): { seq: number; keyCode: number } {
    for (let attempt = 0; attempt < 8; attempt++) {
      const s0 = Atomics.load(this.header, 0);
      if (s0 & 1) continue;
      signalsOut.set(this.signals);
      eventsOut.set(this.events);
      const keyCode = Atomics.load(this.header, 1);
      if (Atomics.load(this.header, 0) === s0) return { seq: s0 >> 1, keyCode };
    }
    signalsOut.set(this.signals);
    eventsOut.set(this.events);
    return { seq: Atomics.load(this.header, 0) >> 1, keyCode: Atomics.load(this.header, 1) };
  }
}

const KEYS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export function keyToCode(key: string | null): number {
  if (!key) return 0;
  const minor = key.endsWith("m");
  const i = KEYS.indexOf(minor ? key.slice(0, -1) : key);
  return i < 0 ? 0 : i + 1 + (minor ? 12 : 0);
}
export function codeToKey(code: number): string | null {
  if (code <= 0 || code > 24) return null;
  return code > 12 ? `${KEYS[code - 13]}m` : KEYS[code - 1];
}
