// Run with: cd server && npm test
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LIMITS,
  makeCursor,
  normalizeInterests,
  parseCursor,
  parseLimit,
  parseMatchRequest,
  parseMeetupRsvp,
  parseMessage,
  parseNewGame,
  parseNewMeetup,
  parseNewPost,
  parseProfilePatch,
  parseVoteChoice,
} from "./validation.ts";

describe("parseProfilePatch", () => {
  it("keeps only known fields and cleans them", () => {
    const r = parseProfilePatch({ display_name: "  Pavel  ", bio: "   ", city: "  Tbilisi ", is_admin: true });
    assert.deepEqual(r, { ok: true, value: { display_name: "Pavel", bio: null, city: "Tbilisi" } });
  });
  it("rejects an age outside the allowed range", () => {
    assert.equal(parseProfilePatch({ age: LIMITS.ageMin - 1 }).ok, false);
    assert.equal(parseProfilePatch({ age: 20.5 }).ok, false);
    assert.equal(parseProfilePatch({ age: LIMITS.ageMin }).ok, true);
  });
  it("requires at least one known intention and drops duplicates", () => {
    assert.equal(parseProfilePatch({ intentions: ["dating"] }).ok, false);
    assert.deepEqual(parseProfilePatch({ intentions: ["friendship", "friendship"] }), { ok: true, value: { intentions: ["friendship"] } });
  });
  it("only accepts onboarded and space_tour_done as true, never false", () => {
    assert.deepEqual(parseProfilePatch({ onboarded: false, space_tour_done: false }), { ok: true, value: {} });
    assert.deepEqual(parseProfilePatch({ space_tour_done: true }), { ok: true, value: { space_tour_done: true } });
  });
  it("is safe on junk input", () => {
    assert.deepEqual(parseProfilePatch(null), { ok: true, value: {} });
    assert.deepEqual(parseProfilePatch("x"), { ok: true, value: {} });
  });
});

describe("content parsers", () => {
  it("cuts posts to the limit and requires a body and mode", () => {
    const r = parseNewPost({ mode: "friendship", body: "a".repeat(LIMITS.postBody + 10), tag: "t" });
    assert.ok(r.ok && r.value.body.length === LIMITS.postBody);
    assert.equal(parseNewPost({ mode: "friendship", body: "   " }).ok, false);
    assert.equal(parseNewPost({ mode: "other", body: "hi" }).ok, false);
  });
  it("only allows text or guide messages", () => {
    assert.deepEqual(parseMessage({ body: "hi", kind: "intro" }), { ok: true, value: { body: "hi", kind: "text" } });
  });
  it("validates both game types", () => {
    assert.equal(parseNewGame({ type: "two_truths", options: ["a", "b", "c"], lie_index: 3 }).ok, false);
    assert.equal(parseNewGame({ type: "two_truths", options: ["a", "b", "c"], lie_index: 1 }).ok, true);
    assert.equal(parseNewGame({ type: "would_you_rather", options: ["a", ""] }).ok, false);
    assert.equal(parseNewGame({ type: "poker", options: [] }).ok, false);
  });
  it("checks the vote against the number of options", () => {
    assert.equal(parseVoteChoice({ choice: 2 }, 2).ok, false);
    assert.deepEqual(parseVoteChoice({ choice: 1 }, 2), { ok: true, value: 1 });
  });
  it("normalizes interests case-insensitively up to the cap", () => {
    const many = Array.from({ length: 20 }, (_, i) => `x${i}`);
    assert.equal(normalizeInterests(many).length, LIMITS.interests);
    assert.deepEqual(normalizeInterests(["Run", "run ", 5]), ["Run"]);
  });
});

describe("pagination helpers", () => {
  it("round-trips cursors with microseconds", () => {
    const c = makeCursor("2026-11-28T10:00:00.123456Z", "e5a9a5b5-463a-4214-a053-0bae2bdc969c");
    assert.deepEqual(parseCursor(c), { ts: "2026-11-28T10:00:00.123456Z", id: "e5a9a5b5-463a-4214-a053-0bae2bdc969c" });
  });
  it("rejects malformed cursors", () => {
    for (const bad of ["", "nope", "2026-11-28~", "~abc", "2026-11-28T10:00:00Z~a;b", "2026-11-28 10:00:00~x", 42]) assert.equal(parseCursor(bad), null);
  });
  it("clamps page size", () => {
    assert.equal(parseLimit("500", 20, 50), 50);
    assert.equal(parseLimit("-1", 20, 50), 20);
    assert.equal(parseLimit(undefined, 20, 50), 20);
  });
});

describe("matching & meetup parsers", () => {
  it("validates match request group sizes and mode", () => {
    assert.equal(parseMatchRequest({ mode: "other" }).ok, false);
    assert.equal(parseMatchRequest({ mode: "friendship", min_group_size: 1 }).ok, false);
    assert.equal(parseMatchRequest({ mode: "friendship", min_group_size: 5, max_group_size: 4 }).ok, false);
    assert.deepEqual(parseMatchRequest({ mode: "collaboration" }), {
      ok: true,
      value: { mode: "collaboration", min_group_size: 4, max_group_size: 6 },
    });
  });

  it("validates new meetup and RSVP payloads", () => {
    assert.equal(parseNewMeetup({ title: "", location_name: "Cafe", scheduled_at: "2026-12-01T18:00:00Z" }).ok, false);
    assert.equal(parseNewMeetup({ title: "Coffee", location_name: "Cafe", scheduled_at: "not-a-date" }).ok, false);
    const okMeetup = parseNewMeetup({
      title: "Coffee walk",
      location_name: "Fabrika",
      scheduled_at: "2026-12-01T18:00:00Z",
    });
    assert.equal(okMeetup.ok, true);
    assert.equal(parseMeetupRsvp({ status: "maybe" }).ok, true);
    assert.equal(parseMeetupRsvp({ status: "unknown" }).ok, false);
  });
});
