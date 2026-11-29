import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Monitor, Moon, Sun } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { api } from "@/lib/api";
import { setPreferences, usePreferences, type Theme } from "@/lib/preferences";
import { meQuery, type Me } from "@/lib/see";
import { browserNotificationsSupported } from "@/lib/use-notifications";
import { cn } from "@/lib/utils";
import { LIMITS, type NotificationSettings } from "../../../shared/validation";
import { useT } from "@/i18n";
import { LANG_NAMES, LANGS } from "@/i18n";

export const Route = createFileRoute("/_authenticated/app/settings")({
  head: () => ({ meta: [{ title: "Settings | SEE" }, { name: "robots", content: "noindex" }] }),
  component: SettingsPage,
});

const THEMES: { value: Theme; label: "settings.system" | "settings.light" | "settings.dark"; icon: typeof Sun }[] = [
  { value: "system", label: "settings.system", icon: Monitor },
  { value: "light", label: "settings.light", icon: Sun },
  { value: "dark", label: "settings.dark", icon: Moon },
];

function SettingsPage() {
  const { t, lang } = useT();
  const { me: signedIn } = Route.useRouteContext();
  const { data: me = signedIn } = useQuery(meQuery());
  const prefs = usePreferences();

  return (
    <div className="max-w-xl">
      <h1 className="text-3xl font-semibold">{t("settings.title")}</h1>

      <Section title={t("settings.languageSection")} note={t("settings.thisDevice")}>
        <label className="block text-sm font-medium">
          {t("settings.appLanguage")}
          <select value={prefs.language} onChange={(e) => setPreferences({ language: e.target.value as typeof prefs.language, translateLang: "auto" })}
            className="mt-2 h-12 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent">
            <option value="auto">{t("settings.languageAuto")}</option>
            {LANGS.map((l) => <option key={l} value={l}>{LANG_NAMES[l]}</option>)}
          </select>
        </label>
        <Toggle id="auto-translate-chat" label={t("settings.autoChat")}
          checked={prefs.autoTranslateChat} onChange={(v) => setPreferences({ autoTranslateChat: v })} />
        <Toggle id="auto-translate-feed" label={t("settings.autoFeed")}
          checked={prefs.autoTranslateFeed} onChange={(v) => setPreferences({ autoTranslateFeed: v })} />
        <p className="text-sm text-muted-foreground">{t("settings.translateHint", { lang: LANG_NAMES[lang] })}</p>
      </Section>

      <Section title={t("settings.appearance")} note={t("settings.thisDevice")}>
        <div role="radiogroup" aria-label={t("settings.theme")} className="grid grid-cols-3 gap-2">
          {THEMES.map((theme) => (
            <button key={theme.value} role="radio" aria-checked={prefs.theme === theme.value} onClick={() => setPreferences({ theme: theme.value })}
              className={cn("flex h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border text-sm font-semibold transition-colors",
                prefs.theme === theme.value ? "border-primary bg-tint text-primary" : "border-border bg-card text-muted-foreground hover:text-foreground")}>
              <theme.icon className="h-5 w-5" strokeWidth={1.5} />
              {t(theme.label)}
            </button>
          ))}
        </div>
        <Toggle id="large-text" label={t("settings.largeText")} checked={prefs.largeText} onChange={(v) => setPreferences({ largeText: v })} />
        <Toggle id="reduce-motion" label={t("settings.reduceMotion")} hint={t("settings.reduceMotionHint")}
          checked={prefs.reduceMotion} onChange={(v) => setPreferences({ reduceMotion: v })} />
      </Section>

      <Section title={t("settings.chat")} note={t("settings.thisDevice")}>
        <Toggle id="enter-to-send" label={t("settings.enterToSend")}
          hint={prefs.enterToSend ? t("settings.enterHintOn") : t("settings.enterHintOff")}
          checked={prefs.enterToSend} onChange={(v) => setPreferences({ enterToSend: v })} />
      </Section>

      <NotificationsSection me={me} />
      <AccountSection me={me} />
    </div>
  );
}

