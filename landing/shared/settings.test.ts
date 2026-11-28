import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseNotificationSettings } from "./validation.ts";

describe("notification settings", () => {
  it("accepts known switches only, as true or false", () => {
    assert.deepEqual(parseNotificationSettings({ notify_messages: false, email_digest: true }), { ok: true, value: { notify_messages: false, email_digest: true } });
    assert.equal(parseNotificationSettings({ password_hash: "x" }).ok, false);
    assert.equal(parseNotificationSettings({ notify_messages: "yes" }).ok, false);
    assert.equal(parseNotificationSettings({}).ok, false);
    assert.equal(parseNotificationSettings(null).ok, false);
  });
});
