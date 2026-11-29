import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Wordmark } from "@/components/see/Wordmark";
import { GoogleButton } from "@/components/see/GoogleButton";
import { EmailAuth } from "@/components/see/EmailAuth";
import { startDemo } from "@/lib/demo";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { isDemo } from "@/lib/demo";
import { meQuery } from "@/lib/see";
import { useT } from "@/i18n";
import { LanguageSwitcher } from "@/components/see/LanguageSwitcher";

export const Route = createFileRoute("/auth")({
  validateSearch: (s: Record<string, unknown>): { error?: string } => (typeof s["error"] === "string" ? { error: s["error"] } : {}),
  head: () => ({
    meta: [
      { title: "Join SEE | Find your Space" },
      { name: "description", content: "Create your SEE account and get matched into a Space." },
      { property: "og:title", content: "Join SEE" },
      { property: "og:description", content: "Create your SEE account and get matched into a Space." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const { t } = useT();
  const { error } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    let active = true;
    if (!isDemo()) {
      // Already signed in on the server? Skip the sign-in screen.
      void qc.fetchQuery(meQuery()).then(
        () => { if (active && !isDemo()) void navigate({ to: "/app", replace: true }); },
        () => {},
      );
    }
    return () => { active = false; };
  }, [navigate, qc]);

  const tryTest = () => {
    startDemo();
    qc.clear();
    void navigate({ to: "/onboarding" });
  };
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-background px-6 py-6">
      <div aria-hidden="true" className="blob pointer-events-none absolute -bottom-28 -right-24 h-96 w-96 rotate-12 bg-brand/20" />
      <div aria-hidden="true" className="blob-alt pointer-events-none absolute -bottom-8 right-48 h-36 w-40 -rotate-6 bg-terracotta/25" />
      <div className="relative flex items-center justify-between">
        <Wordmark withTagline />
        <div className="flex items-center gap-1">
          <LanguageSwitcher />
          <Link to="/" className="inline-flex min-h-11 items-center px-2 text-sm font-semibold">{t("common.back")}</Link>
        </div>
      </div>
      <div className="animate-enter relative mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        <h1 className="text-5xl font-semibold leading-tight">{t("landing.heroTitle")}</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          {t("landing.heroText")}
        </p>
        {error && (
          <p role="alert" className="mt-6 rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {t("auth.googleFailed")}
          </p>
        )}
        <div className="mt-10 space-y-3">
          <GoogleButton />
          <div className="flex items-center gap-3 py-2 text-xs text-muted-foreground" aria-hidden="true">
            <span className="h-px flex-1 bg-border" />{t("auth.or")}<span className="h-px flex-1 bg-border" />
          </div>
          <EmailAuth />
        </div>
      </div>
      <button
        type="button"
        onClick={tryTest}
        className="fixed bottom-4 right-4 z-50 min-h-11 rounded-full border border-border bg-card px-4 text-sm font-semibold shadow-sm transition-colors hover:bg-muted"
      >
        {t("auth.testAccount")}
      </button>
    </div>
  );
}
