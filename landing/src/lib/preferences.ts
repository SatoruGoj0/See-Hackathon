// Settings that belong to this device (theme, text size, motion, chat, browser notifications).
// They live in localStorage; account settings (which notifications, emails) are on the server.
import { useSyncExternalStore } from "react";

export type Theme = "system" | "light" | "dark";
export type Preferences = {
  /** Interface language; "auto" follows the browser (see src/i18n). */
  language: "auto" | "en" | "ka" | "ru";
  theme: Theme;
  largeText: boolean;
  reduceMotion: boolean;
  /** Enter sends a message; with this off, Enter adds a line and Ctrl/⌘+Enter sends. */
  enterToSend: boolean;
  /** Show browser notifications on this device (the browser also has to allow them). */
  browserNotifications: boolean;
  /** Translate other people's chat messages / feed posts into the interface language without a tap. */
  translateLang: "auto" | "en" | "ka" | "ru";
  autoTranslateChat: boolean;
  autoTranslateFeed: boolean;
};

export const DEFAULT_PREFERENCES: Preferences = {
  language: "auto",
  theme: "system",
  largeText: false,
  reduceMotion: false,
  enterToSend: true,
  browserNotifications: false,
  translateLang: "auto",
  autoTranslateChat: false,
  autoTranslateFeed: false,
};

export const PREFERENCES_KEY = "see-preferences";
const listeners = new Set<() => void>();
// The parsed settings are reused while the stored text is unchanged: React needs the same object
// back until something changes, and a change made in another tab is still picked up.
let cached: { raw: string | null; value: Preferences } | null = null;

function read(): Preferences {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(PREFERENCES_KEY);
  } catch {
    raw = null;
  }
  if (cached && cached.raw === raw) return cached.value;
  let stored: Partial<Preferences> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      stored = parsed as Partial<Preferences>;
  } catch {
    stored = {};
  }
  cached = { raw, value: { ...DEFAULT_PREFERENCES, ...stored } };
  return cached.value;
}

export function getPreferences(): Preferences {
  return typeof window === "undefined" ? DEFAULT_PREFERENCES : read();
}

export function setPreferences(patch: Partial<Preferences>) {
  const value = { ...read(), ...patch };
  const raw = JSON.stringify(value);
  try {
    window.localStorage.setItem(PREFERENCES_KEY, raw);
  } catch {
    // Private mode or full storage: the change still applies until the page reloads.
  }
  cached = { raw, value };
  applyPreferences(value);
  for (const l of listeners) l();
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getPreferences,
    () => DEFAULT_PREFERENCES,
  );
}

/** Puts the settings on <html> as classes; styles.css does the rest. */
export function applyPreferences(p: Preferences = getPreferences()) {
  const root = document.documentElement;
  const dark =
    p.theme === "dark" ||
    (p.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  root.classList.toggle("dark", dark);
  root.classList.toggle("text-large", p.largeText);
  root.classList.toggle("reduce-motion", p.reduceMotion);
  root.style.colorScheme = dark ? "dark" : "light";
  root.lang = languageOf(p.language);
}

/** Same rule as resolveLang in src/i18n, kept here so this file doesn't import the dictionaries. */
function languageOf(choice: Preferences["language"]): string {
  if (choice !== "auto") return choice;
  for (const tag of navigator.languages ?? []) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "ka" || base === "ru" || base === "en") return base;
  }
  return "en";
}

/** Follows the system theme while "system" is chosen. Call once in the browser. */
export function watchSystemTheme() {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (getPreferences().theme === "system") applyPreferences();
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/**
 * Runs in <head> before the page is drawn, so a dark theme doesn't flash white first.
 * Keep it in step with applyPreferences.
 */
export const PREFERENCES_BOOT_SCRIPT = `try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(PREFERENCES_KEY)})||"{}"),t=p.theme||"system",d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches),r=document.documentElement;r.classList.toggle("dark",d);r.classList.toggle("text-large",!!p.largeText);r.classList.toggle("reduce-motion",!!p.reduceMotion);r.style.colorScheme=d?"dark":"light";var l=p.language||"auto";if(l==="auto"){l="en";var b=navigator.languages||[];for(var i=0;i<b.length;i++){var x=String(b[i]).toLowerCase().split("-")[0];if(x==="ka"||x==="ru"||x==="en"){l=x;break}}}r.lang=l}catch(e){}`;
