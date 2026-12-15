/**
 * Starter animation models, converted from moshpro `visual_effects_configs` (configA,
 * configA_soft, progressive.py) plus two originals. MIDI values 0-127 become 0-1 (÷127),
 * as moshpro does for its video/light targets. MoshPro CC targets keep their numbers.
 */
import type { AnimationModel, Mapping, Pulse } from "./model";
import type { EventId, SignalId } from "./signals";

const r = (midi: number) => Math.round((midi / 127) * 1000) / 1000;
let n = 0;
function map(source: SignalId, target: string, inMin: number, inMax: number, outMin: number, outMax: number, extra: Partial<Mapping> = {}): Mapping {
  return { id: `preset_m${++n}`, enabled: true, source, target, inMin, inMax, outMin, outMax, curve: "linear", attackMs: 10, releaseMs: 90, ...extra };
}
function pulse(event: EventId, target: string, outMax: number, durationMs: number, extra: Partial<Pulse> = {}): Pulse {
  return { id: `preset_p${++n}`, enabled: true, event, target, outMin: 0, outMax, durationMs, shape: "triangle", ...extra };
}

function configA(soft: boolean): AnimationModel {
  const k = (a: number, b: number) => r(soft ? b : a);
  return {
    version: 1,
    id: soft ? "configA_soft" : "configA",
    name: soft ? "Config A (soft)" : "Config A",
    description: "From moshpro configA" + (soft ? "_soft: same mappings, lower amounts." : ": kick flash, beat zoom, bass wobble, mids hue, highs grain/glow, loudness speed."),
    base: {},
    mappings: [
      // fast.py
      map("percussive_peak", "video.flash", 0.3, 1, 0, k(35, 22), { attackMs: 0, releaseMs: 60 }),
      // medium.py
      map("bass_energy", "video.wobble", 0.1, 0.9, 0, k(70, 32)),
      map("bass_energy", "video.bulge", 0.5, 1, 0, k(40, 16)),
      map("bass_energy", "lights.fill", 0.05, 0.9, r(15), 1),
      map("mid_energy", "video.hue_amount", 0.1, 0.9, r(20), 1, { releaseMs: 250 }),
      map("high_energy", "video.grain", 0.2, 1, 0, r(60)),
      map("high_energy", "video.glow", 0.3, 1, 0, r(80)),
      map("high_energy", "lights.sparkle", 0.4, 1, 0, r(90)),
      // slow.py
      map("overall_amplitude", "midi.0.1", 0.4, 0.85, r(64), 1, { releaseMs: 400 }), // MoshPro hue cycle (amount)
      map("average_energy", "midi.0.5", 0.05, 0.35, k(20, 10), k(89, 40), { releaseMs: 400 }), // MoshPro wobble
      map("spectral_density_mid", "midi.0.16", 0, 0.2, 0, 1, { releaseMs: 400 }), // MoshPro posterize
      map("spectral_density_high", "midi.0.15", 0, 0.03, 0, r(70), { releaseMs: 400, randomness: 0.02 }), // MoshPro grain
      map("overall_amplitude", "video.speed", 0.4, 0.85, r(20), r(100), { releaseMs: 600 }),
      map("overall_amplitude", "lights.intensity", 0.4, 0.85, r(50), 1, { releaseMs: 300 }),
    ],
    pulses: [
      pulse("beat", "video.zoom", k(40, 14), 160),
      pulse("beat", "lights.strobe", k(90, 25), 100),
      pulse("onset", "video.rgb_shift", k(60, 50), 120),
    ],
  };
}

export const PRESETS: AnimationModel[] = [
  configA(false),
  configA(true),
  {
    version: 1,
    id: "progressive",
    name: "Progressive",
    description: "From moshpro progressive.py: 25 % chance per bar to ramp bleach / solarize / posterize over 8, 16 or 32 beats, on a gentle bass base.",
    base: {},
    mappings: [map("bass_energy", "video.wobble", 0.1, 0.9, 0, 0.25, { releaseMs: 200 })],
    pulses: [pulse("bar", "video.zoom", 0.2, 300)],
    progressive: { enabled: true, probabilityPerBar: 0.25, targets: ["video.bleach", "video.solarize", "video.posterize"], beatChoices: [8, 16, 32] },
  },
  {
    version: 1,
    id: "kaleido_tunnel",
    name: "Kaleido tunnel",
    description: "Kaleidoscope + feedback trails, kicks punch the zoom, key sets the colour.",
    base: { "video.feedback": 0.55, "video.kaleido": 0.5, "video.hue_amount": 0.8 },
    mappings: [
      map("bass_energy", "video.kaleido", 0, 1, 0.35, 0.9, { curve: "smooth", releaseMs: 250 }),
      map("high_energy", "video.rgb_shift", 0.2, 1, 0, 0.4),
      map("beat_phase", "video.rotate", 0, 1, 0, 0.15, { attackMs: 0, releaseMs: 0 }),
      map("energy_trend", "video.feedback", -0.3, 0.6, 0.4, 0.85, { releaseMs: 800 }),
    ],
    pulses: [pulse("kick", "video.zoom", 0.35, 140, { shape: "decay" }), pulse("snare", "video.glitch", 0.5, 90, { shape: "decay" })],
  },
  {
    version: 1,
    id: "glitch_storm",
    name: "Glitch storm",
    description: "Hard: snares glitch and slice, hi-hats grain, drops (energy spikes) flash.",
    base: { "video.saturation": 0.7 },
    mappings: [
      map("snare", "video.slices", 0.2, 1, 0, 0.8, { attackMs: 0, releaseMs: 80 }),
      map("hihat", "video.grain", 0, 1, 0.05, 0.6, { attackMs: 0 }),
      map("bass_energy", "video.displace", 0.2, 1, 0, 0.6),
      map("brightness", "video.hue", 0, 1, 0, 1, { releaseMs: 500 }),
    ],
    pulses: [pulse("energy_spike", "video.flash", 0.8, 200, { shape: "decay" }), pulse("kick", "video.shake", 0.5, 100, { shape: "decay" }), pulse("onset", "video.glitch", 0.35, 80)],
  },
];
