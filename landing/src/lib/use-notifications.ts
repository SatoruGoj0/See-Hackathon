// Unread counts for badges, and browser notifications for new messages, meetups and Spaces.
// The app checks /notifications every 15 seconds while it's open (in any tab, even in the background).
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { usePreferences } from "./preferences";
import { meQuery, notificationsQuery, type Me, type UnreadSpace } from "./see";

export const browserNotificationsSupported = () => typeof window !== "undefined" && "Notification" in window;

export function useNotifications(signedIn: Me) {
  const router = useRouter();
  // Read through the query so changes made in Settings apply right away.
  const { data: me = signedIn } = useQuery(meQuery());
  const prefs = usePreferences();
  const query = useQuery(notificationsQuery());
  const seen = useRef<Map<string, string | null> | null>(null);

  useEffect(() => {
    const spaces = query.data?.spaces;
    if (!spaces) return;
    const before = seen.current;
    seen.current = new Map(spaces.map((s) => [s.space_id, s.last_id]));
    if (!before) return; // first check: only remember what's there

    const allowed = prefs.browserNotifications && browserNotificationsSupported() && Notification.permission === "granted";
    if (!allowed) return;
    const path = router.state.location.pathname;
    for (const s of spaces) {
      const watching = !document.hidden && path === `/app/spaces/${s.space_id}`;
      if (watching) continue;
      if (!before.has(s.space_id)) {
        if (s.kind === "group" && me.notify_spaces) show(s, `You're in a new Space: ${s.name}`, "Say hello to the group.");
        continue;
      }
      if (!s.last_id || s.last_id === before.get(s.space_id) || s.unread === 0) continue;
      const isMeetup = s.last_kind === "meetup";
      if (isMeetup ? !me.notify_meetups : !me.notify_messages) continue;
      const who = s.last_author ?? "SEEGuide";
      show(s, s.name, isMeetup ? `${who} planned a meetup` : `${who}: ${s.last_body ?? ""}`);
    }

    function show(s: UnreadSpace, title: string, body: string) {
      const n = new Notification(title, { body, tag: s.space_id, icon: "/apple-touch-icon.png" });
      n.onclick = () => {
        window.focus();
        void router.navigate({ to: "/app/spaces/$spaceId", params: { spaceId: s.space_id } });
        n.close();
      };
    }
  }, [query.data, prefs.browserNotifications, me.notify_messages, me.notify_meetups, me.notify_spaces, router]);

  const unread = new Map((query.data?.spaces ?? []).map((s) => [s.space_id, s.unread]));
  return { total: query.data?.total ?? 0, unread };
}
