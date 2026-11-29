import { beforeEach, describe, expect, it } from "vitest";
import { demoApi, DemoError, startDemo } from "./demo";

const call = (path: string, method = "GET", body?: unknown) => demoApi(path, method, body) as any;
const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

function errorOf(fn: () => unknown) {
  try { fn(); } catch (e) { return e as DemoError; }
  throw new Error("expected an error");
}

describe("test account", () => {
  beforeEach(() => { window.localStorage.clear(); startDemo(); });

  describe("public profiles", () => {
    it("shows only name, photo, introduction and interests", () => {
      call("/me", "PATCH", { bio: "Hi, I'm new here.", interests: ["hiking"], intentions: ["friendship"] });
      const me = call("/me");
      const mine = call(`/users/${me.id}`);
      expect(Object.keys(mine).sort()).toEqual(["avatar_url", "bio", "display_name", "id", "interests"]);
      expect(mine.bio).toBe("Hi, I'm new here.");
      expect(mine.interests).toEqual(["hiking"]);

      const space = call("/spaces").find(() => true) ?? call("/matching/request", "POST", { mode: "friendship" }).matchedSpaces[0];
      const other = call(`/spaces/${space.id}`).memberIds.find((id: string) => id !== me.id);
      expect(call(`/users/${other}`).display_name).toBeTruthy();
      expect(errorOf(() => call("/users/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    });
  });

  describe("profile photo", () => {
    it("saves a JPEG photo, shows it next to the user's posts, and removes it", () => {
      expect(call("/me/avatar", "POST", { data_url: PHOTO })).toEqual({ avatar_url: PHOTO });
      expect(call("/me").avatar_url).toBe(PHOTO);

      call("/me", "PATCH", { intentions: ["friendship"] });
      call("/posts", "POST", { mode: "friendship", body: "Hello from the test account" });
      const feed = call("/posts?mode=friendship&scope=in");
      const me = feed.authors.find((a: any) => a.id === feed.items[0].user_id);
      expect(me.avatar_url).toBe(PHOTO);

      call("/me/avatar", "DELETE");
      expect(call("/me").avatar_url).toBeNull();
    });

    it("rejects anything that isn't a JPEG data URL", () => {
      for (const data_url of ["data:image/svg+xml;base64,PHN2Zz4=", "https://example.com/a.jpg", 42, undefined]) {
        const e = errorOf(() => call("/me/avatar", "POST", { data_url }));
        expect(e.status).toBe(400);
      }
      expect(call("/me").avatar_url).toBeNull();
    });
  });

  describe("settings", () => {
    it("has every notification switched on at first and saves changes", () => {
      expect(call("/me")).toMatchObject({ notify_messages: true, notify_meetups: true, notify_spaces: true, email_new_space: true, email_digest: true });
      call("/me/notifications", "PATCH", { notify_meetups: false, email_digest: false });
      expect(call("/me")).toMatchObject({ notify_meetups: false, email_digest: false, notify_messages: true });
    });

    it("refuses unknown settings and values that aren't on or off", () => {
      expect(errorOf(() => call("/me/notifications", "PATCH", { onboarded: true })).status).toBe(400);
      expect(errorOf(() => call("/me/notifications", "PATCH", { notify_messages: "yes" })).status).toBe(400);
      expect(call("/me").onboarded).toBe(false);
    });

    it("has nothing unread and no other devices", () => {
      expect(call("/notifications")).toEqual({ spaces: [], total: 0 });
      expect(call("/me/sessions/revoke-others", "POST")).toEqual({ ended: 0 });
    });

    it("explains that the test account can't have a password", () => {
      const e = errorOf(() => call("/me/password", "POST", { password: "a long enough password" }));
      expect(e.status).toBe(400);
      expect(e.message).toMatch(/real account/);
    });
  });
});
