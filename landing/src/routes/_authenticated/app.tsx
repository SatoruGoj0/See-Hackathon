import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { Logo } from "@/components/see/Logo";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { HeartHandshake, Lightbulb, LogOut, MessagesSquare, Newspaper, Settings, UserRound } from "lucide-react";
import { useNotifications } from "@/lib/use-notifications";
import { ModeProvider, useMode } from "@/components/see/mode";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { ProfileViewerProvider } from "@/components/see/ProfileViewer";
import { VerifyEmailBanner } from "@/components/see/VerifyEmailBanner";
import { api } from "@/lib/api";
import { initialsOf, type Mode } from "@/lib/see";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export const Route = createFileRoute("/_authenticated/app")({
  beforeLoad: ({ context }) => {
    if (!context.me.onboarded) throw redirect({ to: "/onboarding" });
  },
  head: () => ({ meta: [{ title: "SEE" }, { name: "robots", content: "noindex" }] }),
  component: AppLayout,
});

function AppLayout() {
  const { me } = Route.useRouteContext();
  // Keep the same array between renders, so ModeProvider doesn't reset the chosen mode.
  const key = me.intentions.join(",");
  const available = useMemo<Mode[]>(() => (key ? (key.split(",") as Mode[]) : ["friendship"]), [key]);
  return (
    <ModeProvider available={available}>
      <Shell />
    </ModeProvider>
  );
}

function Shell() {
  const { me } = Route.useRouteContext();
  const { mode, setMode, available } = useMode();
  // The Friendship / Collaboration switch only changes the feed. Spaces use their own mode's colours,
  // and other pages keep the standard SEE colours.
  const path = useRouterState({ select: (s) => s.location.pathname.replace(/\/+$/, "") });
  const onFeed = path === "/app";
  // Inside a Space the chat takes the whole screen: no bottom bar on phones, less padding.
  const inSpace = /^\/app\/spaces\/[^/]+$/.test(path);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { total: unreadTotal } = useNotifications(me);
  const { t } = useT();

  async function signOut() {
    await qc.cancelQueries();
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    qc.clear();
    navigate({ to: "/auth", replace: true });
  }

  const nav = [
    { to: "/app", label: t("nav.feed"), icon: Newspaper, exact: true },
    { to: "/app/spaces", label: t("nav.spaces"), icon: MessagesSquare, exact: false },
    { to: "/app/profile", label: t("nav.profile"), icon: UserRound, exact: false },
    { to: "/app/settings", label: t("nav.settings"), icon: Settings, exact: false },
  ] as const;

  return (
    <ProfileViewerProvider meId={me.id}>
    <div className={cn("min-h-screen bg-background transition-colors duration-200", onFeed && (mode === "friendship" ? "theme-friendship" : "theme-collaboration"))}>
      <header className="sticky top-0 z-40 h-[var(--app-header-height)] border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto grid h-full max-w-6xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 px-4 py-3">
          <Link to="/app" aria-label={t("nav.seeFeed")} className="inline-flex text-brand"><Logo className="h-8" title="SEE" /></Link>
          <div className="flex justify-center">
            {onFeed && available.length > 1 && (
              <div role="radiogroup" aria-label={t("nav.mode")} className="inline-flex rounded-full bg-muted p-1">
                {available.map((m) => (
                  <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                    className={cn("inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors sm:px-4",
                      mode === m ? (m === "friendship" ? "bg-friend text-primary-foreground" : "bg-collab text-primary-foreground") : "text-muted-foreground")}>
                    {m === "friendship" ? <HeartHandshake className="h-4 w-4" strokeWidth={1.5} /> : <Lightbulb className="h-4 w-4" strokeWidth={1.5} />}
                    <span className="hidden sm:inline">{t(`mode.${m}`)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            <PersonAvatar size={32} author={{ id: me.id, name: me.display_name, initials: initialsOf(me.display_name), avatarUrl: me.avatar_url, hue: 30, isDemo: false }} />
            <button onClick={signOut} aria-label={t("nav.signOut")} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted">
              <LogOut className="h-5 w-5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </header>
      <VerifyEmailBanner me={me} />

      <div className={cn("mx-auto grid max-w-6xl gap-6 px-4 md:grid-cols-[200px_minmax(0,1fr)]", inSpace ? "pb-3 pt-3 md:pb-6 md:pt-6" : "pb-24 pt-6")}>
        <nav className="hidden md:block">
          <ul className="sticky top-24 space-y-1">
            {nav.map((n) => (
              <li key={n.to}>
                <Link to={n.to} activeOptions={{ exact: n.exact }}
                  className="flex h-11 items-center gap-3 rounded-2xl px-4 text-sm font-semibold text-muted-foreground hover:bg-muted data-[status=active]:bg-tint data-[status=active]:text-primary">
                  <n.icon className="h-5 w-5" strokeWidth={1.5} /> {n.label}
                  {n.to === "/app/spaces" && <UnreadBadge count={unreadTotal} className="ml-auto" />}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <main className="min-w-0">
          {/* Each page fades in; keyed by path so it runs on every navigation. */}
          <div key={path} className="animate-enter"><Outlet /></div>
        </main>
      </div>

      <nav className={cn("fixed inset-x-0 bottom-0 z-20 border-t border-border bg-background md:hidden", inSpace && "hidden")}>
        <ul className="grid grid-cols-4">
          {nav.map((n) => (
            <li key={n.to}>
              <Link to={n.to} activeOptions={{ exact: n.exact }} className="relative flex h-16 flex-col items-center justify-center gap-1 px-1 text-xs font-semibold text-muted-foreground data-[status=active]:text-primary">
                <n.icon className="h-5 w-5" strokeWidth={1.5} /> <span className="max-w-full truncate">{n.label}</span>
                {n.to === "/app/spaces" && <UnreadBadge count={unreadTotal} className="absolute left-1/2 top-2 ml-2" />}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
    </ProfileViewerProvider>
  );
}

function UnreadBadge({ count, className }: { count: number; className?: string }) {
  const { t } = useT();
  if (count <= 0) return null;
  return (
    <span key={count} className={cn("animate-pop inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold leading-none text-primary-foreground", className)}>
      <span className="sr-only">{t("nav.unread")} </span>{count > 99 ? "99+" : count}
    </span>
  );
}
