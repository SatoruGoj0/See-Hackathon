import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { api } from "./api";
import { messagesQuery, toAuthors, type Authors, type Message, type MessagesPage } from "./see";

const POLL_MS = 3000;

/**
 * Space chat with pagination:
 * - first load: newest page; fetchNextPage() loads older ones;
 * - every 3 s while the tab is visible, asks only for messages after the newest one it has
 *   and merges them into the newest page (no full refetch).
 */
export function useSpaceMessages(spaceId: string) {
  const qc = useQueryClient();
  // stable per Space, so the polling effect is not re-created on every render
  const key = useMemo(() => messagesQuery(spaceId).queryKey, [spaceId]);
  const query = useInfiniteQuery(messagesQuery(spaceId));
  const polling = useRef(false);

  const poll = useCallback(async () => {
    if (polling.current) return;
    const data = qc.getQueryData<InfiniteData<MessagesPage, string | null>>(key);
    const first = data?.pages[0];
    if (!first) return;
    const newest = first.items[first.items.length - 1];
    polling.current = true;
    try {
      // empty (or just cleared) chat: one page is cheap, refetch it
      if (!newest) {
        await qc.refetchQueries({ queryKey: key });
        return;
      }
      let cursor = newest.cursor;
      for (let round = 0; round < 10; round++) {
        const page = await api<MessagesPage>(`/spaces/${spaceId}/messages?after=${encodeURIComponent(cursor)}`);
        qc.setQueryData<InfiniteData<MessagesPage, string | null>>(key, (old) => {
          if (!old?.pages[0]) return old;
          const [head, ...rest] = old.pages;
          const seen = new Set(head.items.map((m) => m.id));
          const fresh = page.items.filter((m) => !seen.has(m.id));
          if (!fresh.length) return old;
          const items = [...head.items, ...fresh].sort((a, b) => (a.cursor < b.cursor ? -1 : a.cursor > b.cursor ? 1 : 0));
          return { ...old, pages: [{ ...head, items, authors: [...head.authors, ...page.authors] }, ...rest] };
        });
        const last = page.items[page.items.length - 1];
        if (!page.hasMore || !last || last.cursor === cursor) break;
        cursor = last.cursor;
      }
    } finally {
      polling.current = false;
    }
  }, [qc, key, spaceId]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void poll().catch(() => {});
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [poll]);

  const pages = query.data?.pages;
  const messages = useMemo<Message[]>(() => (pages ? [...pages].reverse().flatMap((p) => p.items) : []), [pages]);
  const authors = useMemo<Authors>(() => {
    const map: Authors = {};
    for (const p of pages ?? []) toAuthors(p.authors, map);
    return map;
  }, [pages]);

  return { ...query, messages, authors, poll };
}
