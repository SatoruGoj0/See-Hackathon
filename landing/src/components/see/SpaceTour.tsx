import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Me } from "@/lib/see";

const STEPS = [
  { title: "Your Space", body: "Everyone in this Space sees the chat. Say hello." },
  { title: "Topic of the day", body: "Share it in the chat when you need a conversation starter." },
  { title: "Games", body: "Open the Games tab to play Two Truths and a Lie or Would You Rather with the group." },
  { title: "Space menu", body: "To leave the Space or clear the chat for yourself, open the ⋯ menu next to the Space name." },
];

/** Short tour, shown the first time someone opens a Space. Finishing or skipping it hides it for good. */
export function SpaceTour() {
  const qc = useQueryClient();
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
    <section aria-label="Space tour" className="mt-4 rounded-3xl bg-tint p-5">
      <p className="text-xs font-semibold text-muted-foreground">{step + 1} of {STEPS.length}</p>
      <h2 className="mt-1 font-semibold">{current.title}</h2>
      <p className="mt-1 text-sm leading-relaxed">{current.body}</p>
      <div className="mt-4 flex items-center gap-2">
        {step > 0 && (
          <button onClick={() => setStep(step - 1)} className="h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground hover:bg-card">Back</button>
        )}
        <button onClick={() => (last ? close() : setStep(step + 1))} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">
          {last ? "Got it" : "Next"}
        </button>
        {!last && (
          <button onClick={close} className="ml-auto h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground hover:bg-card">Skip</button>
        )}
      </div>
    </section>
  );
}
