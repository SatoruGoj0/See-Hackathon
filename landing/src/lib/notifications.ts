// Decides which browser notifications to show after a check of /notifications.
// Kept free of React and the browser, so it can be tested on its own.
import type { NotificationSettings } from "../../shared/validation";
import type { UnreadSpace } from "./see";

export type PendingNotification = { spaceId: string; title: string; body: string };

/** What was seen at the previous check: the latest message id per Space. */
export type Seen = Map<string, string | null>;

export const seenFrom = (spaces: UnreadSpace[]): Seen => new Map(spaces.map((s) => [s.space_id, s.last_id]));

/**
 * Compares this check with the previous one. Nothing is shown on the first check (there's nothing
 * to compare with), for the Space the person is looking at, or for kinds they turned off.
 */
export function pickNotifications(
  before: Seen | null,
  spaces: UnreadSpace[],
  settings: Pick<NotificationSettings, "notify_messages" | "notify_meetups" | "notify_spaces">,
  watchingSpaceId: string | null,
): PendingNotification[] {
  if (!before) return [];
  const out: PendingNotification[] = [];
  for (const s of spaces) {
    if (s.space_id === watchingSpaceId) continue;
    if (!before.has(s.space_id)) {
      // Meetup chats are joined by going to a meetup, so they aren't news.
      if (s.kind === "group" && settings.notify_spaces) {
        out.push({ spaceId: s.space_id, title: `You're in a new Space: ${s.name}`, body: "Say hello to the group." });
      }
      continue;
    }
    if (!s.last_id || s.last_id === before.get(s.space_id) || s.unread === 0) continue;
    const isMeetup = s.last_kind === "meetup";
    if (isMeetup ? !settings.notify_meetups : !settings.notify_messages) continue;
    const who = s.last_author ?? "SEE Guide";
    out.push({ spaceId: s.space_id, title: s.name, body: isMeetup ? `${who} planned a meetup` : `${who}: ${s.last_body ?? ""}` });
  }
  return out;
}
