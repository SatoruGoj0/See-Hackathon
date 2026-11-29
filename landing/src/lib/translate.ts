import type { TranslateLang } from "../../shared/validation";
import { useT } from "../i18n";
import { setPreferences, usePreferences } from "./preferences";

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

/** A language's name in the interface language ("Georgian", "грузинский", "ქართული"). */
export function formatLangName(code: string, uiLang = "en"): string {
  const norm = code.trim().toLowerCase();
  try {
    const name = new Intl.DisplayNames([uiLang], { type: "language" }).of(norm);
    if (name && name.toLowerCase() !== norm) return name;
  } catch {
    // Unknown code or no Intl.DisplayNames: fall back below.
  }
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

/**
 * Translation settings: defaults to following the interface language (`translateLang === "auto"`),
 * with quick overrides for EN / KA / RU and auto-translate toggles synced across Chat, Feed, and Settings.
 */
export function useTranslatePreferences(): {
  preferredLang: TranslateLang;
  setPreferredLang: (lang: TranslateLang) => void;
  autoTranslateChat: boolean;
  setAutoTranslateChat: (enabled: boolean) => void;
  autoTranslateFeed: boolean;
  setAutoTranslateFeed: (enabled: boolean) => void;
} {
  const { lang } = useT();
  const { translateLang, autoTranslateChat, autoTranslateFeed } = usePreferences();
  return {
    preferredLang: translateLang === "auto" ? lang : translateLang,
    setPreferredLang: (next) => setPreferences({ translateLang: next }),
    autoTranslateChat,
    setAutoTranslateChat: (enabled) => setPreferences({ autoTranslateChat: enabled }),
    autoTranslateFeed,
    setAutoTranslateFeed: (enabled) => setPreferences({ autoTranslateFeed: enabled }),
  };
}
