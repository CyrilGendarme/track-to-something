/**
 * Animation model: which analysis feature drives which effect parameter, and how.
 *
 * Same concepts as moshpro `visual_effects_configs` (AudioDataMapping / EffectMapping /
 * EventEnvelope / progressive effects), as plain JSON so the UI can edit, save and share it.
 *
 *   mapping  signal -> [inMin, inMax] -> curve -> [outMin, outMax] -> attack/release smoothing
 *   pulse    event  -> envelope outMin -> outMax -> outMin over durationMs (moshpro EventEnvelope)
 *   progressive  at each bar, with some probability, ramp one target 0 -> 1 -> 0 over N beats
 *
 * Several sources on one target combine with `max` (a mapping can opt into `add`); pulses are
 * added on top. Everything is clamped to 0-1.
 */
import { clamp01 } from "./dsp";
import { CONTROL_DEFAULTS } from "./controls";
import { EVENT_INDEX, SIGNAL_INDEX, SIGNALS, type EventId, type SignalId } from "./signals";

export type Curve = "linear" | "ease-in" | "ease-out" | "smooth" | "step" | "invert";

export interface Mapping {
  id: string;
  enabled: boolean;
  source: SignalId;
  target: string;
  inMin: number;
  inMax: number;
  outMin: number;
  outMax: number;
  curve: Curve;
  /** One-pole smoothing, ms to rise / fall (0 = immediate). */
  attackMs: number;
  releaseMs: number;
  /** Random jitter, fraction of the output range (moshpro `randomness`). */
  randomness?: number;
  blend?: "max" | "add";
}

export interface Pulse {
  id: string;
  enabled: boolean;
  event: EventId;
  target: string;
  outMin: number;
  outMax: number;
  durationMs: number;
  shape: "triangle" | "decay" | "hold";
}

export interface Progressive {
  enabled: boolean;
  probabilityPerBar: number;
  targets: string[];
  beatChoices: number[];
}

export interface AnimationModel {
  version: 1;
  id: string;
  name: string;
  description?: string;
  /** Resting values that differ from the control defaults. */
  base: Record<string, number>;
  mappings: Mapping[];
  pulses: Pulse[];
  progressive?: Progressive;
}

export function applyCurve(x: number, curve: Curve): number {
  switch (curve) {
    case "ease-in":
      return x * x;
    case "ease-out":
      return 1 - (1 - x) * (1 - x);
    case "smooth":
      return x * x * (3 - 2 * x);
    case "step":
      return x >= 0.5 ? 1 : 0;
    case "invert":
      return 1 - x;
    default:
      return x;
  }
}

/** Value of one mapping for a raw signal value, before smoothing. */
export function mapValue(m: Mapping, v: number, rand = Math.random): number {
  const span = m.inMax - m.inMin;
  const x = span !== 0 ? clamp01((v - m.inMin) / span) : v >= m.inMax ? 1 : 0;
  let y = m.outMin + applyCurve(x, m.curve) * (m.outMax - m.outMin);
  if (m.randomness) y += (rand() * 2 - 1) * m.randomness * Math.abs(m.outMax - m.outMin);
  return clamp01(y);
}

function envelope(p: Pulse, ageMs: number): number {
  const t = ageMs / Math.max(1, p.durationMs);
  if (t >= 1 || t < 0) return 0;
  switch (p.shape) {
    case "decay":
      return 1 - t;
    case "hold":
      return 1;
    default:
      return t < 0.5 ? t * 2 : (1 - t) * 2;
  }
}

/**
 * Stateful evaluator. Call `update(signals, eventCounts, nowMs)` once per rendered frame;
 * read `values` (target -> 0-1). Cost: O(mappings + pulses), no allocation.
 */
export class ModelRunner {
  model: AnimationModel;
  readonly values: Record<string, number> = {};
  private smoothed: Float64Array = new Float64Array(0);
  private lastCounts: Uint32Array | null = null;
  /** Start time (ms) of the latest trigger, per pulse. */
  private pulseStart: Float64Array = new Float64Array(0);
  private lastMs = -1;
  private progressive: { target: string; startBeat: number; beats: number } | null = null;
  private beats = 0;
  private bars = 0;
  /** Targets the model touches (stable list for the renderer / outputs). */
  targets: string[] = [];

  constructor(model: AnimationModel, private readonly rand: () => number = Math.random) {
    this.model = model;
    this.setModel(model);
  }

  setModel(model: AnimationModel): void {
    this.model = model;
    this.smoothed = new Float64Array(model.mappings.length);
    this.pulseStart = new Float64Array(model.pulses.length).fill(-1e12);
    const t = new Set<string>(Object.keys(CONTROL_DEFAULTS));
    for (const k of Object.keys(model.base)) t.add(k);
    for (const m of model.mappings) t.add(m.target);
    for (const p of model.pulses) t.add(p.target);
    for (const p of model.progressive?.targets ?? []) t.add(p);
    this.targets = [...t];
    for (const k of this.targets) this.values[k] = model.base[k] ?? CONTROL_DEFAULTS[k] ?? 0;
  }

