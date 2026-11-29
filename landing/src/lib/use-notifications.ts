// Unread counts for badges, and browser notifications for new messages, meetups and Spaces.
// The app checks /notifications every 15 seconds while it's open (in any tab, even in the background).
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { usePreferences } from "./preferences";
import { resolveLang } from "../i18n";
import { pickNotifications, seenFrom, type Seen } from "./notifications";
import { meQuery, notificationsQuery, type Me } from "./see";

export const browserNotificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

export function useNotifications(signedIn: Me) {
  const router = useRouter();
  // Read through the query so changes made in Settings apply right away.
  const { data: me = signedIn } = useQuery(meQuery());
  const prefs = usePreferences();
  const query = useQuery(notificationsQuery());
  const seen = useRef<Seen | null>(null);

  useEffect(() => {
    const spaces = query.data?.spaces;
    if (!spaces) return;
    const before = seen.current;
    seen.current = seenFrom(spaces);

    const allowed = prefs.browserNotifications && browserNotificationsSupported() && Notification.permission === "granted";
    if (!allowed) return;
    const path = router.state.location.pathname;
    const watching = !document.hidden && path.startsWith("/app/spaces/") ? path.slice("/app/spaces/".length) : null;
    for (const n of pickNotifications(before, spaces, me, watching, resolveLang(prefs.language))) {
      const shown = new Notification(n.title, { body: n.body, tag: n.spaceId, icon: "/apple-touch-icon.png" });
      shown.onclick = () => {
        window.focus();
        void router.navigate({ to: "/app/spaces/$spaceId", params: { spaceId: n.spaceId } });
        shown.close();
      };
    }
  }, [query.data, prefs.browserNotifications, prefs.language, me, router]);

  const unread = new Map((query.data?.spaces ?? []).map((s) => [s.space_id, s.unread]));
  return { total: query.data?.total ?? 0, unread };
}
