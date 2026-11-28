// Password hashing and emails. No database needed: cd server && npm test
import assert from "node:assert/strict";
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