  update(signals: ArrayLike<number>, eventCounts: ArrayLike<number>, nowMs: number): Record<string, number> {
    const model = this.model;
    const dtMs = this.lastMs < 0 ? 16.7 : Math.max(0, Math.min(250, nowMs - this.lastMs));
    this.lastMs = nowMs;
    const v = this.values;
    for (const k of this.targets) v[k] = model.base[k] ?? CONTROL_DEFAULTS[k] ?? 0;

    // Events since the last update.
    const prev = this.lastCounts;
    const fired = (e: EventId) => (prev ? eventCounts[EVENT_INDEX[e]] - prev[EVENT_INDEX[e]] : 0);
    for (let i = 0; i < model.pulses.length; i++) {
      const p = model.pulses[i];
      if (p.enabled && fired(p.event) > 0) this.pulseStart[i] = nowMs;
    }
    const newBeats = fired("beat");
    const newBars = fired("bar");
    this.beats += newBeats;
    this.bars += newBars;

    // Mappings (max / add on top of the resting value).
    const touched = new Set<string>();
    for (let i = 0; i < model.mappings.length; i++) {
      const m = model.mappings[i];
      if (!m.enabled) continue;
      const idx = SIGNAL_INDEX[m.source];
      if (idx === undefined) continue;
      const target = mapValue(m, signals[idx], this.rand);
      const prevV = this.smoothed[i];
      const tau = target > prevV ? m.attackMs : m.releaseMs;
      const a = tau > 0 ? 1 - Math.exp(-dtMs / tau) : 1;
      const y = prevV + (target - prevV) * a;
      this.smoothed[i] = y;
      if (m.blend === "add") v[m.target] = clamp01((touched.has(m.target) ? v[m.target] : 0) + y);
      else v[m.target] = touched.has(m.target) ? Math.max(v[m.target], y) : y;
      touched.add(m.target);
    }

    // Pulses (added).
    for (let i = 0; i < model.pulses.length; i++) {
      const p = model.pulses[i];
      if (!p.enabled) continue;
      const e = envelope(p, nowMs - this.pulseStart[i]);
      if (e <= 0) continue;
      const amount = p.outMin + e * (p.outMax - p.outMin);
      v[p.target] = clamp01(Math.max(v[p.target] ?? 0, (touched.has(p.target) ? v[p.target] : 0) + amount));
    }

    // Progressive effects (moshpro progressive.py): bar-quantised random long ramps.
    const prog = model.progressive;
    if (prog?.enabled && prog.targets.length) {
      if (!this.progressive && newBars > 0 && this.rand() < prog.probabilityPerBar) {
        const target = prog.targets[Math.floor(this.rand() * prog.targets.length)];
        const beats = prog.beatChoices[Math.floor(this.rand() * prog.beatChoices.length)] ?? 16;
        this.progressive = { target, startBeat: this.beats, beats };
      }
      if (this.progressive) {
        const t = (this.beats - this.progressive.startBeat + signals[SIGNAL_INDEX.beat_phase]) / this.progressive.beats;
        if (t >= 1) this.progressive = null;
        else {
          const tri = t < 0.5 ? t * 2 : (1 - t) * 2;
          v[this.progressive.target] = Math.max(v[this.progressive.target] ?? 0, tri);
        }
      }
    }

    if (!this.lastCounts || this.lastCounts.length !== eventCounts.length) this.lastCounts = new Uint32Array(eventCounts.length);
    for (let i = 0; i < eventCounts.length; i++) this.lastCounts[i] = eventCounts[i];
    return v;
  }
}

let idCounter = 0;
export function newId(prefix = "m"): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}`;
}

export function defaultMapping(source: SignalId = "bass_energy", target = "video.wobble"): Mapping {
  const s = SIGNALS[SIGNAL_INDEX[source]];
  return { id: newId("m"), enabled: true, source, target, inMin: s.min, inMax: s.max, outMin: 0, outMax: 0.6, curve: "linear", attackMs: 15, releaseMs: 120 };
}

export function defaultPulse(event: EventId = "beat", target = "video.zoom"): Pulse {
  return { id: newId("p"), enabled: true, event, target, outMin: 0, outMax: 0.3, durationMs: 160, shape: "triangle" };
}

/** Validates (loosely) and normalises a model loaded from JSON. Throws on garbage. */
export function parseModel(json: unknown): AnimationModel {
  const m = json as AnimationModel;
  if (!m || typeof m !== "object" || !Array.isArray(m.mappings) || !Array.isArray(m.pulses)) throw new Error("Not an animation model");
  return {
    version: 1,
    id: typeof m.id === "string" ? m.id : newId("model"),
    name: typeof m.name === "string" ? m.name : "Imported",
    description: m.description,
    base: m.base && typeof m.base === "object" ? m.base : {},
    mappings: m.mappings
      .filter((x) => x && SIGNAL_INDEX[x.source] !== undefined && typeof x.target === "string")
      .map((x) => ({ ...defaultMapping(x.source, x.target), ...x, id: x.id ?? newId("m") })),
    pulses: m.pulses
      .filter((x) => x && EVENT_INDEX[x.event] !== undefined && typeof x.target === "string")
      .map((x) => ({ ...defaultPulse(x.event, x.target), ...x, id: x.id ?? newId("p") })),
    progressive: m.progressive,
  };
}
