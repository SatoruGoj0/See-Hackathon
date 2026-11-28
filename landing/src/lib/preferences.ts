// Settings that belong to this device (theme, text size, motion, chat, browser notifications).
// They live in localStorage; account settings (which notifications, emails) are on the server.
import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
export type Preferences = {
  theme: Theme;
  largeText: boolean;
  reduceMotion: boolean;
  /** Enter sends a message; with this off, Enter adds a line and Ctrl/⌘+Enter sends. */
  enterToSend: boolean;
  /** Show browser notifications on this device (the browser also has to allow them). */
  browserNotifications: boolean;
};

export const DEFAULT_PREFERENCES: Preferences = {
  theme: "system",
  largeText: false,
  reduceMotion: false,
  enterToSend: true,
  browserNotifications: false,
};

export const PREFERENCES_KEY = "see-preferences";
const listeners = new Set<() => void>();
let cached: Preferences | null = null;

function read(): Preferences {
  if (cached) return cached;
  let stored: Partial<Preferences> = {};
  try {
    stored = JSON.parse(window.localStorage.getItem(PREFERENCES_KEY) ?? "{}") as Partial<Preferences>;
  } catch {
    stored = {};
  }
  cached = { ...DEFAULT_PREFERENCES, ...stored };
  return cached;
}

export function getPreferences(): Preferences {
  return typeof window === "undefined" ? DEFAULT_PREFERENCES : read();
}

export function setPreferences(patch: Partial<Preferences>) {
  cached = { ...read(), ...patch };
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(cached));
  } catch {
    // Private mode or full storage: the change still applies until the page reloads.
  }
  applyPreferences(cached);
  for (const l of listeners) l();
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    getPreferences,
    () => DEFAULT_PREFERENCES,
  );
}

/** Puts the settings on <html> as classes; styles.css does the rest. */
export function applyPreferences(p: Preferences = getPreferences()) {
  const root = document.documentElement;
  const dark = p.theme === "dark" || (p.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", dark);
  root.classList.toggle("text-large", p.largeText);
  root.classList.toggle("reduce-motion", p.reduceMotion);
  root.style.colorScheme = dark ? "dark" : "light";
}

/** Follows the system theme while "system" is chosen. Call once in the browser. */
export function watchSystemTheme() {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => { if (getPreferences().theme === "system") applyPreferences(); };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/**
 * Runs in <head> before the page is drawn, so a dark theme doesn't flash white first.
 * Keep it in step with applyPreferences.
 */
export const PREFERENCES_BOOT_SCRIPT = `try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(PREFERENCES_KEY)})||"{}"),t=p.theme||"system",d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches),r=document.documentElement;r.classList.toggle("dark",d);r.classList.toggle("text-large",!!p.largeText);r.classList.toggle("reduce-motion",!!p.reduceMotion);r.style.colorScheme=d?"dark":"light"}catch(e){}`;
