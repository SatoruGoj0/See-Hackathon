import { Languages } from "lucide-react";
import { LANG_NAMES, LANGS, useT } from "@/i18n";
import { setPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";

/** Compact language picker for pages without Settings (landing, sign-in). */
export function LanguageSwitcher({ className }: { className?: string }) {
  const { t, lang } = useT();
  return (
    <label className={cn("relative inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-semibold text-muted-foreground focus-within:ring-1 focus-within:ring-ring hover:text-foreground", className)}>
      <Languages className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
      {/* Short code on phones, full name from sm; the real select lies on top, invisible. */}
      <span aria-hidden="true" className="uppercase sm:hidden">{lang}</span>
      <span aria-hidden="true" className="hidden sm:inline">{LANG_NAMES[lang]}</span>
      <select value={lang} onChange={(e) => setPreferences({ language: e.target.value as (typeof LANGS)[number] })}
        aria-label={t("settings.language")}
        className="absolute inset-0 cursor-pointer appearance-none opacity-0">
        {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
      </select>
    </label>
  );
}
