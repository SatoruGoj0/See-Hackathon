import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { Me } from "@/lib/see";
import { useT } from "@/i18n";

/** Reminder until the email is confirmed, with a way to get a new link. */
export function VerifyEmailBanner({ me }: { me: Me }) {
  const { t } = useT();
  const resend = useMutation({ mutationFn: () => api("/me/verify-email/resend", { method: "POST" }) });
  if (me.email_verified) return null;
  return (
    <div role="status" className="border-b border-border bg-tint">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
        <span>{t("verify.banner", { email: me.email ?? "" })}</span>
        {resend.isSuccess ? (
          <span className="text-muted-foreground">{t("verify.newLinkSent")}</span>
        ) : (
          <button onClick={() => resend.mutate()} disabled={resend.isPending} className="font-semibold underline-offset-4 hover:underline disabled:opacity-60">
            {resend.isPending ? t("common.sending") : t("verify.sendAgain")}
          </button>
        )}
        {resend.isError && <span role="alert" className="text-destructive">{resend.error instanceof Error ? resend.error.message : t("verify.couldntSend")}</span>}
      </div>
    </div>
  );
}
