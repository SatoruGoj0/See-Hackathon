import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import {
  isFeedScope,
  isMode,
  LIMITS,
  normalizeCity,
  normalizeIntentions,
  PAGE,
  parseComment,
  parseCredentials,
  isEmailToken,
  normalizeEmail,
  parseNewPassword,
  parseCursor,
  parseLimit,
  parseMessage,
  parseNewGame,
  parseNewPost,
  parseProfilePatch,
  parseRegistration,
  parseVoteChoice,
  internationalOptIn,
  cleanText,
  type Result,
} from "../../shared/validation.ts";
import { bioAad, decrypt, decryptPacked, encrypt, encryptPacked, messageAad, type KeyRing } from "./crypto.ts";
import { logMailer, resetPasswordMessage, verifyEmailMessage, type Mailer } from "./email.ts";
import { AttemptLimiter } from "./limiter.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";

export type AppConfig = {
  pool: pg.Pool;
  /** Public URL of the site, e.g. https://app.getseeapp.com */
  appUrl: string;
  keys: KeyRing;
  google?: { clientId: string; clientSecret: string };
  /** Sends emails (Resend in production). Without it, emails are printed to the log. */
  mailer?: Mailer;
  sessionDays?: number;
  /** Lets tests replace calls to Google. */
  fetch?: typeof fetch;
};

type Vars = { userId: string };
type C = Context<{ Variables: Vars }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_COOKIE = "see_session";
const STATE_COOKIE = "see_oauth_state";
/** SQL condition: an accepted, active, not deleted membership row (optionally with a table alias). */
const activeMember = (a = "") => {
  const p = a ? `${a}.` : "";
  return `${p}consent_status = 'accepted' AND ${p}member_status = 'active' AND NOT ${p}is_deleted`;
};

/** Only a hash of each session token is stored, so a copy of the database can't be used to sign in. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** SQL for a row's page cursor (see parseCursor in shared/validation.ts). */
const cursorSql = (alias: string) =>
  `to_char(${alias}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '~' || ${alias}.id`;

/** A stable avatar colour per person. */
const hueOf = (id: string) => [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);

const interestSlug = (label: string) => label.toLocaleLowerCase().replace(/\s+/g, "-");

/** Database message types ↔ chat message kinds the app shows. */
const kindOf = (messageType: string) => (messageType === "icebreaker" ? "guide" : messageType === "intro" ? "intro" : "text");

