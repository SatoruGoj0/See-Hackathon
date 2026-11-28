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

export const Route = createFileRoute("/_authenticated/app/settings")({
  head: () => ({ meta: [{ title: "Settings | SEE" }, { name: "robots", content: "noindex" }] }),
  component: SettingsPage,
});

const THEMES: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "System", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];

function SettingsPage() {
  const { me: signedIn } = Route.useRouteContext();
  const { data: me = signedIn } = useQuery(meQuery());
  const prefs = usePreferences();

  return (
    <div className="max-w-xl">
      <h1 className="text-3xl font-semibold">Settings</h1>

      <Section title="Appearance" note="Saved on this device.">
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
          {THEMES.map((t) => (
            <button key={t.value} role="radio" aria-checked={prefs.theme === t.value} onClick={() => setPreferences({ theme: t.value })}
              className={cn("flex h-20 flex-col items-center justify-center gap-1.5 rounded-2xl border text-sm font-semibold transition-colors",
                prefs.theme === t.value ? "border-primary bg-tint text-primary" : "border-border bg-card text-muted-foreground hover:text-foreground")}>
              <t.icon className="h-5 w-5" strokeWidth={1.5} />
              {t.label}
            </button>
          ))}
        </div>
        <Toggle id="large-text" label="Larger text" checked={prefs.largeText} onChange={(v) => setPreferences({ largeText: v })} />
        <Toggle id="reduce-motion" label="Reduce motion" hint="Turns off animations and transitions."
          checked={prefs.reduceMotion} onChange={(v) => setPreferences({ reduceMotion: v })} />
      </Section>

      <Section title="Chat" note="Saved on this device.">
        <Toggle id="enter-to-send" label="Enter sends the message"
          hint={prefs.enterToSend ? "Shift+Enter adds a new line." : "Enter adds a new line, Ctrl+Enter (⌘+Enter on Mac) sends."}
          checked={prefs.enterToSend} onChange={(v) => setPreferences({ enterToSend: v })} />
      </Section>

      <NotificationsSection me={me} />
      <AccountSection me={me} />
    </div>
  );
}

function NotificationsSection({ me }: { me: Me }) {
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
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    },
  });
  const set = (key: keyof NotificationSettings) => (value: boolean) => save.mutate({ [key]: value });

  async function toggleBrowser(on: boolean) {
    if (!on) return setPreferences({ browserNotifications: false });
    const result = permission === "granted" ? "granted" : await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") {
      setPreferences({ browserNotifications: true });
      new Notification("Notifications are on", { body: "You'll hear about new messages while SEE is open.", icon: "/apple-touch-icon.png" });
    } else {
      toast.error("Your browser blocked notifications for SEE. Allow them in the browser's site settings.");
    }
  }

  return (
    <Section title="Notifications">
      <Toggle id="browser-notifications" label="Notifications on this device"
        hint={!supported
          ? "This browser doesn't support notifications."
          : permission === "denied"
            ? "Blocked by the browser. Allow notifications for this site in its settings, then turn this on."
            : "Pop-ups while SEE is open in a tab, even in the background."}
        disabled={!supported}
        checked={supported && prefs.browserNotifications && permission === "granted"}
        onChange={(v) => void toggleBrowser(v)} />

      <p className="pt-2 text-sm font-semibold">Notify me about</p>
      <Toggle id="notify-messages" label="New messages in my Spaces" checked={me.notify_messages} onChange={set("notify_messages")} />
      <Toggle id="notify-meetups" label="Meetups planned in my Spaces" checked={me.notify_meetups} onChange={set("notify_meetups")} />
      <Toggle id="notify-spaces" label="Being matched into a new Space" checked={me.notify_spaces} onChange={set("notify_spaces")} />

      <p className="pt-2 text-sm font-semibold">Email</p>
      {!me.email_verified && <p className="text-sm text-muted-foreground">Confirm your email to get these.</p>}
      <Toggle id="email-new-space" label="When I'm matched into a new Space" checked={me.email_new_space} onChange={set("email_new_space")} disabled={!me.email_verified} />
      <Toggle id="email-digest" label="Daily summary of unread messages" hint="Only on days with messages you haven't read for 2 hours."
        checked={me.email_digest} onChange={set("email_digest")} disabled={!me.email_verified} />
    </Section>
  );
}

function AccountSection({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({
    mutationFn: () => api("/me/password", { method: "POST", body: { current_password: current, password: next } }),
    onSuccess: async () => {
      setCurrent("");
      setNext("");
      await qc.invalidateQueries({ queryKey: ["me"] });
      toast.success(me.has_password ? "Password changed. Other devices were signed out." : "Password set. You can now sign in with your email too.");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't change the password"),
  });
  const others = useMutation({
    mutationFn: () => api<{ ended: number }>("/me/sessions/revoke-others", { method: "POST" }),
    onSuccess: (r) => toast.success(r.ended ? `Signed out on ${r.ended} other ${r.ended === 1 ? "device" : "devices"}` : "No other devices were signed in"),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't sign out other devices"),
  });
  const input = "mt-2 h-12 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent";

  return (
    <Section title="Account">
      <p className="text-sm text-muted-foreground">
        Signed in as <span className="font-semibold text-foreground">{me.email}</span>
        {me.has_google && " · Google connected"}
      </p>
      <form onSubmit={(e) => { e.preventDefault(); change.mutate(); }} className="space-y-3">
        <p className="text-sm font-semibold">{me.has_password ? "Change password" : "Add a password"}</p>
        {me.has_password && (
          <label className="block text-sm">Current password
            <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={input} />
          </label>
        )}
        <label className="block text-sm">New password
          <input type="password" autoComplete="new-password" minLength={LIMITS.passwordMin} maxLength={LIMITS.passwordMax}
            value={next} onChange={(e) => setNext(e.target.value)} className={input} />
        </label>
        <p className="text-xs text-muted-foreground">At least {LIMITS.passwordMin} characters.</p>
        <button disabled={change.isPending || next.length < LIMITS.passwordMin || (me.has_password && !current)}
          className="h-11 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-40">
          {change.isPending ? "Saving…" : me.has_password ? "Change password" : "Add password"}
        </button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div>
          <p className="text-sm font-semibold">Sign out on other devices</p>
          <p className="text-sm text-muted-foreground">Every other browser and phone. This one stays signed in.</p>
        </div>
        <button onClick={() => others.mutate()} disabled={others.isPending}
          className="h-11 rounded-full border border-border px-5 text-sm font-semibold hover:bg-muted disabled:opacity-50">
          {others.isPending ? "Signing out…" : "Sign out others"}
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