function NotificationsSection({ me }: { me: Me }) {
  const { t } = useT();
  const qc = useQueryClient();
  const prefs = usePreferences();
  const supported = browserNotificationsSupported();
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : "denied"));

  const save = useMutation({
    mutationFn: (patch: Partial<NotificationSettings>) => api("/me/notifications", { method: "PATCH", body: patch }),
    // Show the change straight away; put it back if saving fails.
    onMutate: (patch) => {
      const before = qc.getQueryData<Me>(["me"]);
      qc.setQueryData<Me>(["me"], (m) => (m ? { ...m, ...patch } : m));
      return { before };
    },
    onError: (e, _patch, ctx) => {
      if (ctx?.before) qc.setQueryData(["me"], ctx.before);
      toast.error(e instanceof Error ? e.message : t("common.couldntSave"));
    },
  });
  const set = (key: keyof NotificationSettings) => (value: boolean) => save.mutate({ [key]: value });

  async function toggleBrowser(on: boolean) {
    if (!on) return setPreferences({ browserNotifications: false });
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") {
      setPreferences({ browserNotifications: true });
      new Notification(t("settings.notifyOnTitle"), { body: t("settings.notifyOnBody"), icon: "/apple-touch-icon.png" });
    } else {
      toast.error(t("settings.notifyBlocked"));
    }
  }

  return (
    <Section title={t("settings.notifications")}>
      <Toggle id="browser-notifications" label={t("settings.deviceNotifications")}
        hint={!supported
          ? t("settings.notSupported")
          : permission === "denied"
            ? t("settings.blocked")
            : t("settings.popupsHint")}
        disabled={!supported}
        checked={supported && prefs.browserNotifications && permission === "granted"}
        onChange={(v) => void toggleBrowser(v)} />

      <p className="pt-2 text-sm font-semibold">{t("settings.notifyAbout")}</p>
      <Toggle id="notify-messages" label={t("settings.notifyMessages")} checked={me.notify_messages} onChange={set("notify_messages")} />
      <Toggle id="notify-meetups" label={t("settings.notifyMeetups")} checked={me.notify_meetups} onChange={set("notify_meetups")} />
      <Toggle id="notify-spaces" label={t("settings.notifySpaces")} checked={me.notify_spaces} onChange={set("notify_spaces")} />

      <p className="pt-2 text-sm font-semibold">{t("settings.email")}</p>
      {!me.email_verified && <p className="text-sm text-muted-foreground">{t("settings.confirmFirst")}</p>}
      <Toggle id="email-new-space" label={t("settings.emailNewSpace")} checked={me.email_new_space} onChange={set("email_new_space")} disabled={!me.email_verified} />
      <Toggle id="email-digest" label={t("settings.emailDigest")} hint={t("settings.emailDigestHint")}
        checked={me.email_digest} onChange={set("email_digest")} disabled={!me.email_verified} />
    </Section>
  );
}

function AccountSection({ me }: { me: Me }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({
    mutationFn: () => api("/me/password", { method: "POST", body: { current_password: current, password: next } }),
    onSuccess: async () => {
      setCurrent("");
      setNext("");
      await qc.invalidateQueries({ queryKey: ["me"] });
      toast.success(me.has_password ? t("settings.passwordChanged") : t("settings.passwordSet"));
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("settings.passwordFailed")),
  });
  const others = useMutation({
    mutationFn: () => api<{ ended: number }>("/me/sessions/revoke-others", { method: "POST" }),
    onSuccess: (r) => toast.success(r.ended ? t("settings.signedOutOthers", { count: r.ended }) : t("settings.noOtherDevices")),
    onError: (e) => toast.error(e instanceof Error ? e.message : t("settings.signOutFailed")),
  });
  const input = "mt-2 h-12 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent";

  return (
    <Section title={t("settings.account")}>
      <p className="text-sm text-muted-foreground">
        {t("settings.signedInAs")} <span className="font-semibold text-foreground">{me.email}</span>
        {me.has_google && ` · ${t("settings.googleConnected")}`}
      </p>
      <form onSubmit={(e) => { e.preventDefault(); change.mutate(); }} className="space-y-3">
        <p className="text-sm font-semibold">{me.has_password ? t("settings.changePassword") : t("settings.addPasswordTitle")}</p>
        {me.has_password && (
          <label className="block text-sm">{t("settings.currentPassword")}
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
          </label>
        )}
        <label className="block text-sm">{t("resetPage.newPassword")}
          <input type="password" autoComplete="new-password" minLength={LIMITS.passwordMin} maxLength={LIMITS.passwordMax}
            value={next} onChange={(e) => setNext(e.target.value)} className={input} />
        </label>
        <p className="text-xs text-muted-foreground">{t("common.passwordHint", { n: LIMITS.passwordMin })}</p>
        <button disabled={change.isPending || next.length < LIMITS.passwordMin || (me.has_password && !current)}
          className="h-11 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-40">
          {change.isPending ? t("common.saving") : me.has_password ? t("settings.changePassword") : t("settings.addPassword")}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div>
          <p className="text-sm font-semibold">{t("settings.signOutOthersTitle")}</p>
          <p className="text-sm text-muted-foreground">{t("settings.signOutOthersText")}</p>
        </div>
        <button onClick={() => others.mutate()} disabled={others.isPending}
          className="h-11 rounded-full border border-border px-5 text-sm font-semibold hover:bg-muted disabled:opacity-50">
          {others.isPending ? t("settings.signingOut") : t("settings.signOutOthers")}
        </button>
      </div>
    </Section>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-8 border-t border-border pt-6 first-of-type:border-t-0 first-of-type:pt-0">
      <h2 className="text-lg font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Toggle({ id, label, hint, checked, onChange, disabled }: {
  id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-4", disabled && "opacity-60")}>
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="mt-0.5 block text-sm text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}
