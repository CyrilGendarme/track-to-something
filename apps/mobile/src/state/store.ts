/**
 * App state (Redux Toolkit). Live analysis values never go through the store (they change 60
 * times a second and are read straight from MobileAudio by the stage and the meters); the store
 * keeps what the screens show: the tab, the input, the background, the animation models.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { PRESETS, parseModel, type AnimationModel } from "@tts/core";
import type { GeneratedPattern } from "@tts/visuals";
import { useDispatch, useSelector, type TypedUseSelectorHook } from "react-redux";

export type Tab = "studio" | "model" | "credits";
export type Background = { kind: "pattern"; pattern: GeneratedPattern } | { kind: "image"; uri: string; width: number; height: number };

interface UiState {
  tab: Tab;
  immersive: boolean;
  input: "none" | "mic" | "file";
  fileName: string | null;
  error: string | null;
  background: Background;
  resolution: [number, number];
}

const ui = createSlice({
  name: "ui",
  initialState: { tab: "studio", immersive: false, input: "none", fileName: null, error: null, background: { kind: "pattern", pattern: "plasma" }, resolution: [1280, 720] } as UiState,
  reducers: {
    setTab: (s, a: PayloadAction<Tab>) => void (s.tab = a.payload),
    setImmersive: (s, a: PayloadAction<boolean>) => void (s.immersive = a.payload),
    setInput: (s, a: PayloadAction<{ input: UiState["input"]; fileName?: string | null }>) => {
      s.input = a.payload.input;
      s.fileName = a.payload.fileName ?? null;
    },
    setError: (s, a: PayloadAction<string | null>) => void (s.error = a.payload),
    setBackground: (s, a: PayloadAction<Background>) => void (s.background = a.payload),
    setResolution: (s, a: PayloadAction<[number, number]>) => void (s.resolution = a.payload),
  },
});

interface ModelsState {
  user: AnimationModel[];
  activeId: string;
}

const models = createSlice({
  name: "models",
  initialState: { user: [], activeId: PRESETS[0].id } as ModelsState,
  reducers: {
    hydrate: (s, a: PayloadAction<ModelsState>) => {
      s.user = a.payload.user;
      s.activeId = a.payload.activeId;
    },
    select: (s, a: PayloadAction<string>) => void (s.activeId = a.payload),
    /** Saves a user model (insert or replace) and makes it active. */
    save: (s, a: PayloadAction<AnimationModel>) => {
      const i = s.user.findIndex((m) => m.id === a.payload.id);
      if (i >= 0) s.user[i] = a.payload;
      else s.user.push(a.payload);
      s.activeId = a.payload.id;
    },
    remove: (s, a: PayloadAction<string>) => {
      s.user = s.user.filter((m) => m.id !== a.payload);
      if (s.activeId === a.payload) s.activeId = PRESETS[0].id;
    },
  },
});

export const actions = { ...ui.actions, ...models.actions };

export const store = configureStore({ reducer: { ui: ui.reducer, models: models.reducer } });
export type RootState = ReturnType<typeof store.getState>;
export const useAppDispatch: () => typeof store.dispatch = useDispatch;
export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;

export function activeModel(s: RootState): AnimationModel {
  return s.models.user.find((m) => m.id === s.models.activeId) ?? PRESETS.find((m) => m.id === s.models.activeId) ?? PRESETS[0];
}
export const isPreset = (id: string) => PRESETS.some((p) => p.id === id);

// ── Persistence of the user's models ────────────────────────────────────────
const KEY = "tts.models.v1";

export async function loadModels(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return;
    const data = JSON.parse(raw) as { user?: unknown[]; activeId?: string };
    const user = (data.user ?? []).flatMap((m) => {
      try {
        return [parseModel(m)];
      } catch {
        return [];
      }
    });
    store.dispatch(models.actions.hydrate({ user, activeId: data.activeId ?? PRESETS[0].id }));
  } catch {
    /* first launch or unreadable: keep the presets */
  }
}

let last: ModelsState | null = null;
store.subscribe(() => {
  const m = store.getState().models;
  if (m === last) return;
  last = m;
  AsyncStorage.setItem(KEY, JSON.stringify(m)).catch(() => undefined);
});

/** For PopuriCredits: caches the Popuri apps catalogue between launches. */
export const kvStore = {
  getItem: (k: string) => AsyncStorage.getItem(k),
  setItem: (k: string, v: string) => AsyncStorage.setItem(k, v),
};
