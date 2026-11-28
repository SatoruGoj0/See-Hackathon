// Encryption and password hashing. No database needed: cd server && npm test
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { bioAad, decrypt, decryptPacked, encrypt, encryptPacked, loadKeyRing, messageAad } from "../src/crypto.ts";
import { hashPassword, verifyPassword } from "../src/passwords.ts";

const k1 = randomBytes(32).toString("base64url");
const k2 = randomBytes(32).toString("base64");

describe("encryption", () => {
  const ring = loadKeyRing(`1:${k1},2:${k2}`, 2);

  it("round-trips a message and uses a new IV every time", () => {
    const aad = messageAad("room", "msg");
    const a = encrypt(ring, "Привет, Space!", aad);
    const b = encrypt(ring, "Привет, Space!", aad);
    assert.notDeepEqual(a.iv, b.iv);
    assert.equal(a.keyId, 2);
    assert.equal(decrypt(ring, a, aad), "Привет, Space!");
  });

  it("refuses a ciphertext moved to another message or room", () => {
    const e = encrypt(ring, "secret", messageAad("room-1", "msg-1"));
    assert.equal(decrypt(ring, e, messageAad("room-1", "msg-2")), null);
    assert.equal(decrypt(ring, e, messageAad("room-2", "msg-1")), null);
  });

  it("refuses tampered data", () => {
    const aad = bioAad("u1");
    const e = encrypt(ring, "secret", aad);
    e.body[0] = e.body[0]! ^ 1;
    assert.equal(decrypt(ring, e, aad), null);
  });

  it("still reads rows written with an older key", () => {
    const old = loadKeyRing(`1:${k1}`, 1);
    const e = encrypt(old, "old row", bioAad("u1"));
    assert.equal(decrypt(ring, e, bioAad("u1")), "old row");
  });

  it("packs the bio into one value", () => {
    const { packed, keyId } = encryptPacked(ring, "Hi, I like hiking", bioAad("u1"));
    assert.equal(decryptPacked(ring, packed, keyId, bioAad("u1")), "Hi, I like hiking");
    assert.equal(decryptPacked(ring, packed, keyId, bioAad("u2")), null);
  });

  it("rejects bad key settings", () => {
    assert.throws(() => loadKeyRing("1:short", 1));
    assert.throws(() => loadKeyRing(`1:${k1}`, 2));
  });
});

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
