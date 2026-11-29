import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Me } from "@/lib/see";
import { useT } from "@/i18n";

const STEPS = [
  { title: "tour.t1", body: "tour.b1" },
  { title: "tour.t2", body: "tour.b2" },
  { title: "tour.t3", body: "tour.b3" },
  { title: "tour.t4", body: "tour.b4" },
] as const;

/** Short tour, shown the first time someone opens a Space. Finishing or skipping it hides it for good. */
export function SpaceTour() {
  const qc = useQueryClient();
  const { t } = useT();
  const [step, setStep] = useState(0);
  const [open, setOpen] = useState(true);
  const finish = useMutation({
    mutationFn: () => api("/me", { method: "PATCH", body: { space_tour_done: true } }),
    onSuccess: () => qc.setQueryData<Me>(["me"], (me) => (me ? { ...me, space_tour_done: true } : me)),
  });
  if (!open) return null;

  const close = () => {
    setOpen(false);
    finish.mutate();
  };
  const current = STEPS[step]!;
  const last = step === STEPS.length - 1;

  return (
    <section aria-label={t("tour.label")} className="animate-enter mt-3 rounded-3xl bg-tint p-4">
      <p className="text-xs font-semibold text-muted-foreground">{t("tour.step", { n: step + 1, total: STEPS.length })}</p>
      <div key={step} className="animate-fade">
      <h2 className="mt-1 font-semibold">{t(current.title)}</h2>
      <p className="mt-1 text-sm leading-relaxed">{t(current.body)}</p>
      </div>
      <div className="mt-4 flex items-center gap-2">
        {step > 0 && (
          <button onClick={() => setStep(step - 1)} className="h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground hover:bg-card">{t("common.back")}</button>
        )}
        <button onClick={() => (last ? close() : setStep(step + 1))} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">
          {last ? t("tour.gotIt") : t("tour.next")}
        </button>
        {!last && (
          <button onClick={close} className="ml-auto h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground hover:bg-card">{t("tour.skip")}</button>
        )}
      </div>
    </section>
  );
}
