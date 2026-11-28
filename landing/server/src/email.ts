// Sending email. In production through Resend (https://resend.com); without an API key the
// message is printed to the API log instead, which is handy on a laptop.

export type Email = { to: string; subject: string; text: string; html: string };
export type Mailer = (email: Email) => Promise<void>;

export function resendMailer(apiKey: string, from: string, http: typeof fetch = fetch): Mailer {
  return async (email) => {
    const res = await http("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [email.to], subject: email.subject, text: email.text, html: email.html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  };
}

export const logMailer: Mailer = async (email) => {
  console.log(`[email] to ${email.to}: ${email.subject}\n${email.text}`);
};

// The logo is served by the site the link points to; if the mail app blocks images, alt text shows "SEE".
const page = (title: string, intro: string, link: string, button: string, outro: string) => `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f4efe4;font-family:Rubik,system-ui,-apple-system,sans-serif;color:#0a3535">
<div style="max-width:480px;margin:0 auto;background:#fffdf8;border-radius:16px;padding:32px">
<p style="margin:0 0 24px"><img src="${new URL(link).origin}/see-logo-email.png" width="96" height="47" alt="SEE" style="display:block;border:0;color:#20988e;font-size:22px;font-weight:800"></p>
<h1 style="font-size:20px;margin:0 0 12px">${title}</h1>
<p style="margin:0 0 24px;line-height:1.5">${intro}</p>
<p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#005a55;color:#fff;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:600">${button}</a></p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#4f6b69">${outro}</p>
</div></body></html>`;

export function verifyEmailMessage(to: string, link: string): Email {
  return {
    to,
    subject: "Confirm your email for SEE",
    text: `Confirm your email for SEE by opening this link:\n${link}\n\nThe link works for 24 hours. If you didn't sign up for SEE, ignore this email.`,
    html: page("Confirm your email", "Open the link to confirm this email for your SEE account.", link, "Confirm email",
      "The link works for 24 hours. If you didn't sign up for SEE, ignore this email."),
  };
}

export function resetPasswordMessage(to: string, link: string): Email {
  return {
    to,
    subject: "Reset your SEE password",
    text: `Set a new password for SEE by opening this link:\n${link}\n\nThe link works for 1 hour. If you didn't ask for this, ignore this email: your password stays the same.`,
    html: page("Reset your password", "Open the link to set a new password for your SEE account.", link, "Set a new password",
      "The link works for 1 hour. If you didn't ask for this, ignore this email: your password stays the same."),
  };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const SETTINGS_NOTE = "You can turn these emails off in SEE under Settings → Notifications.";

export function newSpaceMessage(to: string, spaceName: string, link: string): Email {
  return {
    to,
    subject: `You're in a new Space: ${spaceName}`,
    text: `SEE matched you into a new Space: ${spaceName}. Say hello:\n${link}\n\n${SETTINGS_NOTE}`,
    html: page("You're in a new Space", `SEE matched you into <b>${escape(spaceName)}</b>. Say hello to the group.`, link, "Open the Space", SETTINGS_NOTE),
  };
}

export function digestMessage(to: string, spaces: { name: string; unread: number }[], link: string): Email {
  const total = spaces.reduce((n, s) => n + s.unread, 0);
  const lines = spaces.map((s) => `${s.name}: ${s.unread} new`);
  return {
    to,
    subject: `${total} unread ${total === 1 ? "message" : "messages"} in your Spaces`,
    text: `While you were away:\n${lines.join("\n")}\n\nOpen SEE: ${link}\n\n${SETTINGS_NOTE}`,
    html: page("While you were away", lines.map(escape).join("<br>"), link, "Open SEE", SETTINGS_NOTE),
  };
}
