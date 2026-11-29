// Translations: English is the source, Georgian and Russian must have every key (checked by
// TypeScript and by i18n.test.ts). The language is a device setting (Settings → Language);
// "auto" follows the browser.
import { usePreferences } from "@/lib/preferences";
import { en, type MessageKey } from "./en";
import { ka } from "./ka";
import { ru } from "./ru";

export type Lang = "en" | "ka" | "ru";
export const LANGS: Lang[] = ["en", "ka", "ru"];
/** Each language named in itself, for the language picker. */
export const LANG_NAMES: Record<Lang, string> = { en: "English", ka: "ქართული", ru: "Русский" };

export const DICTIONARIES: Record<Lang, Record<MessageKey, string>> = { en, ka, ru };

/** Keys that have plural forms (`x_one`, `x_other`, …) can be used without the suffix. */
type PluralBase<K> = K extends `${infer B}_other` ? B : never;
export type TKey = MessageKey | PluralBase<MessageKey>;
export type Vars = Record<string, string | number>;

export function resolveLang(choice: Lang | "auto", browser: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages ?? []): Lang {
  if (choice !== "auto") return choice;
  for (const tag of browser) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "ka" || base === "ru" || base === "en") return base;
  }
  return "en";
}

/**
 * Looks up a text. `{name}` in the text is replaced from `vars`. With `vars.count` and plural
 * forms in the dictionary, the right form for the language is chosen (Russian has one/few/many).
 * A key missing in a language falls back to English, then to the key itself.
 */
export function translate(lang: Lang, key: TKey, vars?: Vars): string {
  const dict = DICTIONARIES[lang] as Record<string, string>;
  const fallback = en as Record<string, string>;
  let k: string = key;
  if (vars && typeof vars["count"] === "number" && `${key}_other` in fallback) {
    const form = new Intl.PluralRules(lang).select(vars["count"]);
    k = `${key}_${form}` in dict ? `${key}_${form}` : `${key}_other`;
  }
  const text = dict[k] ?? fallback[k] ?? key;
  return vars ? text.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : text;
}

export type T = (key: TKey, vars?: Vars) => string;

/** Current language and its t(). Re-renders when the language changes in Settings. */
export function useT(): { t: T; lang: Lang } {
  const { language } = usePreferences();
  const lang = resolveLang(language);
  return { t: (key, vars) => translate(lang, key, vars), lang };
}

/** "5 min ago" in the current language. */
export function timeAgo(iso: string, lang: Lang): string {
  const s = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: "short" });
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(0, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}

/** Date and time of a meetup, e.g. "Sat, 12 Dec, 18:00", in the current language. */
export function formatWhen(iso: string, lang: Lang): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(lang, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
}
