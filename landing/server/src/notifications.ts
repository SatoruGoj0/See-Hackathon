// Notification emails, sent by the API every few minutes:
// - "You're in a new Space" for Spaces the matching engine added someone to;
// - a daily digest when messages have been unread for over two hours.
// Each email is claimed in the database before it is sent, so it goes out once even with two API instances.
import type { createDb } from "./db.ts";
import { digestMessage, newSpaceMessage, type Mailer } from "./email.ts";

export function createNotificationJobs(cfg: { db: ReturnType<typeof createDb>; mailer: Mailer; appUrl: string }) {
  const { db, mailer, appUrl } = cfg;

  async function run() {
    for (const n of await db.claimNewSpaceEmails()) {
      await mailer(newSpaceMessage(n.email, n.space_name, `${appUrl}/app/spaces/${n.space_id}`)).catch((e) =>
        console.error("New Space email failed", e),
      );
    }
    for (const u of await db.claimDigests()) {
      const spaces = (await db.getUnreadSummary(u.id)).filter((s) => s.unread > 0);
      if (!spaces.length) continue;
      await mailer(digestMessage(u.email, spaces, `${appUrl}/app/spaces`)).catch((e) => console.error("Digest email failed", e));
    }
  }

  /** Starts the timer; returns a function that stops it. */
  function start(everyMs = 5 * 60_000) {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try { await run(); } catch (e) { console.error("Notification emails failed", e); } finally { busy = false; }
    };
    const first = setTimeout(tick, 60_000);
    const timer = setInterval(tick, everyMs);
    return () => { clearTimeout(first); clearInterval(timer); };
  }

  return { run, start };
}