export function createApp(cfg: AppConfig) {
  const appUrl = cfg.appUrl.replace(/\/+$/, "");
  const appOrigin = new URL(appUrl).origin;
  const secure = appUrl.startsWith("https://");
  const sessionDays = cfg.sessionDays ?? 30;
  const http = cfg.fetch ?? fetch;
  const mailer = cfg.mailer ?? logMailer;
  const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => cfg.pool.query<T>(text, params);

  // Failed sign-ins: 10 per email and 30 per IP in 15 minutes. Sign-ups: 10 per IP per hour.
  const loginByEmail = new AttemptLimiter(10, 15 * 60_000);
  const loginByIp = new AttemptLimiter(30, 15 * 60_000);
  const signupByIp = new AttemptLimiter(10, 60 * 60_000);
  // Emails: 3 reset links per address and 10 per IP an hour, 3 confirmation resends per user an hour.
  const resetByEmail = new AttemptLimiter(3, 60 * 60_000);
  const resetByIp = new AttemptLimiter(10, 60 * 60_000);
  const verifyResendByUser = new AttemptLimiter(3, 60 * 60_000);

  const app = new Hono<{ Variables: Vars }>().basePath("/api");

  const bad = (c: C, r: Result<unknown> & { ok: false }) => c.json({ error: r.error }, 400);
  const notFound = (c: C) => c.json({ error: "not found" }, 404);
  const body = (c: C) => c.req.json().catch(() => ({})) as Promise<unknown>;
  const uid = (c: C) => c.get("userId");
  // nginx sets X-Real-IP; the API only listens on the server itself, so the header can be trusted.
  const ipOf = (c: C) => c.req.header("x-real-ip") ?? "local";

  app.onError((error, c) => {
    const code = (error as { code?: string }).code;
    if (code === "23514" && /16 years/.test(error.message)) return c.json({ error: `You need to be at least ${LIMITS.ageMin} to join SEE` }, 400);
    if (code === "23514") return c.json({ error: "Some of the data isn't allowed" }, 400);
    console.error(error);
    return c.json({ error: "Something went wrong" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.use("*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }));

  // Requests that change data must come from our own site (protection against CSRF).
  app.use("*", async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const origin = c.req.header("origin");
      if (origin && origin !== appOrigin) return c.json({ error: "forbidden" }, 403);
    }
    return next();
  });

  // An id that isn't a valid uuid gets a 404 right away, before it reaches the database.
  app.use("*", async (c, next) => {
    const parts = c.req.path.split("/");
    const i = parts.findIndex((p) => p === "posts" || p === "spaces" || p === "games");
    const id = i >= 0 ? parts[i + 1] : undefined;
    if (id && !UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    return next();
  });

  app.get("/health", async (c) => {
    await q("SELECT 1");
    return c.json({ ok: true });
  });

  // ---------- Sessions ----------
  async function startSession(c: C, userId: string) {
    const token = randomBytes(32).toString("hex");
    await q(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`, [hashToken(token), userId, sessionDays]);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * sessionDays });
  }

  // ---------- Email links ----------
  type Purpose = "verify_email" | "reset_password";
  const LINK_MINUTES: Record<Purpose, number> = { verify_email: 24 * 60, reset_password: 60 };

  /** Creates a one-time link token. Older unused links of the same kind stop working. */
  async function issueToken(userId: string, email: string, purpose: Purpose) {
    const token = randomBytes(32).toString("hex");
    await q(`UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`, [userId, purpose]);
    await q(
      `INSERT INTO email_tokens (token_hash, user_id, purpose, email, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
      [hashToken(token), userId, purpose, email, LINK_MINUTES[purpose]],
    );
    return token;
  }

  /** Marks a link as used and returns its user, or null if it's unknown, used, expired or the email changed. */
  async function useToken(token: unknown, purpose: Purpose): Promise<string | null> {
    if (!isEmailToken(token)) return null;
    const { rows } = await q<{ user_id: string }>(
      `UPDATE email_tokens t SET used_at = now()
       FROM users u
       WHERE t.token_hash = $1 AND t.purpose = $2 AND t.used_at IS NULL AND t.expires_at > now()
         AND u.id = t.user_id AND lower(u.email) = lower(t.email) AND u.is_active AND NOT u.is_deleted
       RETURNING t.user_id`,
      [hashToken(token), purpose],
    );
    return rows[0]?.user_id ?? null;
  }

  async function sendVerification(userId: string, email: string) {
    const token = await issueToken(userId, email, "verify_email");
    await mailer(verifyEmailMessage(email, `${appUrl}/verify-email?token=${token}`));
  }

  // ---------- Email and password ----------
  app.post("/auth/register", async (c) => {
    const ip = ipOf(c);
    if (signupByIp.blocked(ip)) return c.json({ error: "Too many sign-ups from here. Try again in an hour." }, 429);
    const parsed = parseRegistration(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { email, password, display_name } = parsed.value;

    const { rows: existing } = await q<{ has_google: boolean }>(
      `SELECT google_sub IS NOT NULL AS has_google FROM users WHERE lower(email) = $1`,
      [email],
    );
    if (existing[0]) {
      return c.json({ error: existing[0].has_google
        ? "This email signs in with Google. Use Continue with Google."
        : "An account with this email already exists. Sign in instead." }, 409);
    }
    signupByIp.fail(ip);
    const hash = await hashPassword(password);
    const { rows } = await q<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING id`,
      [email, hash, display_name],
    );
    if (!rows[0]) return c.json({ error: "An account with this email already exists. Sign in instead." }, 409);
    await startSession(c, rows[0].id);
    // A failed email doesn't block sign-up: the app offers to send the link again.
    await sendVerification(rows[0].id, email).catch((e) => console.error("Confirmation email failed", e));
    return c.json({ onboarded: false });
  });

  app.post("/auth/login", async (c) => {
    const parsed = parseCredentials(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { email, password } = parsed.value;
    const ip = ipOf(c);
    if (loginByEmail.blocked(email) || loginByIp.blocked(ip)) {
      return c.json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
    }
    const { rows } = await q<{ id: string; password_hash: string | null; onboarded: boolean }>(
      `SELECT id, password_hash, onboarded FROM users
       WHERE lower(email) = $1 AND is_active AND NOT is_deleted AND NOT is_demo`,
      [email],
    );
    const user = rows[0];
    // verifyPassword takes the same time whether or not the account exists.
    if (!(await verifyPassword(password, user?.password_hash ?? null)) || !user) {
      loginByEmail.fail(email);
      loginByIp.fail(ip);
      return c.json({ error: "Wrong email or password" }, 401);
    }
    loginByEmail.reset(email);
    await startSession(c, user.id);
    return c.json({ onboarded: user.onboarded });
  });

  app.post("/auth/verify-email", async (c) => {
    const { token } = (await body(c)) as { token?: unknown };
    const userId = await useToken(token, "verify_email");
    if (!userId) return c.json({ error: "This link is invalid or has expired. Sign in and send a new one." }, 400);
    await q(`UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1`, [userId]);
    return c.json({ ok: true });
  });

  /** Always answers the same, so it can't be used to find out which emails have accounts. */
  app.post("/auth/forgot-password", async (c) => {
    const email = normalizeEmail(((await body(c)) as { email?: unknown }).email);
    if (!email) return c.json({ error: "Enter a valid email" }, 400);
    const ip = ipOf(c);
    if (resetByEmail.blocked(email) || resetByIp.blocked(ip)) return c.json({ ok: true });
    resetByEmail.fail(email);
    resetByIp.fail(ip);
    const { rows } = await q<{ id: string; email: string }>(
      `SELECT id, email FROM users WHERE lower(email) = $1 AND is_active AND NOT is_deleted AND NOT is_demo`,
      [email],
    );
    const user = rows[0];
    if (user) {
      const token = await issueToken(user.id, user.email, "reset_password");
      await mailer(resetPasswordMessage(user.email, `${appUrl}/reset-password?token=${token}`))
        .catch((e) => console.error("Reset email failed", e));
    }
    return c.json({ ok: true });
  });

  /** Sets a new password from an email link. The inbox is proven, so the email counts as confirmed; old sessions end. */
  app.post("/auth/reset-password", async (c) => {
    const input = (await body(c)) as { token?: unknown; password?: unknown };
    const password = parseNewPassword(input.password);
    if (!password.ok) return bad(c, password);
    const userId = await useToken(input.token, "reset_password");
    if (!userId) return c.json({ error: "This link is invalid or has expired. Ask for a new one." }, 400);
    await q(
      `UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE id = $1`,
      [userId, await hashPassword(password.value)],
    );
    await q(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    loginByEmail.reset((await q<{ email: string }>(`SELECT lower(email) AS email FROM users WHERE id = $1`, [userId])).rows[0]!.email);
    const { rows } = await q<{ onboarded: boolean }>(`SELECT onboarded FROM users WHERE id = $1`, [userId]);
    await startSession(c, userId);
    return c.json({ onboarded: rows[0]?.onboarded ?? false });
  });

  // ---------- Google ----------
  app.get("/auth/google", (c) => {
    if (!cfg.google) return c.json({ error: "Google sign-in is not configured" }, 503);
    const state = randomBytes(16).toString("hex");
    setCookie(c, STATE_COOKIE, state, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: 600 });
    const params = new URLSearchParams({
      client_id: cfg.google.clientId,
      redirect_uri: `${appUrl}/api/auth/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
  });

  app.get("/auth/google/callback", async (c) => {
    const fail = () => c.redirect(`${appUrl}/auth?error=1`);
    const code = c.req.query("code");
    const state = c.req.query("state");
    const expected = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    if (!cfg.google || !code || !state || !expected || state !== expected) return fail();
    try {
      const tokenRes = await http("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: cfg.google.clientId,
          client_secret: cfg.google.clientSecret,
          redirect_uri: `${appUrl}/api/auth/google/callback`,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!tokenRes.ok) return fail();
      const { access_token } = (await tokenRes.json()) as { access_token: string };
      const infoRes = await http("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { authorization: `Bearer ${access_token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!infoRes.ok) return fail();
      const info = (await infoRes.json()) as { sub?: string; email?: string; email_verified?: boolean; name?: string; picture?: string };
      const email = info.email?.trim().toLowerCase();
      if (!info.sub || !email || info.email_verified !== true) return fail();

      const userId = await googleAccount(info.sub, email, cleanText(info.name, LIMITS.displayName) || email.split("@")[0]!, info.picture ?? null);
      if (!userId) return fail();
      const { rows } = await q<{ onboarded: boolean }>(`SELECT onboarded FROM users WHERE id = $1`, [userId]);
      await startSession(c, userId);
      return c.redirect(`${appUrl}${rows[0]?.onboarded ? "/app" : "/onboarding"}`);
    } catch (error) {
      console.error("Google sign-in failed", error);
      return fail();
    }
  });

  /**
   * Finds or creates the account for a Google sign-in. Google has proved who owns the email.
   * If the email was registered with a password but never confirmed, whoever registered it may not
   * own it: the account is linked to Google, the password is removed and its sessions end.
   * A confirmed account just gets Google added and keeps its password.
   */
  async function googleAccount(sub: string, email: string, name: string, picture: string | null): Promise<string | null> {
    const bySub = await q<{ id: string }>(
      `UPDATE users SET avatar_url = $2, updated_at = now() WHERE google_sub = $1 AND NOT is_deleted AND is_active RETURNING id`,
      [sub, picture],
    );
    if (bySub.rows[0]) return bySub.rows[0].id;

    const byEmail = await q<{ id: string; is_demo: boolean; google_sub: string | null; had_password: boolean; verified: boolean }>(
      `SELECT id, is_demo, google_sub, password_hash IS NOT NULL AS had_password, email_verified_at IS NOT NULL AS verified
       FROM users WHERE lower(email) = $1 AND NOT is_deleted`,
      [email],
    );
    const existing = byEmail.rows[0];
    if (existing) {
      if (existing.is_demo || existing.google_sub) return null;
      const dropPassword = existing.had_password && !existing.verified;
      await q(
        `UPDATE users SET google_sub = $2, avatar_url = COALESCE(avatar_url, $3), email_verified_at = COALESCE(email_verified_at, now()),
           password_hash = CASE WHEN $4 THEN NULL ELSE password_hash END, updated_at = now()
         WHERE id = $1`,
        [existing.id, sub, picture, dropPassword],
      );
      if (dropPassword) await q(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [existing.id]);
      return existing.id;
    }
    const created = await q<{ id: string }>(
      `INSERT INTO users (email, google_sub, display_name, avatar_url, email_verified_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT DO NOTHING RETURNING id`,
      [email, sub, name, picture],
    );
    return created.rows[0]?.id ?? null;
  }

  app.post("/auth/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await q(`UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token)]);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ---------- Auth guard ----------
  app.use("*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/")) return next();
    const token = getCookie(c, SESSION_COOKIE);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const { rows } = await q<{ user_id: string }>(
      `SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active AND NOT u.is_deleted`,
      [hashToken(token)],
    );
    if (!rows[0]) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", rows[0].user_id);
    return next();
  });

  // ---------- Helpers ----------
  /** Membership of an active member, with the room of the Space's chat. */
  async function membership(groupId: string, userId: string) {
    const { rows } = await q<{ cleared_at: Date | null; room_id: string | null }>(
      `SELECT m.cleared_at, r.id AS room_id
       FROM group_members m LEFT JOIN chat_rooms r ON r.group_id = m.group_id AND NOT r.is_deleted
       WHERE m.group_id = $1 AND m.user_id = $2 AND ${activeMember("m")}`,
      [groupId, userId],
    );
    return rows[0] ?? null;
  }

  /** A post is in the user's feeds when its mode is one of their intentions, or they wrote it. */
  async function canSeePost(postId: string, userId: string) {
    const { rowCount } = await q(
      `SELECT 1 FROM posts p JOIN users u ON u.id = $2
       WHERE p.id = $1 AND NOT p.is_deleted AND (p.mode = ANY(u.intentions) OR p.author_id = u.id)`,
      [postId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Name and avatar for the people referenced by a response. */
  async function authorsFor(ids: Iterable<string | null>) {
    const list = [...new Set([...ids].filter((x): x is string => !!x))];
    if (!list.length) return [];
    const { rows } = await q<{ id: string; display_name: string; avatar_url: string | null; is_demo: boolean }>(
      `SELECT id, display_name, avatar_url, is_demo FROM users WHERE id = ANY($1::uuid[])`,
      [list],
    );
    return rows.map((r) => ({ id: r.id, name: r.display_name || "SEE member", initials: null, avatar_url: r.avatar_url, hue: hueOf(r.id), is_demo: r.is_demo }));
  }

  async function postMessage(roomId: string, senderId: string, messageType: "text" | "icebreaker" | "intro", text: string) {
    const id = randomUUID();
    const e = encrypt(cfg.keys, text, messageAad(roomId, id));
    await q(
      `INSERT INTO messages (id, room_id, sender_id, sender_type, message_type, body_encrypted, encryption_iv, encryption_tag, encryption_key_id)
       VALUES ($1, $2, $3, 'user', $4, $5, $6, $7, $8)`,
      [id, roomId, senderId, messageType, e.body, e.iv, e.tag, e.keyId],
    );
    return id;
  }

  async function readBio(userId: string): Promise<string | null> {
    const { rows } = await q<{ bio_encrypted: Buffer | null; bio_key_id: number | null }>(
      `SELECT bio_encrypted, bio_key_id FROM users WHERE id = $1`,
      [userId],
    );
    return decryptPacked(cfg.keys, rows[0]?.bio_encrypted ?? null, rows[0]?.bio_key_id ?? null, bioAad(userId));
  }

  /**
   * Puts the user into the demo Spaces that match their intentions. Spaces they left stay left:
   * their membership row is kept with member_status = 'left', so the insert skips it.
   * A separate matching service will take this over.
   * On joining a Space, the user's intro (if they wrote one) is posted as their first message there.
   */
  async function assignSpaces(userId: string) {
    const { rows: joined } = await q<{ room_id: string }>(
      `WITH me AS (SELECT id, intentions FROM users WHERE id = $1),
       ins AS (
         INSERT INTO group_members (group_id, user_id, consent_status, consented_at, member_status)
         SELECT g.id, me.id, 'accepted', now(), 'active' FROM match_groups g, me
         WHERE g.is_demo AND NOT g.is_deleted AND g.goal_type = ANY(me.intentions)
         ON CONFLICT (group_id, user_id) DO NOTHING
         RETURNING group_id)
       SELECT r.id AS room_id FROM ins JOIN chat_rooms r ON r.group_id = ins.group_id AND NOT r.is_deleted`,
      [userId],
    );
    if (!joined.length) return;
    const intro = (await readBio(userId))?.trim();
    if (!intro) return;
    for (const j of joined) await postMessage(j.room_id, userId, "intro", intro.slice(0, LIMITS.message));
  }

  async function setInterests(userId: string, labels: string[]) {
    const ids: number[] = [];
    for (const label of labels) {
      const slug = interestSlug(label);
      await q(`INSERT INTO interests (slug, label, category) VALUES ($1, $2, 'user') ON CONFLICT (slug) DO NOTHING`, [slug, label]);
      const { rows } = await q<{ id: number }>(`SELECT id FROM interests WHERE slug = $1`, [slug]);
      ids.push(rows[0]!.id);
    }
    await q(`UPDATE user_interests SET is_deleted = NOT (interest_id = ANY($2::int[])) WHERE user_id = $1`, [userId, ids]);
    for (const id of ids) {
      await q(
        `INSERT INTO user_interests (user_id, interest_id) VALUES ($1, $2)
         ON CONFLICT (user_id, interest_id) DO UPDATE SET is_deleted = FALSE`,
        [userId, id],
      );
    }
  }

  // ---------- Profile ----------
  app.get("/me", async (c) => {
    const { rows } = await q(
      `SELECT u.id, u.email, u.display_name, u.avatar_url, to_char(u.birth_date, 'YYYY-MM-DD') AS birth_date,
              u.is_student, u.university, u.intentions, u.city, u.connect_internationally, u.onboarded,
              u.space_tour_done, u.password_hash IS NOT NULL AS has_password, u.google_sub IS NOT NULL AS has_google,
              u.email_verified_at IS NOT NULL AS email_verified,
              COALESCE((SELECT array_agg(i.label ORDER BY i.label) FROM user_interests ui JOIN interests i ON i.id = ui.interest_id
                        WHERE ui.user_id = u.id AND NOT ui.is_deleted), '{}') AS interests
       FROM users u WHERE u.id = $1`,
      [uid(c)],
    );
    const me = rows[0];
    if (!me) return c.json({ error: "unauthorized" }, 401);
    return c.json({
      ...me,
      bio: await readBio(uid(c)),
      intentions: normalizeIntentions(me.intentions),
      city: normalizeCity(me.city),
      connect_internationally: internationalOptIn(me.connect_internationally),
    });
  });

  app.post("/me/verify-email/resend", async (c) => {
    const me = uid(c);
    if (verifyResendByUser.blocked(me)) return c.json({ error: "We've sent a few links already. Check your inbox, or try again in an hour." }, 429);
    const { rows } = await q<{ email: string; verified: boolean }>(
      `SELECT email, email_verified_at IS NOT NULL AS verified FROM users WHERE id = $1`,
      [me],
    );
    if (!rows[0] || rows[0].verified) return c.json({ ok: true });
    verifyResendByUser.fail(me);
    await sendVerification(me, rows[0].email);
    return c.json({ ok: true });
  });

  app.patch("/me", async (c) => {
    const parsed = parseProfilePatch(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { bio, interests, ...fields } = parsed.value;
    const me = uid(c);

    if (fields.onboarded) {
      const { rows } = await q<{ birth_date: string | null }>(`SELECT birth_date FROM users WHERE id = $1`, [me]);
      if (!fields.birth_date && !rows[0]?.birth_date) return c.json({ error: "Enter your date of birth" }, 400);
    }

    // Column names come from parseProfilePatch's fixed list, never straight from the request.
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [col, v] of Object.entries(fields)) {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
    if (bio !== undefined) {
      const enc = bio ? encryptPacked(cfg.keys, bio, bioAad(me)) : null;
      vals.push(enc?.packed ?? null, enc?.keyId ?? null);
      sets.push(`bio_encrypted = $${vals.length - 1}`, `bio_key_id = $${vals.length}`);
    }
    if (sets.length) {
      vals.push(me);
      await q(`UPDATE users SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
    }
    if (interests) await setInterests(me, interests);

    const { rows } = await q<{ onboarded: boolean }>(`SELECT onboarded FROM users WHERE id = $1`, [me]);
    if (rows[0]?.onboarded) await assignSpaces(me);
    return c.json({ ok: true });
  });

  // ---------- Feeds ----------
  /**
   * GET /posts?mode=friendship&scope=in&before=<cursor>&limit=20
   * scope "in": posts by people in the user's Spaces (and the user); "out": everyone else.
   * Returns { items, authors, next } where next is the cursor for the following (older) page.
   */
  app.get("/posts", async (c) => {
    const mode = c.req.query("mode");
    const scope = c.req.query("scope") ?? "in";
    if (!isMode(mode) || !isFeedScope(scope)) return c.json({ error: "bad mode or scope" }, 400);
    const limit = parseLimit(c.req.query("limit"), PAGE.posts, PAGE.postsMax);
    const before = c.req.query("before") ? parseCursor(c.req.query("before")) : null;
    if (c.req.query("before") && (!before || !UUID_RE.test(before.id))) return c.json({ error: "bad cursor" }, 400);

    const { rows } = await q(
      `WITH me AS (SELECT id, intentions FROM users WHERE id = $1),
       my_groups AS (SELECT group_id FROM group_members WHERE user_id = $1 AND ${activeMember()}),
       net AS (SELECT user_id FROM group_members WHERE group_id IN (SELECT group_id FROM my_groups) AND ${activeMember()}
               UNION SELECT $1::uuid)
       SELECT p.id, p.mode, p.author_id AS user_id, p.tag, p.body, p.created_at, ${cursorSql("p")} AS cursor,
         (SELECT count(*)::int FROM post_likes l WHERE l.post_id = p.id AND NOT l.is_deleted) AS like_count,
         EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = $1 AND NOT l.is_deleted) AS liked,
         COALESCE((SELECT json_agg(json_build_object('id', cm.id, 'user_id', cm.author_id, 'body', cm.body, 'created_at', cm.created_at) ORDER BY cm.created_at)
                   FROM post_comments cm WHERE cm.post_id = p.id AND NOT cm.is_deleted), '[]') AS comments
       FROM posts p JOIN users a ON a.id = p.author_id AND NOT a.is_deleted, me
       WHERE NOT p.is_deleted AND p.mode = $2
         AND (p.mode = ANY(me.intentions) OR p.author_id = me.id)
         AND (p.author_id IN (SELECT user_id FROM net)) = $3
         AND ($4::timestamptz IS NULL OR (p.created_at, p.id) < ($4::timestamptz, $5::uuid))
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $6`,
      [uid(c), mode, scope === "in", before?.ts ?? null, before?.id ?? null, limit + 1],
    );
    const items = rows.slice(0, limit);
    const authors = await authorsFor(items.flatMap((p) => [p.user_id, ...p.comments.map((cm: any) => cm.user_id)]));
    return c.json({ items, authors, next: rows.length > limit ? items[items.length - 1]!.cursor : null });
  });

  app.post("/posts", async (c) => {
    const parsed = parseNewPost(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { mode, body: text, tag } = parsed.value;
    const { rows: me } = await q<{ intentions: string[] }>(`SELECT intentions FROM users WHERE id = $1`, [uid(c)]);
    if (!normalizeIntentions(me[0]?.intentions).includes(mode)) return c.json({ error: "Choose this intention in your profile first" }, 403);
    const { rows } = await q(`INSERT INTO posts (mode, author_id, tag, body) VALUES ($1, $2, $3, $4) RETURNING id`, [mode, uid(c), tag, text]);
    return c.json(rows[0]);
  });

  app.delete("/posts/:id", async (c) => {
    await q(`UPDATE posts SET is_deleted = TRUE, deleted_at = now() WHERE id = $1 AND author_id = $2 AND NOT is_deleted`, [c.req.param("id"), uid(c)]);
    return c.json({ ok: true });
  });

  app.post("/posts/:id/like", async (c) => {
    const id = c.req.param("id");
    if (!(await canSeePost(id, uid(c)))) return notFound(c);
    await q(
      `INSERT INTO post_likes (post_id, user_id) VALUES ($1, $2)
       ON CONFLICT (post_id, user_id) DO UPDATE SET is_deleted = NOT post_likes.is_deleted, created_at = now()`,
      [id, uid(c)],
    );
    return c.json({ ok: true });
  });

  app.post("/posts/:id/comments", async (c) => {
    const id = c.req.param("id");
    const parsed = parseComment(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    if (!(await canSeePost(id, uid(c)))) return notFound(c);
    await q(`INSERT INTO post_comments (post_id, author_id, body) VALUES ($1, $2, $3)`, [id, uid(c), parsed.value.body]);
    return c.json({ ok: true });
  });

  // ---------- Spaces ----------
  const spaceColumns = `g.id, COALESCE(g.name, 'Your Space') AS name, g.goal_type AS mode, g.description, g.is_demo`;

  app.get("/spaces", async (c) => {
    const { rows } = await q(
      `SELECT ${spaceColumns},
         (SELECT count(*)::int FROM group_members m2 WHERE m2.group_id = g.id AND ${activeMember("m2")}) AS member_count
       FROM match_groups g JOIN group_members m ON m.group_id = g.id AND m.user_id = $1 AND ${activeMember("m")}
       WHERE NOT g.is_deleted ORDER BY g.goal_type, g.created_at`,
      [uid(c)],
    );
    return c.json(rows);
  });

  app.get("/spaces/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await membership(id, uid(c)))) return notFound(c);
    const [space, members] = await Promise.all([
      q(`SELECT ${spaceColumns} FROM match_groups g WHERE g.id = $1`, [id]),
      q<{ user_id: string }>(`SELECT user_id FROM group_members WHERE group_id = $1 AND ${activeMember()} ORDER BY joined_at`, [id]),
    ]);
    const memberIds = members.rows.map((r) => r.user_id);
    return c.json({ space: space.rows[0], memberIds, authors: await authorsFor(memberIds) });
  });

  /** Leave a Space on your own. The row stays with member_status = 'left', so you're not added back. */
  app.post("/spaces/:id/leave", async (c) => {
    const res = await q(
      `UPDATE group_members SET member_status = 'left', left_at = now() WHERE group_id = $1 AND user_id = $2 AND ${activeMember()}`,
      [c.req.param("id"), uid(c)],
    );
    return res.rowCount ? c.json({ ok: true }) : notFound(c);
  });

  /** Clear the chat history for yourself only. Other members still see every message. */
  app.post("/spaces/:id/clear", async (c) => {
    const res = await q(
      `UPDATE group_members SET cleared_at = now() WHERE group_id = $1 AND user_id = $2 AND ${activeMember()}`,
      [c.req.param("id"), uid(c)],
    );
    return res.rowCount ? c.json({ ok: true }) : notFound(c);
  });

  // ---------- Messenger ----------
  /**
   * GET /spaces/:id/messages            newest page
   * GET /spaces/:id/messages?before=... older page
   * GET /spaces/:id/messages?after=...  messages newer than the cursor. Also re-sends the last
   *                                     5 seconds, so nothing saved a moment late is missed;
   *                                     the app drops the duplicates.
   * Items are oldest first. Only the main chat (no thread replies). Bodies are decrypted here.
   */
  app.get("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    const beforeRaw = c.req.query("before");
    const afterRaw = c.req.query("after");
    const before = beforeRaw ? parseCursor(beforeRaw) : null;
    const after = afterRaw ? parseCursor(afterRaw) : null;
    if ((beforeRaw && (!before || !UUID_RE.test(before.id))) || (afterRaw && !after)) return c.json({ error: "bad cursor" }, 400);
    const limit = parseLimit(c.req.query("limit"), PAGE.messages, PAGE.messagesMax);

    const member = await membership(id, uid(c));
    if (!member?.room_id) return notFound(c);
    const columns = `m.id, m.sender_id, m.sender_type, m.message_type, m.body_encrypted, m.encryption_iv, m.encryption_tag,
                     m.encryption_key_id, m.created_at, ${cursorSql("m")} AS cursor`;
    const visible = `m.room_id = $1 AND NOT m.is_deleted AND m.thread_root_id IS NULL AND ($2::timestamptz IS NULL OR m.created_at > $2)`;

    let rows: any[];
    if (after) {
      ({ rows } = await q(
        `SELECT ${columns} FROM messages m WHERE ${visible} AND m.created_at >= $3::timestamptz - interval '5 seconds'
         ORDER BY m.created_at ASC, m.id ASC LIMIT $4`,
        [member.room_id, member.cleared_at, after.ts, limit + 1],
      ));
    } else {
      ({ rows } = await q(
        `SELECT ${columns} FROM messages m WHERE ${visible}
           AND ($3::timestamptz IS NULL OR (m.created_at, m.id) < ($3::timestamptz, $4::uuid))
         ORDER BY m.created_at DESC, m.id DESC LIMIT $5`,
        [member.room_id, member.cleared_at, before?.ts ?? null, before?.id ?? null, limit + 1],
      ));
    }
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (!after) page.reverse();
    const items = page.map((m) => ({
      id: m.id,
      space_id: id,
      user_id: m.sender_type === "user" ? m.sender_id : null,
      kind: kindOf(m.message_type),
      body: decrypt(cfg.keys, { body: m.body_encrypted, iv: m.encryption_iv, tag: m.encryption_tag, keyId: m.encryption_key_id }, messageAad(member.room_id!, m.id))
        ?? "This message can't be shown.",
      created_at: m.created_at,
      cursor: m.cursor,
    }));
    return c.json({ items, authors: await authorsFor(items.map((m) => m.user_id)), hasMore });
  });

  app.post("/spaces/:id/messages", async (c) => {
    const member = await membership(c.req.param("id"), uid(c));
    if (!member?.room_id) return notFound(c);
    const parsed = parseMessage(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const id = await postMessage(member.room_id, uid(c), parsed.value.kind === "guide" ? "icebreaker" : "text", parsed.value.body);
    return c.json({ id });
  });

  // ---------- Games ----------
  app.get("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    const me = uid(c);
    if (!(await membership(id, me))) return notFound(c);
    const { rows } = await q(
      `SELECT g.id, g.author_id AS user_id, g.type, g.options, g.revealed, g.created_at,
         CASE WHEN g.revealed OR g.author_id = $2 THEN g.lie_index END AS lie_index,
         COALESCE((SELECT json_agg(json_build_object('user_id', v.user_id, 'choice', v.choice))
                   FROM game_votes v WHERE v.game_id = g.id AND NOT v.is_deleted), '[]') AS votes
       FROM games g WHERE g.group_id = $1 AND NOT g.is_deleted ORDER BY g.created_at DESC LIMIT 30`,
      [id, me],
    );
    return c.json({ items: rows, authors: await authorsFor(rows.map((g) => g.user_id)) });
  });

  app.post("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    if (!(await membership(id, uid(c)))) return notFound(c);
    const parsed = parseNewGame(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const g = parsed.value;
    await q(
      `INSERT INTO games (group_id, author_id, type, options, lie_index) VALUES ($1, $2, $3, $4, $5)`,
      [id, uid(c), g.type, g.options, g.type === "two_truths" ? g.lie_index : null],
    );
    return c.json({ ok: true });
  });

  app.post("/games/:id/vote", async (c) => {
    const { rows } = await q<{ group_id: string; author_id: string; options: string[]; type: string; revealed: boolean }>(
      `SELECT group_id, author_id, options, type, revealed FROM games WHERE id = $1 AND NOT is_deleted`,
      [c.req.param("id")],
    );
    const g = rows[0];
    if (!g || !(await membership(g.group_id, uid(c)))) return notFound(c);
    if (g.author_id === uid(c)) return c.json({ error: "You can't vote on your own game" }, 400);
    if (g.type === "two_truths" && g.revealed) return c.json({ error: "The lie is already revealed" }, 400);
    const choice = parseVoteChoice(await body(c), g.options.length);
    if (!choice.ok) return bad(c, choice);
    await q(
      `INSERT INTO game_votes (game_id, user_id, choice) VALUES ($1, $2, $3)
       ON CONFLICT (game_id, user_id) DO UPDATE SET choice = EXCLUDED.choice, is_deleted = FALSE`,
      [c.req.param("id"), uid(c), choice.value],
    );
    return c.json({ ok: true });
  });

  app.post("/games/:id/reveal", async (c) => {
    await q(`UPDATE games SET revealed = TRUE WHERE id = $1 AND author_id = $2`, [c.req.param("id"), uid(c)]);
    return c.json({ ok: true });
  });

  return app;
}
