import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { Logo } from "@/components/see/Logo";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Check, ChevronLeft, GraduationCap, HeartHandshake, Lightbulb } from "lucide-react";
import { InterestInput } from "@/components/see/InterestInput";
import { api } from "@/lib/api";
import { type Mode } from "@/lib/see";
import { OTHER_UNIVERSITY, UNIVERSITIES } from "@/lib/universities";
import { cn } from "@/lib/utils";
import { LIMITS, parseBirthDate } from "../../../shared/validation";
import { useT } from "@/i18n";

export const Route = createFileRoute("/_authenticated/onboarding")({
  beforeLoad: ({ context }) => {
    if (context.me.onboarded) throw redirect({ to: "/app" });
  },
  head: () => ({ meta: [
    { title: "Set up your SEE profile" }, { name: "robots", content: "noindex" },
    { name: "description", content: "Choose your interests and intentions to join your first SEE Spaces." },
    { property: "og:title", content: "Set up your SEE profile" },
    { property: "og:description", content: "Choose your interests and intentions to join your first SEE Spaces." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: Onboarding,
});

type Step = "check" | "intention" | "about";

function Onboarding() {
  const { t } = useT();
  const { me } = Route.useRouteContext();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>("check");
  const [birthDate, setBirthDate] = useState(me.birth_date ?? "");
  const [student, setStudent] = useState<boolean | null>(me.is_student);
  const [uni, setUni] = useState(me.university ?? UNIVERSITIES[0]!);
  const [uniSearch, setUniSearch] = useState("");
  const [intentions, setIntentions] = useState<Mode[]>(me.intentions ?? []);
  const [interests, setInterests] = useState<string[]>(me.interests ?? []);
  const [city, setCity] = useState(me.city ?? "");
  const [intro, setIntro] = useState(me.bio ?? "");

  const birth = parseBirthDate(birthDate);
  const checkValid = birth.ok && student !== null && (!student || !!uni);
  // The date picker can't go past the day someone turns 16.
  const latestBirthDate = (() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() - LIMITS.ageMin);
    return d.toISOString().slice(0, 10);
  })();

  const save = useMutation({
    // skip = true sends the required answers only and leaves the "about you" fields empty
    mutationFn: (skip: boolean) =>
      api("/me", {
        method: "PATCH",
        body: {
          birth_date: birthDate,
          is_student: student,
          university: student ? uni : null,
          intentions,
          interests: skip ? [] : interests,
          city: skip ? null : city,
          bio: skip ? null : intro,
          onboarded: true,
        },
      }),
    onSuccess: async () => {
      qc.removeQueries({ queryKey: ["me"] });
      await qc.invalidateQueries();
      navigate({ to: "/app" });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("common.couldntSave")),
  });

  const stepNumber: Record<Step, number> = { check: 1, intention: 2, about: 3 };
  const progress = Math.round((stepNumber[step] / 3) * 100);
  const back = () => setStep(step === "about" ? "intention" : "check");

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto flex min-h-screen max-w-lg flex-col px-6 py-6">
        <div className="grid grid-cols-[44px_1fr_44px] items-center">
          {step !== "check" ? (
            <button onClick={back} aria-label={t("common.back")} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted">
              <ChevronLeft strokeWidth={1.5} />
            </button>
          ) : <span />}
          <Logo className="mx-auto h-8 text-brand" />
        </div>
        <div className="mt-6 flex justify-between text-xs font-medium text-muted-foreground">
          <span>{t("onboarding.step", { n: stepNumber[step] })}</span>
          <span>{t("onboarding.aboutMinute")}</span>
        </div>
        <div className="mt-2 h-1.5 rounded-full bg-muted">
          <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${progress}%` }} />
        </div>

        {step === "check" && (
          <section className="animate-enter mt-10 flex flex-1 flex-col">
            <h1 className="text-3xl font-semibold">{t("onboarding.checkTitle")}</h1>
            <p className="mt-2 text-muted-foreground">{t("onboarding.checkText", { name: me.display_name.split(" ")[0] ?? "" })}</p>
            <label htmlFor="birth-date" className="mt-8 text-sm font-semibold">{t("onboarding.birthDate")}</label>
            <input id="birth-date" type="date" value={birthDate} max={latestBirthDate} onChange={(e) => setBirthDate(e.target.value)}
              className="mt-2 h-14 rounded-2xl border border-input bg-card px-4 text-base outline-hidden focus:border-accent" />
            {birthDate && !birth.ok && (
              <p className="mt-2 text-sm text-destructive">
                {birth.error.includes(String(LIMITS.ageMin)) ? t("onboarding.tooYoung", { n: LIMITS.ageMin }) : t("onboarding.badDate")}
              </p>
            )}

            <p className="mt-8 text-sm font-semibold">{t("onboarding.student")}</p>
            <div role="radiogroup" className="mt-3 grid grid-cols-2 gap-3">
              {[{ v: true, l: t("common.yes") }, { v: false, l: t("common.no") }].map((o) => (
                <button key={o.l} role="radio" aria-checked={student === o.v} onClick={() => setStudent(o.v)}
                  className={cn("h-14 rounded-2xl border text-base font-semibold transition-colors", student === o.v ? "border-accent bg-tint text-foreground" : "border-input bg-card")}>
                  {o.l}
                </button>
              ))}
            </div>
            {student && (
              <div className="mt-6">
                <label htmlFor="uni-search" className="flex items-center gap-2 text-sm font-semibold"><GraduationCap className="h-4 w-4" strokeWidth={1.5} /> {t("onboarding.selectUni")}</label>
                <input id="uni-search" value={uniSearch} onChange={(e) => setUniSearch(e.target.value)} placeholder={t("onboarding.searchUni")}
                  className="mt-2 h-12 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent" />
                <div className="mt-2 max-h-56 overflow-auto rounded-2xl border border-input bg-card">
                  {UNIVERSITIES.filter((u) => u.toLowerCase().includes(uniSearch.toLowerCase())).map((u) => (
                    <button key={u} onClick={() => setUni(u)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm hover:bg-muted">
                      <span>{u === OTHER_UNIVERSITY ? t("onboarding.otherUni") : u}</span>{uni === u && <Check className="h-4 w-4 text-accent" strokeWidth={2} />}
                    </button>
                  ))}
                  {UNIVERSITIES.every((u) => !u.toLowerCase().includes(uniSearch.toLowerCase())) && <p className="px-4 py-3 text-sm text-muted-foreground">{t("onboarding.noUni")}</p>}
                </div>
                {uni !== OTHER_UNIVERSITY && (
                  <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-tint px-3 py-1.5 text-sm font-semibold text-accent">
                    {t("onboarding.studentBadge")}
                  </span>
                )}
              </div>
            )}
            <div className="flex-1" />
            <button disabled={!checkValid} onClick={() => setStep("intention")} className="mt-10 h-14 rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-40">{t("common.continue")}</button>
          </section>
        )}

        {step === "intention" && (
          <section className="animate-enter mt-10 flex flex-1 flex-col">
            <h1 className="text-3xl font-semibold">{t("onboarding.intentTitle")}</h1>
            <p className="mt-2 text-muted-foreground">{t("onboarding.intentText")}</p>
            <div className="mt-8 space-y-4">
              {([
                { m: "friendship", icon: HeartHandshake, title: t("mode.friendship"), desc: t("onboarding.friendDesc"), pills: t("onboarding.friendPills").split("|"), cls: "border-friend bg-friend-tint", txt: "text-friend" },
                { m: "collaboration", icon: Lightbulb, title: t("mode.collaboration"), desc: t("onboarding.collabDesc"), pills: t("onboarding.collabPills").split("|"), cls: "border-collab bg-collab-tint", txt: "text-collab" },
              ] as const).map((o) => {
                const on = intentions.includes(o.m);
                return (
                  <button key={o.m} role="checkbox" aria-checked={on}
                    onClick={() => setIntentions(on ? intentions.filter((x) => x !== o.m) : [...intentions, o.m])}
                    className={cn("w-full rounded-3xl border-2 p-5 text-left transition-colors", on ? o.cls : "border-border bg-card")}>
                    <div className="flex items-start justify-between">
                      <o.icon className={cn("h-7 w-7", o.txt)} strokeWidth={1.5} />
                      <span className={cn("inline-flex h-6 w-6 items-center justify-center rounded-full border", on ? "border-transparent bg-foreground text-background" : "border-input")}>
                        {on && <Check className="h-4 w-4" />}
                      </span>
                    </div>
                    <p className={cn("mt-4 text-xl font-semibold", o.txt)}>{o.title}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{o.desc}</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {o.pills.map((p) => <span key={p} className="rounded-full bg-card px-3 py-1 text-xs font-medium">{p}</span>)}
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="flex-1" />
            <button disabled={intentions.length === 0} onClick={() => setStep("about")} className="mt-10 h-14 rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-40">{t("common.continue")}</button>
          </section>
        )}

        {step === "about" && (
          <section className="animate-enter mt-10 flex flex-1 flex-col">
            <h1 className="text-3xl font-semibold">{t("onboarding.aboutTitle")}</h1>
            <p className="mt-2 text-muted-foreground">{t("onboarding.aboutText")}</p>

            <InterestInput value={interests} onChange={setInterests} className="mt-8" />

            <label htmlFor="city" className="mt-8 text-sm font-semibold">{t("common.city")}</label>
            <input id="city" autoComplete="address-level2" maxLength={LIMITS.city} value={city} onChange={(e) => setCity(e.target.value)}
              className="mt-2 h-14 rounded-2xl border border-input bg-card px-4 text-base outline-hidden focus:border-accent" />

            <label htmlFor="intro" className="mt-8 text-sm font-semibold">{t("onboarding.intro")}</label>
            <p id="intro-hint" className="mt-1 text-sm text-muted-foreground">{t("onboarding.introHint")}</p>
            <textarea id="intro" aria-describedby="intro-hint" value={intro} onChange={(e) => setIntro(e.target.value.slice(0, LIMITS.bio))} rows={4}
              placeholder={t("onboarding.introPlaceholder")}
              className="mt-2 rounded-2xl border border-input bg-card p-4 text-base outline-hidden focus:border-accent" />
            <p className="mt-1 text-right text-xs text-muted-foreground">{intro.length}/{LIMITS.bio}</p>

            <div className="flex-1" />
            <button disabled={save.isPending} onClick={() => save.mutate(false)} className="mt-10 h-14 rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-40">
              {save.isPending ? t("onboarding.finding") : t("onboarding.find")}
            </button>
            <button disabled={save.isPending} onClick={() => save.mutate(true)} className="mt-3 h-12 rounded-full font-semibold text-muted-foreground hover:text-foreground">{t("onboarding.skip")}</button>
          </section>
        )}
      </div>
    </div>
  );
}
