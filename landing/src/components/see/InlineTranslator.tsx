import { useEffect, useState } from "react";
import { Languages } from "lucide-react";
import { api } from "@/lib/api";
import type { TranslateResponse } from "@/lib/see";
import {
  formatLangName,
  inlineTranslationCache,
  needsTranslation,
  type InlineTranslationEntry,
} from "@/lib/translate";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";
import type { TranslateLang } from "../../../shared/validation";

/**
 * X-style inline translator for Feed posts, comments, and meetup cards.
 * Renders nothing when `needsTranslation(text, targetLang)` is false or when the server
 * confirms the text is already in `targetLang`. With `auto` (Settings → Translate feed
 * automatically) the translation is fetched and shown without a tap.
 */
export function InlineTranslator({
  itemId,
  text,
  targetLang,
  label,
  auto = false,
  className,
}: {
  itemId?: string;
  text: string;
  targetLang: TranslateLang;
  label?: string;
  auto?: boolean;
  className?: string;
}) {
  const { t, lang } = useT();
  const [entries, setEntries] = useState<Record<string, InlineTranslationEntry>>({});
  const [showingByKey, setShowingByKey] = useState<Record<string, boolean>>({});
  const [errorsByKey, setErrorsByKey] = useState<Record<string, string>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const wanted = needsTranslation(text, targetLang);
  const key = `${itemId ?? text}:${targetLang}`;
  const candidate = entries[key] ?? inlineTranslationCache.get(key);
  const entry = candidate && candidate.originalText === text ? candidate : undefined;

  // Automatic mode: translate once per text and language; a failure waits for Retry.
  useEffect(() => {
    if (auto && wanted && !entry && loadingKey !== key && !errorsByKey[key]) void runTranslate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, wanted, key]);

  if (!wanted || entry?.alreadyInTargetLang) return null;

  const showing = Boolean(entry && (showingByKey[key] ?? auto));
  const loading = loadingKey === key;
  const error = errorsByKey[key];

  async function runTranslate() {
    if (loadingKey === key) return;

    setErrorsByKey((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setLoadingKey(key);

    try {
      const res = await api<TranslateResponse>("/translate", {
        method: "POST",
        body: { text, targetLang },
      });
      const cached: InlineTranslationEntry = {
        originalText: text,
        translatedText: res.translatedText,
        sourceLang: res.sourceLang,
        alreadyInTargetLang: res.alreadyInTargetLang,
      };
      inlineTranslationCache.set(key, cached);
      setEntries((prev) => ({ ...prev, [key]: cached }));
      setShowingByKey((prev) => ({ ...prev, [key]: !res.alreadyInTargetLang }));
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : t("translate.failed");
      setErrorsByKey((prev) => ({ ...prev, [key]: message }));
    } finally {
      setLoadingKey((cur) => (cur === key ? null : cur));
    }
  }

  function handleToggle() {
    if (entry) {
      setShowingByKey((prev) => ({ ...prev, [key]: !showing }));
      return;
    }
    void runTranslate();
  }

  return (
    <div className={cn("mt-1.5", className)}>
      {showing && entry && (
        <div className="mb-1.5 rounded-2xl border border-border bg-muted/45 px-3.5 py-2.5 text-left text-sm leading-relaxed">
          <p className="mb-1 text-[11px] font-semibold text-primary">
            {t("translate.from", { lang: formatLangName(entry.sourceLang, lang) })}
          </p>
          <p className="whitespace-pre-wrap break-words">{entry.translatedText}</p>
        </div>
      )}
      <button
        type="button"
        disabled={loading}
        onClick={handleToggle}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
      >
        <Languages className="h-3.5 w-3.5" strokeWidth={1.75} />
        <span>
          {loading
            ? t("translate.working")
            : showing && entry
              ? t("translate.showOriginal", { lang: formatLangName(entry.sourceLang, lang) })
              : label ?? t("translate.post")}
        </span>
      </button>
      {error && (
        <p
          role="alert"
          className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span>{error}</span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void runTranslate()}
            className="font-semibold text-primary underline-offset-2 hover:underline disabled:opacity-60"
          >
            {t("translate.retry")}
          </button>
        </p>
      )}
    </div>
  );
}
