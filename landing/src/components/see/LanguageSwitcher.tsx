import { Languages } from "lucide-react";
import { LANG_NAMES, LANGS, useT } from "@/i18n";
import { setPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";

/** Compact language picker for pages without Settings (landing, sign-in). */
export function LanguageSwitcher({ className }: { className?: string }) {
  const { t, lang } = useT();
  return (
    <label className={cn("relative inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-sm font-semibold text-muted-foreground hover:text-foreground", className)}>
      <Languages className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only">{t("settings.language")}</span>
      <select value={lang} onChange={(e) => setPreferences({ language: e.target.value as (typeof LANGS)[number] })}
        className="cursor-pointer appearance-none bg-transparent pr-1 outline-hidden">
        {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
      </select>
    </label>
  );
}
