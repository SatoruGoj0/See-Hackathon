import { Capacitor, registerPlugin } from "@capacitor/core";
import { useEffect, useState } from "react";
import { endDemo } from "@/lib/demo";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const ExternalBrowser = registerPlugin<{ open(options: { url: string }): Promise<void> }>("ExternalBrowser");

export function GoogleButton({ className, label }: { className?: string; label?: string }) {
  const { t } = useT();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending) return;
    const reset = () => {
      if (document.visibilityState === "visible") setPending(false);
    };
    window.addEventListener("focus", reset);
    document.addEventListener("visibilitychange", reset);
    return () => {
      window.removeEventListener("focus", reset);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [pending]);

  function signIn() {
    setPending(true);
    endDemo();
    if (Capacitor.isNativePlatform()) {
      void ExternalBrowser.open({ url: `${window.location.origin}/api/auth/google?native=1` }).catch(() => {
        setPending(false);
      });
      return;
    }
    // Full-page redirect: the server runs the Google OAuth flow and sets an httpOnly session cookie.
    window.location.assign("/api/auth/google");
  }

  return (
    <div>
      <button
        type="button"
        onClick={signIn}
        disabled={pending}
        className={cn(
          "inline-flex h-14 w-full items-center justify-center gap-[10px] rounded-full border border-[#747775] bg-[#FFFFFF] px-3 text-[14px] font-medium leading-5 text-[#1F1F1F] transition-opacity duration-200 hover:opacity-90 disabled:opacity-60",
          className,
        )}
      >
        <svg aria-hidden="true" width="18" height="18" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>
        {pending ? t("auth.googleConnecting") : (label ?? t("auth.google"))}
      </button>
    </div>
  );
}
