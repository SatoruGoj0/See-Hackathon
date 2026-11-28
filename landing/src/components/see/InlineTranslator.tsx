import { useState } from "react";
import { Languages } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { TranslateResponse } from "@/lib/see";
import { formatLangName, needsTranslation } from "@/lib/translate";
import { cn } from "@/lib/utils";
import type { TranslateLang } from "../../../shared/validation";

type CachedEntry = {
  translatedText: string;
  sourceLang: string;
  alreadyInTargetLang: boolean;
  showing: boolean;
};

/**
 * X-style inline translator for Feed posts, comments, and meetup descriptions.
 * Renders nothing when `needsTranslation(text, targetLang)` is false or when the server
 * confirms the text is already in `targetLang`.
 */
export function InlineTranslator({
  text,
  targetLang,
  label = "Translate post",
  className,
}: {
  text: string;
  targetLang: TranslateLang;
  label?: string;
  className?: string;
}) {
  const [cache, setCache] = useState<Record<string, CachedEntry>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  if (!needsTranslation(text, targetLang)) return null;

  const key = `${targetLang}:${text}`;
  const entry = cache[key];
  if (entry?.alreadyInTargetLang) return null;

  async function handleToggle() {
    if (entry) {
      setCache((prev) => ({
        ...prev,
        [key]: { ...entry, showing: !entry.showing },
      }));
      return;
    }
    if (loadingKey === key) return;

    setLoadingKey(key);
    try {
      const res = await api<TranslateResponse>("/translate", {
        method: "POST",
        body: { text, targetLang },
      });
      setCache((prev) => ({
        ...prev,
        [key]: {
          translatedText: res.translatedText,
          sourceLang: res.sourceLang,
          alreadyInTargetLang: res.alreadyInTargetLang,
          showing: !res.alreadyInTargetLang,
        },
      }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Translation service temporarily unavailable");
    } finally {
      setLoadingKey((cur) => (cur === key ? null : cur));
    }
  }

  const loading = loadingKey === key;

  return (
    <div className={cn("mt-1.5", className)}>
      {entry?.showing && (
        <div className="mb-1.5 rounded-2xl border border-border bg-muted/45 px-3.5 py-2.5 text-left text-sm leading-relaxed">
          <p className="mb-1 text-[11px] font-semibold text-primary">
            Translated from {formatLangName(entry.sourceLang)}
          </p>
          <p className="whitespace-pre-wrap break-words">{entry.translatedText}</p>
        </div>
      )}
      <button
        type="button"
        disabled={loading}
        onClick={() => void handleToggle()}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
      >
        <Languages className="h-3.5 w-3.5" strokeWidth={1.75} />
        <span>
          {loading
            ? "Translating…"
            : entry?.showing
              ? `Translated from ${formatLangName(entry.sourceLang)} · Show original`
              : label}
        </span>
      </button>
    </div>
  );
}
