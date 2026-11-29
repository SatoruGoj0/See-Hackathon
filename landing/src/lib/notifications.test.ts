import { describe, expect, it } from "vitest";
import { pickNotifications, seenFrom } from "./notifications";
import type { UnreadSpace } from "./see";

const space = (over: Partial<UnreadSpace> = {}): UnreadSpace => ({
  space_id: "s1", name: "Weekend Walkers", mode: "friendship", kind: "group", unread: 0,
  last_id: null, last_kind: null, last_body: null, last_author: null, last_at: null, ...over,
});
const ALL_ON = { notify_messages: true, notify_meetups: true, notify_spaces: true };

describe("browser notifications", () => {
  it("shows nothing on the first check", () => {
    expect(pickNotifications(null, [space({ unread: 3, last_id: "m1", last_body: "hi" })], ALL_ON, null)).toEqual([]);
  });

  it("shows a new message with who wrote it", () => {
    const before = seenFrom([space()]);
    const now = [space({ unread: 1, last_id: "m1", last_kind: "text", last_body: "Coffee on Saturday?", last_author: "Nino" })];
    expect(pickNotifications(before, now, ALL_ON, null)).toEqual([
      { spaceId: "s1", title: "Weekend Walkers", body: "Nino: Coffee on Saturday?" },
    ]);
  });

  it("doesn't repeat a message it already showed", () => {
    const now = [space({ unread: 1, last_id: "m1", last_body: "hi", last_author: "Nino" })];
    expect(pickNotifications(seenFrom(now), now, ALL_ON, null)).toEqual([]);
  });

  it("stays quiet in the Space the person is looking at", () => {
    const now = [space({ unread: 1, last_id: "m1", last_body: "hi", last_author: "Nino" })];
    expect(pickNotifications(seenFrom([space()]), now, ALL_ON, "s1")).toEqual([]);
  });

  it("names SEE Guide when a message has no author", () => {
    const now = [space({ unread: 1, last_id: "m1", last_kind: "guide", last_body: "Topic of the day" })];
    expect(pickNotifications(seenFrom([space()]), now, ALL_ON, null)[0]?.body).toBe("SEE Guide: Topic of the day");
  });

  it("follows each setting: messages, meetups, new Spaces", () => {
    const before = seenFrom([space()]);
    const message = [space({ unread: 1, last_id: "m1", last_kind: "text", last_body: "hi", last_author: "Nino" })];
    const meetup = [space({ unread: 1, last_id: "m2", last_kind: "meetup", last_body: "Coffee", last_author: "Nino" })];
    expect(pickNotifications(before, message, { ...ALL_ON, notify_messages: false }, null)).toEqual([]);
    expect(pickNotifications(before, meetup, { ...ALL_ON, notify_meetups: false }, null)).toEqual([]);
    expect(pickNotifications(before, meetup, { ...ALL_ON, notify_messages: false }, null)[0]?.body).toBe("Nino planned a meetup");

    const joined = [space(), space({ space_id: "s2", name: "Build Club" })];
    expect(pickNotifications(before, joined, ALL_ON, null)).toEqual([
      { spaceId: "s2", title: "You're in a new Space: Build Club", body: "Say hello to the group." },
    ]);
    expect(pickNotifications(before, joined, { ...ALL_ON, notify_spaces: false }, null)).toEqual([]);
  });

  it("doesn't announce a meetup chat as a new Space", () => {
    const joined = [space(), space({ space_id: "s3", name: "Open Coffee Table", kind: "meetup" })];
    expect(pickNotifications(seenFrom([space()]), joined, ALL_ON, null)).toEqual([]);
  });

  it("ignores a new message that is already read", () => {
    const now = [space({ unread: 0, last_id: "m9" })];
    expect(pickNotifications(seenFrom([space({ last_id: "m1" })]), now, ALL_ON, null)).toEqual([]);
  });

  it("writes the texts in the chosen language", () => {
    const before = seenFrom([space()]);
    const joined = [space(), space({ space_id: "s2", name: "Build Club" })];
    expect(pickNotifications(before, joined, ALL_ON, null, "ru")).toEqual([
      { spaceId: "s2", title: "Ты в новом Space: Build Club", body: "Поздоровайся с группой." },
    ]);
    const meetup = [space({ unread: 1, last_id: "m2", last_kind: "meetup", last_body: "Coffee", last_author: "Nino" })];
    expect(pickNotifications(before, meetup, ALL_ON, null, "ka")[0]?.body).toBe("Nino გეგმავს შეხვედრას");
  });
});
