import type { Author } from "./see";

export type ActiveMention = {
  /** Index of the leading `@` character in the composer text. */
  start: number;
  /** Current caret offset (end of the query being typed). */
  end: number;
  /** Substring after `@` up to the caret. */
  query: string;
};

export type MentionSegment =
  { type: "text"; value: string } | { type: "mention"; value: string; author: Author };

const MAX_QUERY_LEN = 32;

function isWordBoundaryBefore(ch: string | undefined): boolean {
  return ch === undefined || /[\s([{"']/.test(ch);
}

function isWordBoundaryAfter(ch: string | undefined): boolean {
  return ch === undefined || /[\s.,!?;:)\]}"']/.test(ch);
}

/**
 * Finds an active `@mention` query immediately before `cursor`, or returns null if the
 * caret isn't inside an `@` trigger (for example inside an email address).
 */
export function findActiveMention(text: string, cursor: number): ActiveMention | null {
  const caret = Math.max(0, Math.min(cursor, text.length));
  const beforeCaret = text.slice(0, caret);

  for (let i = beforeCaret.length - 1; i >= 0; i--) {
    const ch = beforeCaret[i]!;
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "@") {
      if (!isWordBoundaryBefore(i === 0 ? undefined : beforeCaret[i - 1])) return null;
      const query = beforeCaret.slice(i + 1);
      if (query.length > MAX_QUERY_LEN) return null;
      return { start: i, end: caret, query };
    }
  }
  return null;
}

/**
 * Returns Space members matching `query`, prioritizing prefix matches over substring
 * matches and excluding `excludeUserId` (typically the sender themselves).
 */
export function filterMentionCandidates(
  members: Author[],
  query: string,
  excludeUserId?: string,
): Author[] {
  const q = query.trim().toLowerCase();
  const seen = new Set<string>();
  const prefix: Author[] = [];
  const contains: Author[] = [];

  for (const m of members) {
    if (!m.name.trim() || m.id === excludeUserId || seen.has(m.id)) continue;
    seen.add(m.id);
    const lower = m.name.toLowerCase();
    if (!q || lower.startsWith(q)) {
      prefix.push(m);
    } else if (lower.includes(q)) {
      contains.push(m);
    }
  }

  return [...prefix, ...contains];
}

/**
 * Replaces the active `@query` span with `@Name ` and returns the updated text and caret
 * position immediately after the inserted mention.
 */
export function applyMention(
  text: string,
  active: Pick<ActiveMention, "start" | "end">,
  name: string,
): { text: string; cursor: number } {
  const before = text.slice(0, active.start);
  const after = text.slice(active.end);
  const needsSpace = !after.startsWith(" ");
  const inserted = `@${name}${needsSpace ? " " : ""}`;
  return {
    text: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length,
  };
}

/**
 * Splits a message body into plain text and recognized `@MemberName` segments (matching
 * longest member names first at word boundaries).
 */
export function parseMentions(text: string, people: Author[]): MentionSegment[] {
  if (!text) return [];
  const byKey = new Map<string, Author>();
  for (const p of people) {
    const trimmed = p.name.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, { ...p, name: trimmed });
  }
  const candidates = [...byKey.values()].sort((a, b) => b.name.length - a.name.length);
  if (candidates.length === 0) return [{ type: "text", value: text }];

  const segments: MentionSegment[] = [];
  let plainStart = 0;
  let i = 0;

  while (i < text.length) {
    if (text[i] === "@" && isWordBoundaryBefore(i === 0 ? undefined : text[i - 1])) {
      const restLower = text.slice(i + 1).toLowerCase();
      let matched: Author | undefined;
      for (const candidate of candidates) {
        const nameLower = candidate.name.toLowerCase();
        if (
          restLower.startsWith(nameLower) &&
          isWordBoundaryAfter(text[i + 1 + candidate.name.length])
        ) {
          matched = candidate;
          break;
        }
      }
      if (matched) {
        if (i > plainStart) {
          segments.push({ type: "text", value: text.slice(plainStart, i) });
        }
        const tokenEnd = i + 1 + matched.name.length;
        segments.push({
          type: "mention",
          value: text.slice(i, tokenEnd),
          author: matched,
        });
        plainStart = tokenEnd;
        i = tokenEnd;
        continue;
      }
    }
    i++;
  }

  if (plainStart < text.length) {
    segments.push({ type: "text", value: text.slice(plainStart) });
  }
  return segments;
}

/** Checks whether `text` tags `userId` among `people`. */
export function mentionsUser(text: string, userId: string | undefined, people: Author[]): boolean {
  if (!userId) return false;
  return parseMentions(text, people).some((s) => s.type === "mention" && s.author.id === userId);
}
