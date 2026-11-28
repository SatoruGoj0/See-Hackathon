import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/see/Wordmark";
import { api } from "@/lib/api";
import { endDemo } from "@/lib/demo";

export const Route = createFileRoute("/verify-email")({
  validateSearch: (s: Record<string, unknown>): { token?: string } => (typeof s["token"] === "string" ? { token: s["token"] } : {}),
  head: () => ({ meta: [{ title: "Confirm your email | SEE" }, { name: "robots", content: "noindex" }] }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const { token } = Route.useSearch();
  const [state, setState] = useState<"working" | "done" | "failed">("working");
  const [error, setError] = useState("");
  const sent = useRef(false);
  const qc = useQueryClient();

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    // Take the token out of the address bar, so it doesn't stay in history.
    window.history.replaceState(null, "", "/verify-email");
    // The link is for a real account: if this browser was in the test account, leave it,
    // otherwise the request would go to the test account and fail.
    endDemo();
    api("/auth/verify-email", { method: "POST", body: { token } })
      .then(() => { qc.removeQueries({ queryKey: ["me"] }); setState("done"); })
      .catch((e: unknown) => { setError(e instanceof Error ? e.message : ""); setState("failed"); });
  }, [token, qc]);

  return (
    <div className="flex min-h-screen flex-col bg-background px-6 py-6">
      <Wordmark />
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
        {state === "working" && <p className="text-muted-foreground">Confirming your email…</p>}
        {state === "done" && (
          <>
            <h1 className="text-3xl font-semibold">Email confirmed</h1>
            <Link to="/app" className="mt-8 inline-flex h-12 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground">Open SEE</Link>
          </>
        )}
        {state === "failed" && (
          <>
            <h1 className="text-3xl font-semibold">This link didn't work</h1>
            <p role="alert" className="mt-3 text-muted-foreground">{error || "It may have expired. Sign in and send a new one."}</p>
            <Link to="/auth" className="mt-8 inline-flex h-12 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground">Sign in</Link>
          </>
        )}
      </div>
    </div>
  );
}
