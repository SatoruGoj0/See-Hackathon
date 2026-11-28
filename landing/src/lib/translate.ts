import { useEffect, useState } from "react";
import type { TranslateLang } from "../../shared/validation";

const LANG_STORAGE_KEY = "see-translate-lang";
const AUTO_CHAT_STORAGE_KEY = "see-auto-translate-chat";
const PREFS_EVENT = "see-translate-prefs";

export type InlineTranslationEntry = {
  originalText: string;
  translatedText: string;
  sourceLang: string;
  alreadyInTargetLang: boolean;
};

export const inlineTranslationCache = new Map<string, InlineTranslationEntry>();

export function clearInlineTranslationCache() {
  inlineTranslationCache.clear();
}

const LANG_NAME: Record<string, string> = {
  en: "English",
  ka: "Georgian",
  ru: "Russian",
};

export function formatLangName(code: string): string {
  const norm = code.trim().toLowerCase();
  return LANG_NAME[norm] ?? norm.toUpperCase();
}

/**
 * Determines whether `text` likely needs translation into `targetLang` so we avoid
 * unnecessary API calls or showing Translate buttons on matching-language content.
 */
export function needsTranslation(text: string, targetLang: TranslateLang): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  let georgian = 0;
  let cyrillic = 0;
  let latin = 0;
  let otherLetters = 0;

  for (const ch of trimmed) {
    if (!/\p{L}/u.test(ch)) continue;
    if (/[\u10A0-\u10FF\u1C90-\u1CBF]/.test(ch)) georgian++;
    else if (/[\u0400-\u04FF]/.test(ch)) cyrillic++;
    else if (/[A-Za-z\u00C0-\u024F]/.test(ch)) latin++;
    else otherLetters++;
  }

  const totalLetters = georgian + cyrillic + latin + otherLetters;
  if (totalLetters === 0) return false;

  if (targetLang === "en") {
    return georgian + cyrillic + otherLetters > 0;
  }
  if (targetLang === "ka") {
    return !(georgian > 0 && georgian >= totalLetters * 0.5);
  }
  return !(cyrillic > 0 && cyrillic >= totalLetters * 0.5);
}

export function readPreferredTranslateLang(): TranslateLang {
  try {
    if (typeof window === "undefined" || !window.localStorage) return "en";
    const v = window.localStorage.getItem(LANG_STORAGE_KEY);
    return v === "ka" || v === "ru" || v === "en" ? v : "en";
  } catch {
    return "en";
  }
}

export function readAutoTranslateChat(): boolean {
  try {
    if (typeof window === "undefined" || !window.localStorage) return false;
    return window.localStorage.getItem(AUTO_CHAT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function notifyPrefsChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PREFS_EVENT));
  }
}

export function useTranslatePreferences() {
  const [preferredLang, setLangState] = useState<TranslateLang>(readPreferredTranslateLang);
  const [autoTranslateChat, setAutoState] = useState<boolean>(readAutoTranslateChat);

  useEffect(() => {
    const sync = () => {
      setLangState(readPreferredTranslateLang());
      setAutoState(readAutoTranslateChat());
    };
    window.addEventListener(PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const setPreferredLang = (lang: TranslateLang) => {
    setLangState(lang);
    try {
      window.localStorage?.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    notifyPrefsChanged();
  };

  const setAutoTranslateChat = (enabled: boolean) => {
    setAutoState(enabled);
    try {
      window.localStorage?.setItem(AUTO_CHAT_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      // Ignore storage errors in restricted contexts.
    }
    notifyPrefsChanged();
  };

  return {
    preferredLang,
    setPreferredLang,
    autoTranslateChat,
    setAutoTranslateChat,
  };
}
