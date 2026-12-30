import type { WordRef } from "@/engine/types";

export type Theme = "light" | "night" | "auto";

export interface Settings {
  translationId: number;
  /** Multipliers applied to the responsive base sizes. */
  arabicScale: number;
  latinScale: number;
  autoScroll: boolean;
  showTransliteration: boolean;
  showTranslation: boolean;
  /** From memory: words stay covered until they have been recited. */
  hideUpcoming: boolean;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = {
  translationId: 20,
  arabicScale: 1,
  latinScale: 1,
  autoScroll: true,
  showTransliteration: true,
  showTranslation: true,
  hideUpcoming: false,
  theme: "light",
};

/** Also read by the inline script in the layout that sets the theme early. */
export const SETTINGS_KEY = "ayn-settings";
/** Older names of this app; saved settings and places are still read. */
export const LEGACY_KEYS = ["rihal-settings", "tilawah-settings"];
const PLACE_KEY = "ayn-place";
const LEGACY_PLACE_KEYS = ["rihal-place", "tilawah-place"];

const listeners = new Set<() => void>();
let current: Settings | null = null;

function read(): Settings {
  try {
    const raw =
      localStorage.getItem(SETTINGS_KEY) ??
      LEGACY_KEYS.map((k) => localStorage.getItem(k)).find(Boolean);
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw ?? "{}") as Partial<Settings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export const settingsStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  get(): Settings {
    return (current ??= read());
  },
  getServer(): Settings {
    return DEFAULT_SETTINGS;
  },
  update(patch: Partial<Settings>) {
    current = { ...settingsStore.get(), ...patch };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(current));
    } catch {
      // Private browsing: settings last for this visit only.
    }
    listeners.forEach((fn) => fn());
  },
};

export function resolveTheme(theme: Theme): "light" | "night" {
  if (theme !== "auto") return theme;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "night" : "light";
}

/* ---- the place the reader last reached, kept between visits ---- */

const placeListeners = new Set<() => void>();
let lastPlace: WordRef | null | undefined;

function readPlace(): WordRef | null {
  try {
    const raw =
      localStorage.getItem(PLACE_KEY) ??
      LEGACY_PLACE_KEYS.map((k) => localStorage.getItem(k)).find(Boolean);
    const p = JSON.parse(raw ?? "null") as WordRef | null;
    const valid =
      p && Number.isInteger(p.surah) && Number.isInteger(p.ayah) && Number.isInteger(p.word);
    return valid && p.surah >= 1 && p.surah <= 114 && p.ayah >= 1 ? p : null;
  } catch {
    return null;
  }
}

export const lastPlaceStore = {
  subscribe(fn: () => void) {
    placeListeners.add(fn);
    return () => void placeListeners.delete(fn);
  },
  get(): WordRef | null {
    if (lastPlace === undefined) lastPlace = readPlace();
    return lastPlace;
  },
  getServer(): WordRef | null {
    return null;
  },
  save(ref: WordRef) {
    const old = lastPlaceStore.get();
    if (old && old.surah === ref.surah && old.ayah === ref.ayah && old.word === ref.word) return;
    lastPlace = ref;
    try {
      localStorage.setItem(PLACE_KEY, JSON.stringify(ref));
    } catch {
      // Private browsing: the place lasts for this visit only.
    }
    placeListeners.forEach((fn) => fn());
  },
};
