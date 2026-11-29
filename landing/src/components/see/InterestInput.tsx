import { useState } from "react";
import { Plus, X } from "lucide-react";
import { LIMITS, normalizeInterests } from "../../../shared/validation";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

type InterestInputProps = {
  value: string[];
  onChange: (interests: string[]) => void;
  className?: string;
};

export function InterestInput({ value, onChange, className }: InterestInputProps) {
  const { t } = useT();
  const [draft, setDraft] = useState("");
  const full = value.length >= LIMITS.interests;

  const addInterest = () => {
    if (!draft.trim() || full) return;
    onChange(normalizeInterests([...value, draft]));
    setDraft("");
  };

  return (
    <div className={className}>
      <label htmlFor="new-interest" className="text-sm font-semibold">{t("interests.label")}</label>
      <p className="mt-1 text-sm text-muted-foreground">{t("interests.hint")}</p>
      <div className="mt-3 flex gap-2">
        <input
          id="new-interest"
          value={draft}
          maxLength={LIMITS.interest}
          disabled={full}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== ",") return;
            event.preventDefault();
            addInterest();
          }}
          placeholder={full ? t("interests.full") : t("interests.placeholder")}
          className="h-14 min-w-0 flex-1 rounded-2xl border border-input bg-card px-4 text-base outline-hidden focus:border-accent disabled:opacity-60"
        />
        <button
          type="button"
          onClick={addInterest}
          disabled={!draft.trim() || full}
          aria-label={t("interests.add")}
          className="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground disabled:opacity-40"
        >
          <Plus className="h-5 w-5" strokeWidth={1.5} />
        </button>
      </div>
      {value.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-2" aria-label={t("interests.yours")}>
          {value.map((interest) => (
            <li key={interest} className={cn("inline-flex max-w-full items-center gap-2 rounded-full bg-tint py-2 pl-4 pr-2 text-sm font-medium text-accent")}>
              <span className="break-words">{interest}</span>
              <button
                type="button"
                onClick={() => onChange(value.filter((item) => item !== interest))}
                aria-label={t("interests.remove", { name: interest })}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full hover:bg-card"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted-foreground">{t("interests.count", { n: value.length, max: LIMITS.interests })}</p>
    </div>
  );
}
