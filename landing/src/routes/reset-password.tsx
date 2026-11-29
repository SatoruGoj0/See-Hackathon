import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Wordmark } from "@/components/see/Wordmark";
import { api } from "@/lib/api";
import { endDemo } from "@/lib/demo";
import { LIMITS } from "../../shared/validation";
import { useT } from "@/i18n";

export const Route = createFileRoute("/reset-password")({
  validateSearch: (s: Record<string, unknown>): { token?: string } => (typeof s["token"] === "string" ? { token: s["token"] } : {}),
  head: () => ({ meta: [{ title: "Set a new password | SEE" }, { name: "robots", content: "noindex" }] }),
  component: ResetPassword,
});

function ResetPassword() {
  const { t } = useT();
  const { token: fromUrl } = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [token] = useState(fromUrl);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  // Take the token out of the address bar, so it doesn't stay in history.
  useEffect(() => { window.history.replaceState(null, "", "/reset-password"); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setPending(true);
    endDemo();
    try {
      const res = await api<{ onboarded: boolean }>("/auth/reset-password", { method: "POST", body: { token, password } });
      qc.clear();
      await navigate({ to: res.onboarded ? "/app" : "/onboarding" });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.error"));
      setPending(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-background px-6 py-6">
      <Wordmark />
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        <h1 className="text-3xl font-semibold">{t("resetPage.title")}</h1>
        {!token ? (
          <p className="mt-3 text-muted-foreground">{t("resetPage.needsLink")} <Link to="/auth" className="underline">{t("auth.backToSignIn")}</Link></p>
        ) : (
          <form onSubmit={(e) => void submit(e)} className="mt-8 space-y-3">
            <label htmlFor="new-password" className="text-sm font-semibold">{t("resetPage.newPassword")}</label>
            <input id="new-password" type="password" autoComplete="new-password" required minLength={LIMITS.passwordMin} maxLength={LIMITS.passwordMax}
              aria-describedby="new-password-hint" value={password} onChange={(e) => setPassword(e.target.value)}
              className="h-12 w-full rounded-2xl border border-input bg-card px-4 text-base outline-hidden focus:border-accent" />
            <p id="new-password-hint" className="text-xs text-muted-foreground">{t("resetPage.hint", { n: LIMITS.passwordMin })}</p>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <button type="submit" disabled={pending} className="h-12 w-full rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-60">
              {pending ? t("common.saving") : t("resetPage.save")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
