// Password hashing and emails. No database needed: cd server && npm test
import assert from "node:assert/strict";
import { digestMessage, newSpaceMessage } from "../src/email.ts";
import { LIMITS } from "../../shared/validation.ts";
import { cleanJpeg } from "../src/avatars.ts";
import { describe, it } from "node:test";
import { hashPassword, verifyPassword } from "../src/passwords.ts";

describe("passwords", () => {
  it("hashes with a random salt and verifies", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    assert.notEqual(a, b);
    assert.match(a, /^scrypt\$32768\$8\$1\$/);
    assert.equal(await verifyPassword("correct horse battery", a), true);
    assert.equal(await verifyPassword("correct horse batterz", a), false);
  });

  it("returns false for accounts without a password", async () => {
    assert.equal(await verifyPassword("anything", null), false);
    assert.equal(await verifyPassword("anything", "garbage"), false);
  });
});

describe("emails", async () => {
  const { resendMailer, resetPasswordMessage, verifyEmailMessage } = await import("../src/email.ts");

  it("sends through the Resend API with the key in the header", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const fakeFetch = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await resendMailer("re_test", "SEE <no-reply@getseeapp.com>", fakeFetch)(verifyEmailMessage("a@b.co", "https://x/verify-email?token=t"));
    assert.equal(sent!.url, "https://api.resend.com/emails");
    assert.equal((sent!.init.headers as Record<string, string>)["authorization"], "Bearer re_test");
    const payload = JSON.parse(String(sent!.init.body));
    assert.deepEqual(payload.to, ["a@b.co"]);
    assert.equal(payload.from, "SEE <no-reply@getseeapp.com>");
  });

  it("fails loudly when Resend refuses", async () => {
    const refuse = (async () => new Response("domain not verified", { status: 403 })) as unknown as typeof fetch;
    await assert.rejects(resendMailer("k", "f", refuse)(resetPasswordMessage("a@b.co", "https://x")), /403/);
  });

  it("puts the link in both the text and the HTML", () => {
    for (const m of [verifyEmailMessage("a@b.co", "https://x/l?token=abc"), resetPasswordMessage("a@b.co", "https://x/l?token=abc")]) {
      assert.ok(m.text.includes("https://x/l?token=abc"));
      assert.ok(m.html.includes('href="https://x/l?token=abc"'));
    }
  });
});

describe("profile photos", () => {
  // An 8×8 JPEG with EXIF (camera "SpyCam") and a comment.
  const sample = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4QA+RXhpZgAATU0AKgAAAAgAAgEPAAIAAAAHAAAAJgEQAAIAAAAIAAAALgAAAABTcHlDYW0AAE1vZGVsIFgA//4AEHNlY3JldCBjb21tZW50/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8AzqKKK9E/PD//2Q==", "base64");
  const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

  it("removes EXIF and comments and keeps a valid JPEG", () => {
    assert.ok(text(sample).includes("SpyCam"));
    const out = cleanJpeg(sample);
    if (!out) return assert.fail("a valid JPEG was rejected");
    assert.ok(!text(out).includes("SpyCam") && !text(out).includes("Exif") && !text(out).includes("secret"));
    assert.deepEqual([out[0], out[1], out[out.length - 2], out[out.length - 1]], [0xff, 0xd8, 0xff, 0xd9]);
    assert.ok(out.length < sample.length);
  });

  it("rejects other formats, damaged files and huge images", () => {
    assert.equal(cleanJpeg(Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")), null, "PNG");
    assert.equal(cleanJpeg(sample.subarray(0, sample.length - 20)), null, "cut off");
    assert.equal(cleanJpeg(Buffer.from("<svg onload=alert(1)>")), null);
    const huge = Buffer.from(sample);
    const sof = huge.indexOf(Buffer.from([0xff, 0xc0]));
    huge.writeUInt16BE(9000, sof + 5);
    assert.equal(cleanJpeg(huge), null, "taller than the limit");
    assert.equal(cleanJpeg(new Uint8Array(LIMITS.avatarBytes + 1)), null, "too large");
  });
});

describe("notification emails", () => {
  it("escapes Space names in the HTML", () => {
    const m = newSpaceMessage("a@example.com", "<script>x</script>", "https://app.example.com/app/spaces/1");
    assert.ok(!m.html.includes("<script>"));
    const d = digestMessage("a@example.com", [{ name: "<img src=x>", unread: 2 }, { name: "Walkers", unread: 1 }], "https://app.example.com/app/spaces");
    assert.ok(!d.html.includes("<img src=x>"));
    assert.equal(d.subject, "3 unread messages in your Spaces");
  });
});
