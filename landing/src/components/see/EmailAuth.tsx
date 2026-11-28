import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { endDemo } from "@/lib/demo";
import { cn } from "@/lib/utils";
import { LIMITS } from "../../../shared/validation";

type Mode = "signin" | "signup";

/** Sign in or create an account with email and password. */
export function EmailAuth() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [forgot, setForgot] = useState<"off" | "form" | "sent">("off");
  const signup = mode === "signup";

  async function sendReset(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setPending(true);
    try {
      await api("/auth/forgot-password", { method: "POST", body: { email } });
      setForgot("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
    setPending(false);
  }

  const input = "h-12 w-full rounded-2xl border border-input bg-card px-4 text-base outline-hidden focus:border-accent";

  if (forgot !== "off") {
    return (
      <div>
        <h2 className="font-semibold">Reset your password</h2>
        {forgot === "sent" ? (
          <p className="mt-2 text-sm text-muted-foreground">If there's an account for {email}, we've sent it a link to set a new password. The link works for 1 hour.</p>
        ) : (
          <form onSubmit={(e) => void sendReset(e)} className="mt-3 space-y-3">
            <div>
              <label htmlFor="reset-email" className="text-sm font-semibold">Email</label>
              <input id="reset-email" type="email" autoComplete="email" required maxLength={LIMITS.email} value={email} onChange={(e) => setEmail(e.target.value)} className={cn("mt-1", input)} />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <button type="submit" disabled={pending} className="h-12 w-full rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-60">
              {pending ? "Sending…" : "Send reset link"}
            </button>
          </form>
        )}
        <button type="button" onClick={() => { setForgot("off"); setError(""); }} className="mt-3 text-sm font-semibold text-muted-foreground hover:text-foreground">Back to sign in</button>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setPending(true);
    endDemo();
    try {
      const body = signup ? { email, password, display_name: name } : { email, password };
      const res = await api<{ onboarded: boolean }>(signup ? "/auth/register" : "/auth/login", { method: "POST", body });
      qc.clear();
      await navigate({ to: res.onboarded ? "/app" : "/onboarding" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
      setPending(false);
    }
  }

  return (
    <div>
      <div role="tablist" aria-label="Email sign-in" className="grid grid-cols-2 rounded-full bg-muted p-1">
        {(["signin", "signup"] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setError(""); }}
            className={cn("h-9 rounded-full text-sm font-semibold", mode === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}>
            {m === "signin" ? "Sign in" : "Create account"}
          </button>
        ))}
      </div>
      <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-3">
        {signup && (
          <div>
            <label htmlFor="auth-name" className="text-sm font-semibold">Name</label>
            <input id="auth-name" autoComplete="name" maxLength={LIMITS.displayName} value={name} onChange={(e) => setName(e.target.value)} className={cn("mt-1", input)} />
          </div>
        )}
        <div>
          <label htmlFor="auth-email" className="text-sm font-semibold">Email</label>
          <input id="auth-email" type="email" autoComplete="email" required maxLength={LIMITS.email} value={email} onChange={(e) => setEmail(e.target.value)} className={cn("mt-1", input)} />
        </div>
        <div>
          <label htmlFor="auth-password" className="text-sm font-semibold">Password</label>
          <input id="auth-password" type="password" required autoComplete={signup ? "new-password" : "current-password"}
            minLength={signup ? LIMITS.passwordMin : undefined} maxLength={LIMITS.passwordMax}
            aria-describedby={signup ? "auth-password-hint" : undefined}
            value={password} onChange={(e) => setPassword(e.target.value)} className={cn("mt-1", input)} />
          {signup && <p id="auth-password-hint" className="mt-1 text-xs text-muted-foreground">At least {LIMITS.passwordMin} characters.</p>}
          {!signup && (
            <button type="button" onClick={() => { setForgot("form"); setError(""); }} className="mt-1 text-xs font-semibold text-muted-foreground hover:text-foreground">
              Forgot password?
            </button>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <button type="submit" disabled={pending} className="h-12 w-full rounded-full bg-primary font-semibold text-primary-foreground disabled:opacity-60">
          {pending ? "One moment…" : signup ? "Create account" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
