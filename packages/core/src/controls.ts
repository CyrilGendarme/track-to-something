/**
 * Everything an animation model can drive. Values are 0-1 (as in moshpro `outputs/targets.py`).
 *   video.*   parameters of the WebGL effect chain (packages/visuals)
 *   lights.*  DDP LED strip renderer (desktop)
 *   midi.<channel>.<cc>  a MIDI CC (MoshPro or any app), value × 127
 */

export interface ControlDef {
  id: string;
  label: string;
  default: number;
  description: string;
  group: "colour" | "motion" | "distortion" | "texture" | "lights" | "global";
}

export const VIDEO_CONTROLS = [
  { id: "video.brightness", label: "Brightness", default: 1, group: "colour", description: "Overall brightness (0 = black)" },
  { id: "video.hue_amount", label: "Hue amount", default: 0, group: "colour", description: "Hue rotation amount towards the key colour + hue" },
  { id: "video.hue", label: "Hue", default: 0, group: "colour", description: "Extra hue rotation (0-1 = full circle)" },
  { id: "video.saturation", label: "Saturation", default: 0.5, group: "colour", description: "0 grey, 0.5 unchanged, 1 boosted" },
  { id: "video.posterize", label: "Posterize", default: 0, group: "colour", description: "Colour levels reduction" },
  { id: "video.solarize", label: "Solarize", default: 0, group: "colour", description: "Inverts the bright parts" },
  { id: "video.bleach", label: "Bleach", default: 0, group: "colour", description: "Washed-out look" },
  { id: "video.flash", label: "Flash", default: 0, group: "colour", description: "White flash" },
  { id: "video.zoom", label: "Zoom", default: 0, group: "motion", description: "Zoom in (pulse on beats)" },
  { id: "video.rotate", label: "Rotate", default: 0, group: "motion", description: "Rotation (0 = none, 1 = half a turn)" },
  { id: "video.shake", label: "Shake", default: 0, group: "motion", description: "Random frame offset" },
  { id: "video.speed", label: "Speed", default: 0.3, group: "global", description: "Speed of generated backgrounds and wobble/melt motion" },
  { id: "video.wobble", label: "Wobble", default: 0, group: "distortion", description: "Wavy displacement" },
  { id: "video.melt", label: "Melt", default: 0, group: "distortion", description: "Downward dripping displacement" },
  { id: "video.bulge", label: "Bulge", default: 0, group: "distortion", description: "Fish-eye from the centre" },
  { id: "video.displace", label: "Displace", default: 0, group: "distortion", description: "Luma displacement (bright pixels push)" },
  { id: "video.kaleido", label: "Kaleidoscope", default: 0, group: "distortion", description: "Mirror segments (0 off, 1 = 12 segments)" },
  { id: "video.rgb_shift", label: "RGB split", default: 0, group: "texture", description: "Red/blue channel separation" },
  { id: "video.slices", label: "Slices", default: 0, group: "texture", description: "Horizontal slices shifted sideways" },
  { id: "video.glitch", label: "Glitch", default: 0, group: "texture", description: "Blocky digital glitch" },
  { id: "video.glow", label: "Glow", default: 0, group: "texture", description: "Bloom on bright areas" },
  { id: "video.grain", label: "Grain", default: 0, group: "texture", description: "Film grain" },
  { id: "video.feedback", label: "Feedback", default: 0, group: "texture", description: "Trails: mixes in the previous frame" },
] as const satisfies readonly ControlDef[];

export const LIGHT_CONTROLS = [
  { id: "lights.intensity", label: "Intensity", default: 1, group: "lights", description: "Master brightness" },
  { id: "lights.hue", label: "Hue", default: 0, group: "lights", description: "Colour, added to the key's hue" },
  { id: "lights.saturation", label: "Saturation", default: 1, group: "lights", description: "0 white, 1 full colour" },
  { id: "lights.fill", label: "Fill (VU)", default: 1, group: "lights", description: "Lit fraction from the centre" },
  { id: "lights.chase", label: "Chase", default: 0, group: "lights", description: "Moving wave speed" },
  { id: "lights.sparkle", label: "Sparkle", default: 0, group: "lights", description: "Random white sparkles" },
  { id: "lights.strobe", label: "Strobe", default: 0, group: "lights", description: "White flash" },
] as const satisfies readonly ControlDef[];

export const CONTROLS: readonly ControlDef[] = [...VIDEO_CONTROLS, ...LIGHT_CONTROLS];
export type VideoControlId = (typeof VIDEO_CONTROLS)[number]["id"];
export type LightControlId = (typeof LIGHT_CONTROLS)[number]["id"];
/** Any control id, including `midi.<channel 0-15>.<cc 0-127>`. */
export type ControlId = VideoControlId | LightControlId | `midi.${number}.${number}`;

export const CONTROL_DEFAULTS: Record<string, number> = Object.fromEntries(CONTROLS.map((c) => [c.id, c.default]));

export function isMidiTarget(id: string): boolean {
  return /^midi\.\d{1,2}\.\d{1,3}$/.test(id);
}

export function parseMidiTarget(id: string): { channel: number; cc: number } | null {
  const m = /^midi\.(\d{1,2})\.(\d{1,3})$/.exec(id);
  if (!m) return null;
  const channel = Number(m[1]);
  const cc = Number(m[2]);
  return channel <= 15 && cc <= 127 ? { channel, cc } : null;
}

/** MoshPro effect CCs (moshpro `src/effects/available.py`), channel 0. */
export const MOSHPRO_CC: Record<string, number> = {
  "hue cycle (amount)": 1,
  "hue cycle (hue)": 26,
  melt: 4,
  wobble: 5,
  shake: 6,
  "hard glitch": 8,
  solarize: 11,
  bleach: 12,
  glow: 13,
  grain: 15,
  posterize: 16,
  "half tone": 17,
  "lino cut": 18,
  "transform 3d": 19,
  "luma mesh": 20,
  bulge: 21,
  slices: 22,
  jitter: 23,
  "rgb shift": 25,
};
