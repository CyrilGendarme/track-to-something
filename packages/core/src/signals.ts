/**
 * The 25 continuous signals and the discrete events the analysis publishes.
 *
 * The order is the wire format: `Float32Array(SIGNAL_COUNT)` frames (worker -> renderer,
 * SharedArrayBuffer, Electron IPC, the local API). Append only; never reorder.
 */

export type Tier = "fast" | "medium" | "slow" | "tempo";

export interface SignalDef {
  id: string;
  label: string;
  tier: Tier;
  /** Natural range, used as the default input range of a mapping. */
  min: number;
  max: number;
  description: string;
}

export const SIGNALS = [
  // FAST (every hop, ~6 ms)
  { id: "immediate_energy", label: "Energy (instant)", tier: "fast", min: 0, max: 1, description: "RMS of the last ~10 ms" },
  { id: "onset_strength", label: "Onset strength", tier: "fast", min: 0, max: 1, description: "Spectral flux over its adaptive threshold" },
  { id: "percussive_peak", label: "Percussive peak", tier: "fast", min: 0, max: 1, description: "Any hit, decays in ~100 ms" },
  { id: "kick", label: "Kick", tier: "fast", min: 0, max: 1, description: "Low-band hit envelope (30-150 Hz), decays in ~120 ms" },
  { id: "snare", label: "Snare / clap", tier: "fast", min: 0, max: 1, description: "Mid-band hit envelope (180 Hz-4 kHz)" },
  { id: "hihat", label: "Hi-hat", tier: "fast", min: 0, max: 1, description: "High-band hit envelope (> 6 kHz)" },
  // MEDIUM (~12-30 ms smoothing)
  { id: "bass_energy", label: "Bass", tier: "medium", min: 0, max: 1, description: "20-400 Hz energy, relative to its recent peak" },
  { id: "mid_energy", label: "Mids", tier: "medium", min: 0, max: 1, description: "400-3600 Hz energy, relative to its recent peak" },
  { id: "high_energy", label: "Highs", tier: "medium", min: 0, max: 1, description: "3.6-20 kHz energy, relative to its recent peak" },
  { id: "brightness", label: "Brightness", tier: "medium", min: 0, max: 1, description: "Spectral centroid, log-scaled 100 Hz-8 kHz" },
  { id: "key_confidence", label: "Key confidence", tier: "slow", min: 0, max: 1, description: "Confidence of the detected key" },
  { id: "bass_energy_delta", label: "Bass change", tier: "medium", min: -1, max: 1, description: "Bass change per second (clamped)" },
  { id: "overall_energy_delta", label: "Energy change", tier: "medium", min: -1, max: 1, description: "Overall energy change per second (clamped)" },
  // SLOW (150 ms windows)
  { id: "overall_amplitude", label: "Amplitude (peak)", tier: "slow", min: 0, max: 1, description: "Peak absolute sample over 150 ms" },
  { id: "rms", label: "Loudness (RMS)", tier: "slow", min: 0, max: 1, description: "RMS over 150 ms" },
  { id: "spectral_density_low", label: "Share of lows", tier: "slow", min: 0, max: 1, description: "Proportion of spectral magnitude in the bass band" },
  { id: "spectral_density_mid", label: "Share of mids", tier: "slow", min: 0, max: 0.4, description: "Proportion in the mid band" },
  { id: "spectral_density_high", label: "Share of highs", tier: "slow", min: 0, max: 0.1, description: "Proportion in the high band" },
  { id: "average_energy", label: "Average energy", tier: "slow", min: 0, max: 0.5, description: "Mean RMS over ~1.5 s" },
  { id: "energy_variance", label: "Dynamics", tier: "slow", min: 0, max: 0.02, description: "Variance of RMS over ~1.5 s" },
  { id: "energy_trend", label: "Build-up / fade", tier: "slow", min: -1, max: 1, description: "Slope of recent RMS (building > 0)" },
  // TEMPO (BPM consensus every ~2 s, phase every hop)
  { id: "bpm", label: "BPM", tier: "tempo", min: 60, max: 200, description: "Consensus BPM (0 until locked)" },
  { id: "bpm_confidence", label: "BPM confidence", tier: "tempo", min: 0, max: 1, description: "Consensus confidence" },
  { id: "beat_phase", label: "Beat phase", tier: "tempo", min: 0, max: 1, description: "0 on the beat, rising to 1 before the next" },
  { id: "key_hue", label: "Key colour", tier: "slow", min: 0, max: 1, description: "Hue of the detected key on the circle of fifths" },
] as const satisfies readonly SignalDef[];

export type SignalId = (typeof SIGNALS)[number]["id"];
export const SIGNAL_COUNT = SIGNALS.length;
export const SIGNAL_INDEX = Object.fromEntries(SIGNALS.map((s, i) => [s.id, i])) as Record<SignalId, number>;

export const EVENTS = [
  { id: "beat", label: "Beat", description: "BPM-locked beat (falls back to kicks before lock)" },
  { id: "bar", label: "Bar", description: "Every 4th beat" },
  { id: "kick", label: "Kick", description: "Low-band onset" },
  { id: "snare", label: "Snare / clap", description: "Mid-band onset" },
  { id: "hihat", label: "Hi-hat", description: "High-band onset" },
  { id: "onset", label: "Onset", description: "Any attack (full-band spectral flux)" },
  { id: "energy_spike", label: "Energy spike", description: "Sudden loudness rise" },
  { id: "energy_drop", label: "Energy drop", description: "Sudden loudness fall" },
  { id: "silence_started", label: "Silence started", description: "Signal fell below the silence floor" },
  { id: "silence_ended", label: "Silence ended", description: "Signal came back" },
  { id: "key_change", label: "Key change", description: "Smoothed key changed" },
] as const;

export type EventId = (typeof EVENTS)[number]["id"];
export const EVENT_COUNT = EVENTS.length;
export const EVENT_INDEX = Object.fromEntries(EVENTS.map((e, i) => [e.id, i])) as Record<EventId, number>;

/** Everything one analysis step publishes. `eventCounts` only ever increase (consumers diff them). */
export interface AnalysisFrame {
  timeS: number;
  signals: Float32Array;
  eventCounts: Uint32Array;
  key: string | null;
  bpmEstimates?: Record<string, { bpm: number | null; confidence: number }>;
}

export function signalsToRecord(signals: ArrayLike<number>): Record<SignalId, number> {
  const out = {} as Record<SignalId, number>;
  SIGNALS.forEach((s, i) => (out[s.id] = signals[i]));
  return out;
}
