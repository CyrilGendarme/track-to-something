/** Animation models: built-in presets + the user's own, saved in localStorage. */
import { PRESETS, parseModel, newId, type AnimationModel } from "@tts/core";

const KEY = "tts:models:v1";
const ACTIVE = "tts:active-model";

export function loadUserModels(): AnimationModel[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    return (JSON.parse(raw) as unknown[]).map(parseModel);
  } catch {
    return [];
  }
}

export function saveUserModels(models: AnimationModel[]): void {
  localStorage.setItem(KEY, JSON.stringify(models));
}

export function isPreset(id: string): boolean {
  return PRESETS.some((p) => p.id === id);
}

export function loadActiveId(): string {
  return localStorage.getItem(ACTIVE) ?? PRESETS[0].id;
}

export function saveActiveId(id: string): void {
  localStorage.setItem(ACTIVE, id);
}

/** A user copy of any model (presets are read-only). */
export function duplicate(model: AnimationModel, name?: string): AnimationModel {
  return { ...structuredClone(model), id: newId("model"), name: name ?? `${model.name} (copy)` };
}

export function downloadJson(model: AnimationModel): void {
  const blob = new Blob([JSON.stringify(model, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${model.name.replace(/[^\w-]+/g, "_")}.tts-model.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
