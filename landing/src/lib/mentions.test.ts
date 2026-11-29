import { describe, expect, it } from "vitest";
import type { Author } from "./see";
import {
  applyMention,
  filterMentionCandidates,
  findActiveMention,
  mentionsUser,
  parseMentions,
} from "./mentions";

const PEOPLE: Author[] = [
  { id: "u1", name: "Nika", initials: "N", avatarUrl: null, hue: 10 },
  { id: "u2", name: "Nika Beridze", initials: "NB", avatarUrl: null, hue: 20 },
  { id: "u3", name: "Ana", initials: "A", avatarUrl: null, hue: 30 },
  { id: "u4", name: "Gio", initials: "G", avatarUrl: null, hue: 40 },
];

describe("findActiveMention", () => {
  it("detects @ queries at start or after whitespace and ignores email addresses", () => {
    expect(findActiveMention("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findActiveMention("Hey @ni", 7)).toEqual({ start: 4, end: 7, query: "ni" });
    expect(findActiveMention("Hey @Nika B", 11)).toEqual({ start: 4, end: 11, query: "Nika B" });
    expect(findActiveMention("mail me@example.com", 19)).toBeNull();
    expect(findActiveMention("line1\n@ana", 10)).toEqual({ start: 6, end: 10, query: "ana" });
  });
});

describe("filterMentionCandidates", () => {
  it("excludes self and orders prefix matches before substring matches", () => {
    const res = filterMentionCandidates(PEOPLE, "ni", "u1");
    expect(res.map((p) => p.id)).toEqual(["u2"]);

    const allExceptMe = filterMentionCandidates(PEOPLE, "", "u4");
    expect(allExceptMe.map((p) => p.id)).toEqual(["u1", "u2", "u3"]);
  });
});

describe("applyMention", () => {
  it("replaces the active @query with @Name and advances cursor past the space", () => {
    const active = findActiveMention("Meet @ni at 7?", 8)!;
    expect(applyMention("Meet @ni at 7?", active, "Nika Beridze")).toEqual({
      text: "Meet @Nika Beridze at 7?",
      cursor: 18,
    });

    const atEnd = findActiveMention("Hey @an", 7)!;
    expect(applyMention("Hey @an", atEnd, "Ana")).toEqual({
      text: "Hey @Ana ",
      cursor: 9,
    });
  });
});

describe("parseMentions and mentionsUser", () => {
  it("matches longest member names cleanly at boundaries without false positives", () => {
    const segs = parseMentions("Hey @Nika Beridze and @Ana! Also email a@Nika.com", PEOPLE);
    expect(segs).toEqual([
      { type: "text", value: "Hey " },
      { type: "mention", value: "@Nika Beridze", author: PEOPLE[1] },
      { type: "text", value: " and " },
      { type: "mention", value: "@Ana", author: PEOPLE[2] },
      { type: "text", value: "! Also email a@Nika.com" },
    ]);

    expect(mentionsUser("Hey @Nika Beridze!", "u2", PEOPLE)).toBe(true);
    expect(mentionsUser("Hey @Nika Beridze!", "u1", PEOPLE)).toBe(false);
    expect(mentionsUser("Hello everyone", "u1", PEOPLE)).toBe(false);
  });
});
