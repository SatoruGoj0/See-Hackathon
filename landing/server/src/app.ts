import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import {
  cleanText,
  isEmailToken,
  isFeedScope,
  isMode,
  LIMITS,
  normalizeEmail,
  normalizeIntentions,
  PAGE,
  parseComment,
  parseCredentials,
  parseCursor,
  parseLimit,
  parseMatchRequest,
  parseMeetupRsvp,
  parseMessage,
  parseNewGame,
  parseNewMeetup,
  parseNewPassword,
  parseNotificationSettings,
  parseNewPost,
  parseProfilePatch,
  parseRegistration,
  parseTranslate,
  parseVoteChoice,
  type Mode,
  type Result,
} from "../../shared/validation.ts";
import { createChatClient, createMatchingClient } from "./clients.ts";
import { createConcierge, isLikelyEnglishAscii } from "./concierge.ts";
import type { ChatServiceConfig, LlmConfig, RemoteServiceConfig } from "./config.ts";
import { createDb, type EmailTokenPurpose } from "./db.ts";
import { logMailer, resetPasswordMessage, verifyEmailMessage, type Mailer } from "./email.ts";
import { cleanJpeg } from "./avatars.ts";
import { createInternalRoutes, persistSpaceProposals } from "./internal.ts";
import { AttemptLimiter } from "./limiter.ts";
import { hashPassword, verifyPassword } from "./passwords.ts";

export type AppConfig = {
  pool: pg.Pool;
  /** Public URL of the site, e.g. https://see.example.com */
  appUrl: string;
  /** Additional browser origins (e.g. Vercel / Lovable) permitted to call this API. */
  allowedOrigins?: string[];
  google?: { clientId: string; clientSecret: string };
  /** Sends emails (Resend in production). Without it, emails are printed to the log. */
  mailer?: Mailer;
  sessionDays?: number;
  /** Shared secret for Matching Engine VPS and Chat VPS calling /api/internal/*. */
  internalApiKey?: string | null;
  matching?: RemoteServiceConfig;
  chat?: ChatServiceConfig;
  llm?: LlmConfig;
  /** Lets tests replace external HTTP calls (Google OAuth, Matching, Chat, LLM). */
  fetch?: typeof fetch;
};

type Vars = { userId: string };
type C = Context<{ Variables: Vars }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_COOKIE = "see_session";
const STATE_COOKIE = "see_oauth_state";

/** Only a hash of each session token is stored, so a copy of the database can't be used to sign in. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function createApp(cfg: AppConfig) {
  const appUrl = cfg.appUrl.replace(/\/+$/, "");
  const appOrigin = new URL(appUrl).origin;
  const allowedOrigins = new Set([appOrigin, ...(cfg.allowedOrigins ?? [])]);
  const secure = appUrl.startsWith("https://");
  const sessionDays = cfg.sessionDays ?? 30;
  const http = cfg.fetch ?? fetch;
  const mailer = cfg.mailer ?? logMailer;

  // Failed sign-ins: 10 per email and 30 per IP in 15 minutes. Sign-ups: 10 per IP per hour.
  const loginByEmail = new AttemptLimiter(10, 15 * 60_000);
  const loginByIp = new AttemptLimiter(30, 15 * 60_000);
  const signupByIp = new AttemptLimiter(10, 60 * 60_000);
  // Emails: 3 reset links per address and 10 per IP an hour, 3 confirmation resends per user an hour.
  const resetByEmail = new AttemptLimiter(3, 60 * 60_000);
  const resetByIp = new AttemptLimiter(10, 60 * 60_000);
  const verifyResendByUser = new AttemptLimiter(3, 60 * 60_000);
  // Password changes in settings: 10 wrong current passwords per user in 15 minutes.
  const passwordChangeByUser = new AttemptLimiter(10, 15 * 60_000);
  // Profile photos: 20 uploads per user an hour.
  const avatarByUser = new AttemptLimiter(20, 60 * 60_000);
  // Chat translations: 60 requests per user per minute.
  const translateByUser = new AttemptLimiter(60, 60_000);

  const db = createDb(cfg.pool);
  const matching = createMatchingClient(cfg.matching ?? { url: null, apiKey: null, timeoutMs: 5_000 }, http);
  const chat = createChatClient(
    cfg.chat ?? { url: null, wsUrl: null, apiKey: null, timeoutMs: 5_000, proxyMessages: false },
    http,
  );
  const concierge = createConcierge(
    cfg.llm ?? { provider: null, apiKey: null, model: "gpt-4o-mini", baseUrl: null, timeoutMs: 3_200 },
    http,
  );

  const app = new Hono<{ Variables: Vars }>().basePath("/api");

  const bad = (c: C, r: Result<unknown> & { ok: false }) => c.json({ error: r.error }, 400);
  const notFound = (c: C) => c.json({ error: "not found" }, 404);
  const body = (c: C) => c.req.json().catch(() => ({})) as Promise<unknown>;
  const uid = (c: C) => c.get("userId");
  // nginx sets X-Real-IP; the API only listens on the server itself, so the header can be trusted.
  const ipOf = (c: C) => c.req.header("x-real-ip") ?? "local";

  app.onError((error, c) => {
    const code = (error as { code?: string }).code;
    if (code === "23514" && /16 years/.test(error.message)) {
      return c.json({ error: `You need to be at least ${LIMITS.ageMin} to join SEE` }, 400);
    }
    if (code === "23514") return c.json({ error: "Some of the data isn't allowed" }, 400);
    console.error(error);
    return c.json({ error: "Something went wrong" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));

  // Requests are small JSON, except a profile photo upload.
  const tooLarge = (c: C) => c.json({ error: "Request too large" }, 413);
  const jsonLimit = bodyLimit({ maxSize: 64 * 1024, onError: tooLarge });
  const photoLimit = bodyLimit({ maxSize: LIMITS.avatarBytes, onError: (c) => c.json({ error: "The photo is too large" }, 413) });
  app.use("*", (c, next) => (c.req.path === "/api/me/avatar" ? photoLimit(c, next) : jsonLimit(c, next)));

  // CORS + CSRF protection: browser requests from configured app origins get CORS headers;
  // state-changing requests from unknown origins are rejected with 403.
  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    const isAllowedOrigin = !origin || allowedOrigins.has(origin);

    if (origin && isAllowedOrigin) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
      c.header("Access-Control-Allow-Headers", "Content-Type,Authorization,x-internal-key");
      c.header("Vary", "Origin");
    }

    if (c.req.method === "OPTIONS") {
      return isAllowedOrigin ? c.body(null, 204) : c.json({ error: "forbidden" }, 403);
    }

    if (
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      !c.req.path.startsWith("/api/internal/") &&
      !isAllowedOrigin
    ) {
      return c.json({ error: "forbidden" }, 403);
    }

    return next();
  });

  // An id that isn't a valid uuid gets a 404 right away, before it reaches the database.
  app.use("*", async (c, next) => {
    const parts = c.req.path.split("/");
    const i = parts.findIndex((p) => p === "posts" || p === "spaces" || p === "games" || p === "meetups" || p === "users");
    const id = i >= 0 ? parts[i + 1] : undefined;
    if (id && id !== "ai-recommendations" && !UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    return next();
  });

  // ---------- Health & Public Service Config ----------
  app.get("/health", async (c) => {
    await db.ping();
    return c.json({
      ok: true,
      services: {
        matching: { configured: matching.isConfigured },
        chat: { configured: chat.isConfigured },
      },
    });
  });

  app.get("/config", (c) =>
    c.json({
      matchingConfigured: matching.isConfigured,
      chatConfigured: chat.isConfigured,
      chatWsUrl: chat.wsUrl,
    }),
  );

  // ---------- Internal Service-to-Service Routes (Matching VPS & Chat VPS) ----------
  app.route(
    "/internal",
    createInternalRoutes({
      db,
      internalApiKey: cfg.internalApiKey ?? null,
      matching,
      chat,
    }),
  );

  // ---------- Sessions ----------
  async function startSession(c: C, userId: string) {
    const token = randomBytes(32).toString("hex");
    await db.createSession(hashToken(token), userId, sessionDays);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * sessionDays });
  }

  // ---------- Email links ----------
  const LINK_MINUTES: Record<EmailTokenPurpose, number> = { verify_email: 24 * 60, reset_password: 60 };

  async function issueLink(userId: string, email: string, purpose: EmailTokenPurpose) {
    const token = randomBytes(32).toString("hex");
    await db.issueEmailToken({ tokenHash: hashToken(token), userId, email, purpose, minutes: LINK_MINUTES[purpose] });
    return token;
  }

  const useLink = (token: unknown, purpose: EmailTokenPurpose) =>
    isEmailToken(token) ? db.useEmailToken(hashToken(token), purpose) : Promise.resolve(null);

  async function sendVerification(userId: string, email: string) {
    const token = await issueLink(userId, email, "verify_email");
    await mailer(verifyEmailMessage(email, `${appUrl}/verify-email?token=${token}`));
  }

  // ---------- Email and password ----------
  app.post("/auth/register", async (c) => {
    const ip = ipOf(c);
    if (signupByIp.blocked(ip)) return c.json({ error: "Too many sign-ups from here. Try again in an hour." }, 429);
    const parsed = parseRegistration(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { email, password, display_name } = parsed.value;

    const existing = await db.findUserByEmail(email);
    if (existing) {
      return c.json(
        {
          error: existing.google_sub
            ? "This email signs in with Google. Use Continue with Google."
            : "An account with this email already exists. Sign in instead.",
        },
        409,
      );
    }
    signupByIp.fail(ip);
    const userId = await db.createPasswordUser(email, await hashPassword(password), display_name);
    if (!userId) return c.json({ error: "An account with this email already exists. Sign in instead." }, 409);
    await startSession(c, userId);
    // A failed email doesn't block sign-up: the app offers to send the link again.
    await sendVerification(userId, email).catch((e) => console.error("Confirmation email failed", e));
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
    const user = await db.findUserByEmail(email);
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
    const userId = await useLink(token, "verify_email");
    if (!userId) {
      // Opening the link a second time, or an older link after the email was confirmed, is fine.
      if (isEmailToken(token) && (await db.isConfirmedByLink(hashToken(token)))) return c.json({ ok: true });
      return c.json({ error: "This link has expired. Sign in and send a new one." }, 400);
    }
    await db.markEmailVerified(userId);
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
    const user = await db.findUserByEmail(email);
    if (user) {
      const token = await issueLink(user.id, user.email, "reset_password");
      await mailer(resetPasswordMessage(user.email, `${appUrl}/reset-password?token=${token}`)).catch((e) =>
        console.error("Reset email failed", e),
      );
    }
    return c.json({ ok: true });
  });

  /** Sets a new password from an email link. Every other session of the account ends. */
  app.post("/auth/reset-password", async (c) => {
    const input = (await body(c)) as { token?: unknown; password?: unknown };
    const password = parseNewPassword(input.password);
    if (!password.ok) return bad(c, password);
    const userId = await useLink(input.token, "reset_password");
    if (!userId) return c.json({ error: "This link is invalid or has expired. Ask for a new one." }, 400);
    await db.resetPassword(userId, await hashPassword(password.value));
    const me = await db.getUserById(userId);
    if (me?.email) loginByEmail.reset(me.email.toLowerCase());
    await startSession(c, userId);
    return c.json({ onboarded: me?.onboarded ?? false });
  });

  // ---------- Google OAuth ----------
  const NATIVE_APP_SCHEME = "com.getseeapp.see";

  app.get("/auth/google", (c) => {
    if (!cfg.google) return c.json({ error: "Google sign-in is not configured" }, 503);
    const state = randomBytes(16).toString("hex");
    const isNative = c.req.query("native") === "1";
    setCookie(c, STATE_COOKIE, isNative ? `native:${state}` : state, {
      httpOnly: true,
      secure,
      sameSite: "Lax",
      path: "/",
      maxAge: 600,
    });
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
    const code = c.req.query("code");
    const state = c.req.query("state");
    const rawExpected = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/" });
    const isNative = rawExpected?.startsWith("native:") ?? false;
    const expected = isNative ? rawExpected?.slice("native:".length) : rawExpected;
    const fail = () =>
      c.redirect(isNative ? `${NATIVE_APP_SCHEME}://auth/callback?error=1` : `${appUrl}/auth?error=1`);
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
      // Accounts are matched by email, so only an address Google has confirmed is accepted.
      if (!info.sub || !info.email || info.email_verified !== true) return fail();

      const user = await db.upsertGoogleUser({
        googleSub: info.sub,
        email: info.email,
        name: info.name,
        picture: info.picture,
      });
      if (!user) return fail();
      if (isNative) {
        const nativeCode = randomBytes(32).toString("hex");
        await db.createNativeAuthCode(hashToken(`native:${nativeCode}`), user.id);
        c.header("Cache-Control", "no-store");
        return c.redirect(`${NATIVE_APP_SCHEME}://auth/callback?code=${nativeCode}`);
      }
      await startSession(c, user.id);
      return c.redirect(`${appUrl}${user.onboarded ? "/app" : "/onboarding"}`);
    } catch (error) {
      console.error("Google sign-in failed", error);
      return fail();
    }
  });

  app.post("/auth/native/exchange", async (c) => {
    const raw = (await body(c)) as { code?: unknown };
    if (!isEmailToken(raw.code)) {
      return c.json({ error: "Google sign-in expired. Please try again." }, 400);
    }
    const userId = await db.consumeNativeAuthCode(hashToken(`native:${raw.code}`));
    if (!userId) {
      return c.json({ error: "Google sign-in expired. Please try again." }, 400);
    }
    const me = await db.getUserById(userId);
    await startSession(c, userId);
    return c.json({ onboarded: me?.onboarded ?? false });
  });

  app.post("/auth/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await db.deleteSession(hashToken(token));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ---------- Auth guard ----------
  app.use("*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/") || c.req.path.startsWith("/api/internal/")) return next();
    const token = getCookie(c, SESSION_COOKIE);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const userId = await db.getSessionUserId(hashToken(token));
    if (!userId) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", userId);
    return next();
  });

  /**
   * After onboarding or a matching request:
   * 1. Avoids duplicate Spaces when the user is already in a Space and no new waiting peers exist.
   * 2. Places the user into the most compatible open (< 6 member) Space in `(city, mode)` first.
   * 3. Falls back to the Matching Engine VPS and persists any newly formed Spaces (deduplicated).
   */
  async function assignSpacesForUser(
    userId: string,
    opts: { mode?: Mode; minGroupSize?: number; maxGroupSize?: number } = {},
  ) {
    const user = await db.getUserById(userId);
    if (!user) return [];

    const city = user.city || "Tbilisi";
    const normalized = normalizeIntentions(user.intentions);
    const targetModes: Mode[] = opts.mode
      ? [opts.mode]
      : normalized.length
        ? normalized
        : ["friendship"];
    const userInterests = new Set(
      (user.interests ?? []).map((i) => i.trim().toLowerCase()).filter(Boolean),
    );

    const assignedSpaces: any[] = [];
    const modesNeedingEngine: Mode[] = [];

    for (const mode of targetModes) {
      const existingInMode = await db.listUserSpacesInCityMode(userId, city, mode);
      if (existingInMode.length > 0) {
        const currentMemberIds = existingInMode.flatMap((s) => s.memberIds);
        const hasNewPeers = await db.hasUnmatchedUsersInCityMode({
          city,
          mode,
          excludeUserIds: [userId, ...currentMemberIds],
          connectInternationally: user.connect_internationally,
        });
        if (!hasNewPeers) {
          continue;
        }
        modesNeedingEngine.push(mode);
        continue;
      }

      const openCandidates = await db.listOpenSpacesForMatching({ city, mode });
      let best: { space: any; score: number } | null = null;
      for (const cand of openCandidates) {
        if (cand.memberIds.includes(userId) || cand.exitedUserIds.includes(userId)) continue;
        if (cand.memberIds.length >= 6) continue;

        const candInterests = new Set(
          cand.memberInterests.map((i) => i.trim().toLowerCase()).filter(Boolean),
        );
        let shared = 0;
        for (const tag of userInterests) {
          if (candInterests.has(tag)) shared++;
        }

        if (userInterests.size > 0 && candInterests.size > 0 && shared === 0) {
          continue;
        }
        if (!best || shared > best.score) {
          best = { space: cand.space, score: shared };
        }
      }

      if (best) {
        const joined = await db.addMemberToSpace(best.space.id, userId);
        if (joined.added) {
          await chat
            .syncSpace({ id: best.space.id, name: best.space.name, mode: best.space.mode }, [userId])
            .catch((err) => {
              console.warn("Chat syncSpace failed:", err instanceof Error ? err.message : err);
            });
          if (matching.isConfigured) {
            await matching.upsertUser(user, mode, "in_space").catch(() => {});
          }
          assignedSpaces.push(best.space);
          continue;
        }
      }

      modesNeedingEngine.push(mode);
    }

    if (matching.isConfigured && modesNeedingEngine.length > 0) {
      for (const mode of modesNeedingEngine) {
        const res = await matching.requestMatch(user, { ...opts, mode });
        if (!res.ok || !Array.isArray(res.data.spaces) || res.data.spaces.length === 0) {
          continue;
        }
        const persisted = await persistSpaceProposals({ db, chat, matching }, res.data.spaces);
        assignedSpaces.push(...persisted);
      }
    }

    return assignedSpaces;
  }

  // ---------- Profile ----------
  // Another member's public profile: name, photo, introduction, interests. Signed-in members only.
  app.get("/users/:id", async (c) => {
    const profile = await db.getPublicProfile(c.req.param("id"));
    return profile ? c.json(profile) : notFound(c);
  });

  app.get("/me", async (c) => {
    const [me, account] = await Promise.all([db.getUserById(uid(c)), db.getAccountInfo(uid(c))]);
    return me && account ? c.json({ ...me, ...account }) : c.json({ error: "unauthorized" }, 401);
  });

  app.post("/me/verify-email/resend", async (c) => {
    const me = uid(c);
    if (verifyResendByUser.blocked(me)) {
      return c.json({ error: "We've sent a few links already. Check your inbox, or try again in an hour." }, 429);
    }
    const [user, account] = await Promise.all([db.getUserById(me), db.getAccountInfo(me)]);
    if (!user?.email || !account || account.email_verified) return c.json({ ok: true });
    verifyResendByUser.fail(me);
    await sendVerification(me, user.email);
    return c.json({ ok: true });
  });

  // ---------- Profile photo ----------
  /** The body is the JPEG itself (Content-Type: image/jpeg). Metadata is removed before saving. */
  app.post("/me/avatar", async (c) => {
    const me = uid(c);
    if (c.req.header("content-type")?.split(";")[0]?.trim() !== "image/jpeg") {
      return c.json({ error: "Upload a JPEG image" }, 415);
    }
    if (avatarByUser.blocked(me)) return c.json({ error: "Too many uploads. Try again in an hour." }, 429);
    avatarByUser.fail(me);
    const image = cleanJpeg(new Uint8Array(await c.req.arrayBuffer()));
    if (!image) return c.json({ error: "This photo can't be used. Try another one." }, 400);
    return c.json({ avatar_url: await db.setAvatar(me, image) });
  });

  app.delete("/me/avatar", async (c) => {
    await db.removeAvatar(uid(c));
    return c.json({ ok: true });
  });

  /** Photos are visible to signed-in members, like names in feeds and Spaces. */
  app.get("/avatars/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return notFound(c);
    const image = await db.getAvatar(id);
    if (!image) return notFound(c);
    return c.body(new Uint8Array(image), 200, {
      "Content-Type": "image/jpeg",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      // The URL carries a version, so a changed photo gets a new URL.
      "Cache-Control": "private, max-age=31536000, immutable",
    });
  });

  // ---------- Settings ----------
  app.patch("/me/notifications", async (c) => {
    const parsed = parseNotificationSettings(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    await db.updateNotificationSettings(uid(c), parsed.value);
    return c.json({ ok: true });
  });

  /** Unread counts per Space and the latest message, for badges and browser notifications. */
  app.get("/notifications", async (c) => {
    const spaces = await db.getUnreadSummary(uid(c));
    return c.json({ spaces, total: spaces.reduce((n, s) => n + s.unread, 0) });
  });

  const currentSessionHash = (c: C) => hashToken(getCookie(c, SESSION_COOKIE) ?? "");

  /** Change or add a password. With a password already set, the current one is required. */
  app.post("/me/password", async (c) => {
    const me = uid(c);
    const input = (await body(c)) as { current_password?: unknown; password?: unknown };
    const next = parseNewPassword(input.password);
    if (!next.ok) return bad(c, next);
    const existing = await db.getPasswordHash(me);
    if (existing) {
      if (passwordChangeByUser.blocked(me)) return c.json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
      const current = typeof input.current_password === "string" ? input.current_password : "";
      if (!(await verifyPassword(current, existing))) {
        passwordChangeByUser.fail(me);
        return c.json({ error: "Your current password is wrong" }, 400);
      }
      passwordChangeByUser.reset(me);
    }
    await db.changePassword(me, await hashPassword(next.value), currentSessionHash(c));
    return c.json({ ok: true });
  });

  /** Sign out everywhere else (other browsers, phones); this session stays. */
  app.post("/me/sessions/revoke-others", async (c) => {
    return c.json({ ended: await db.signOutOtherSessions(uid(c), currentSessionHash(c)) });
  });

  app.patch("/me", async (c) => {
    const parsed = parseProfilePatch(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    if (parsed.value.onboarded && !parsed.value.birth_date && !(await db.getAccountInfo(uid(c)))?.birth_date) {
      return c.json({ error: "Enter your date of birth" }, 400);
    }
    const { onboarded } = await db.updateUserProfile(uid(c), parsed.value);
    if (onboarded) await assignSpacesForUser(uid(c));
    return c.json({ ok: true });
  });

  // ---------- Matching Queue ----------
  app.post("/matching/request", async (c) => {
    const rawBody = await body(c);
    const parsed = parseMatchRequest(rawBody);
    if (!parsed.ok) return bad(c, parsed);
    const me = await db.getUserById(uid(c));
    if (!me) return c.json({ error: "unauthorized" }, 401);
    if (!normalizeIntentions(me.intentions).includes(parsed.value.mode)) {
      return c.json({ error: "Choose this intention in your profile first" }, 403);
    }
    const rawObj = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? (rawBody as Record<string, unknown>) : {};
    const explicitMinSize = rawObj["min_group_size"] !== undefined ? parsed.value.min_group_size : undefined;
    const request = await db.upsertMatchRequest(uid(c), parsed.value.mode, {
      minGroupSize: explicitMinSize,
      maxGroupSize: parsed.value.max_group_size,
    });
    const matchedSpaces = await assignSpacesForUser(uid(c), {
      mode: parsed.value.mode,
      minGroupSize: explicitMinSize,
      maxGroupSize: parsed.value.max_group_size,
    });
    return c.json({
      ok: true,
      request,
      matchedSpaces,
      queued: matchedSpaces.length === 0,
      matchingConfigured: matching.isConfigured,
    });
  });

  // ---------- Feeds ----------
  app.get("/posts", async (c) => {
    const mode = c.req.query("mode");
    const scope = c.req.query("scope") ?? "in";
    if (!isMode(mode) || !isFeedScope(scope)) return c.json({ error: "bad mode or scope" }, 400);
    const limit = parseLimit(c.req.query("limit"), PAGE.posts, PAGE.postsMax);
    const before = c.req.query("before") ? parseCursor(c.req.query("before")) : null;
    if (c.req.query("before") && (!before || !UUID_RE.test(before.id))) return c.json({ error: "bad cursor" }, 400);

    return c.json(await db.listPosts({ userId: uid(c), mode, scope, before, limit }));
  });

  app.post("/posts", async (c) => {
    const parsed = parseNewPost(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const res = await db.createPost(uid(c), parsed.value);
    if (!res.ok) return c.json({ error: res.error }, 403);
    return c.json({ id: res.id });
  });

  app.delete("/posts/:id", async (c) => {
    await db.deletePost(c.req.param("id"), uid(c));
    return c.json({ ok: true });
  });

  app.post("/posts/:id/like", async (c) => {
    const id = c.req.param("id");
    if (!(await db.canSeePost(id, uid(c)))) return notFound(c);
    await db.togglePostLike(id, uid(c));
    return c.json({ ok: true });
  });

  app.post("/posts/:id/comments", async (c) => {
    const id = c.req.param("id");
    const parsed = parseComment(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    if (!(await db.canSeePost(id, uid(c)))) return notFound(c);
    await db.createComment(id, uid(c), parsed.value.body);
    return c.json({ ok: true });
  });

  // ---------- Spaces ----------
  app.get("/spaces", async (c) => {
    return c.json(await db.listUserSpaces(uid(c)));
  });

  app.get("/spaces/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    const data = await db.getSpaceWithMembers(id);
    if (!data) return notFound(c);

    const existingPartners = Array.isArray(data.space.recommended_partners) ? data.space.recommended_partners : [];
    if (existingPartners.length === 0 && matching.isConfigured && data.space.kind !== "meetup") {
      const detail = await matching.getSpaceDetail(id);
      if (detail?.recommended_partners?.length) {
        data.space.recommended_partners = detail.recommended_partners;
      } else {
        const partners = await matching.getPartners(data.space.city ?? "Tbilisi");
        data.space.recommended_partners = partners.filter((p) => p.supported_intentions?.includes(data.space.mode));
      }
    }
    return c.json(data);
  });

  /** Leave a Space on your own. You are not put back automatically. */
  app.post("/spaces/:id/leave", async (c) => {
    const id = c.req.param("id");
    const kind = await db.getSpaceKind(id);
    const left = await db.removeMemberFromSpace(id, uid(c));
    if (!left) return notFound(c);
    await Promise.allSettled([
      // Meetup chats aren't the matching engine's groups.
      kind === "group" ? matching.notifySpaceLeft(id, uid(c)) : Promise.resolve(),
      chat.notifyMemberLeft(id, uid(c)),
    ]);
    return c.json({ ok: true });
  });

  /** Clear the chat history for yourself only. Other members still see every message. */
  app.post("/spaces/:id/clear", async (c) => {
    const cleared = await db.clearSpaceChatForUser(c.req.param("id"), uid(c));
    return cleared ? c.json({ ok: true }) : notFound(c);
  });

  // ---------- Messenger ----------
  app.get("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    const me = uid(c);
    const beforeRaw = c.req.query("before");
    const afterRaw = c.req.query("after");
    const before = beforeRaw ? parseCursor(beforeRaw) : null;
    const after = afterRaw ? parseCursor(afterRaw) : null;
    if ((beforeRaw && (!before || !UUID_RE.test(before.id))) || (afterRaw && !after)) {
      return c.json({ error: "bad cursor" }, 400);
    }
    const limit = parseLimit(c.req.query("limit"), PAGE.messages, PAGE.messagesMax);

    if (chat.isConfigured && chat.proxyMessages) {
      if (!(await db.isSpaceMember(id, me))) return notFound(c);
      const remote = await chat.fetchMessages(id, { userId: me, before: beforeRaw, after: afterRaw, limit });
      if (remote?.ok) return c.json(remote.data);
    }

    const page = await db.getSpaceMessages({ spaceId: id, userId: me, before, after, limit });
    if (!page) return notFound(c);
    // Loading the newest messages (or checking for new ones) means the chat is open: it's read.
    if (!before) await db.markSpaceRead(id, me);
    return c.json(page);
  });

  app.post("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    const parsed = parseMessage(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const message = await db.createMessage({
      spaceId: id,
      userId: uid(c),
      kind: parsed.value.kind,
      body: parsed.value.body,
    });
    if (chat.isConfigured) {
      await chat.publishMessage(id, message).catch(() => {});
    }
    return c.json({ id: message.id });
  });

  // ---------- Games ----------
  app.get("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    const me = uid(c);
    if (!(await db.isSpaceMember(id, me))) return notFound(c);
    return c.json(await db.listSpaceGames(id, me));
  });

  app.post("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    const parsed = parseNewGame(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const g = parsed.value;
    await db.createGame({
      spaceId: id,
      userId: uid(c),
      type: g.type,
      options: g.options,
      lieIndex: g.type === "two_truths" ? g.lie_index : null,
    });
    return c.json({ ok: true });
  });

  app.post("/games/:id/vote", async (c) => {
    const g = await db.getGameById(c.req.param("id"));
    if (!g || !(await db.isSpaceMember(g.space_id, uid(c)))) return notFound(c);
    if (g.user_id === uid(c)) return c.json({ error: "You can't vote on your own game" }, 400);
    if (g.type === "two_truths" && g.revealed) return c.json({ error: "The lie is already revealed" }, 400);
    const choice = parseVoteChoice(await body(c), g.options.length);
    if (!choice.ok) return bad(c, choice);
    await db.castGameVote(c.req.param("id"), uid(c), choice.value);
    return c.json({ ok: true });
  });

  app.post("/games/:id/reveal", async (c) => {
    await db.revealGame(c.req.param("id"), uid(c));
    return c.json({ ok: true });
  });

  // ---------- SEE Guide AI Concierge ----------
  app.post("/translate", async (c) => {
    const me = uid(c);
    if (translateByUser.blocked(me)) {
      return c.json({ error: "Too many translation requests. Try again in a moment." }, 429);
    }
    translateByUser.fail(me);

    const parsed = parseTranslate(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { text, targetLang } = parsed.value;

    if (targetLang === "en" && isLikelyEnglishAscii(text)) {
      return c.json({
        translatedText: text,
        sourceLang: "en",
        alreadyInTargetLang: true,
        cached: false,
      });
    }

    const textHash = createHash("sha256").update(text).digest("hex");
    const cached = await db.getCachedTranslation(textHash, targetLang);
    if (cached) {
      const sourceLang = cached.source_lang ?? "unknown";
      return c.json({
        translatedText: cached.translated_text,
        sourceLang,
        alreadyInTargetLang: sourceLang === targetLang,
        cached: true,
      });
    }

    try {
      const result = await concierge.translateText({ text, targetLang });
      await db.saveCachedTranslation({
        textHash,
        targetLang,
        sourceLang: result.sourceLang,
        translatedText: result.translatedText,
      });
      return c.json({
        translatedText: result.translatedText,
        sourceLang: result.sourceLang,
        alreadyInTargetLang: result.alreadyInTargetLang,
        cached: false,
      });
    } catch (err) {
      console.warn("Translation failed:", err instanceof Error ? err.message : err);
      return c.json({ error: "Translation service temporarily unavailable" }, 503);
    }
  });
  app.post("/spaces/:id/ai-meetup-suggestions", async (c) => {
    const spaceId = c.req.param("id");
    if (!(await db.isSpaceMember(spaceId, uid(c)))) return notFound(c);
    const spaceData = await db.getSpaceWithMembers(spaceId);
    if (!spaceData) return notFound(c);

    const city = spaceData.space.city ?? "Tbilisi";
    const [spaceDetail, cityPartners, tbilisiEvents, members] = await Promise.all([
      matching.getSpaceDetail(spaceData.space.external_room_id || spaceId).catch(() => null),
      matching.getPartners(city).catch(() => []),
      db.listTbilisiEvents({ city }),
      db.getUsersByIds(spaceData.memberIds),
    ]);

    const b = (await body(c)) as { post_to_chat?: unknown; exclude?: unknown };
    const exclude = Array.isArray(b?.exclude)
      ? b.exclude.filter((k): k is string => typeof k === "string" && k.length <= 120).slice(0, 50)
      : [];
    const result = await concierge.suggestSpaceMeetups({
      space: spaceData.space,
      spaceDetail,
      cityPartners,
      tbilisiEvents,
      members,
      exclude,
    });

    let postedMessageId: string | null = null;
    if (b?.post_to_chat === true && result.suggestions[0]) {
      const top = result.suggestions[0];
      const msg = await db.createMessage({
        spaceId,
        userId: null,
        kind: "guide",
        body: `SEE Guide idea: ${top.title} at ${top.venue_name} (${top.district}). ${top.why_it_fits}`,
      });
      postedMessageId = msg.id;
      if (chat.isConfigured) {
        void chat.publishMessage(spaceId, msg).catch(() => {});
      }
    }

    return c.json({ ...result, posted_message_id: postedMessageId });
  });

  app.get("/meetups/ai-recommendations", async (c) => {
    const me = await db.getUserById(uid(c));
    if (!me) return c.json({ error: "unauthorized" }, 401);
    const intentionRaw = c.req.query("intention");
    if (intentionRaw && !isMode(intentionRaw)) return c.json({ error: "bad intention" }, 400);
    const city = cleanText(c.req.query("city"), LIMITS.city) || "Tbilisi";

    const [feedMeetups, tbilisiEvents] = await Promise.all([
      db.listMeetups({
        userId: uid(c),
        scope: "feed",
        intention: intentionRaw && isMode(intentionRaw) ? intentionRaw : null,
        city,
      }),
      db.listTbilisiEvents({
        intention: intentionRaw && isMode(intentionRaw) ? intentionRaw : null,
        city,
      }),
    ]);

    const items = concierge.recommendForUser({
      user: me,
      intentionFilter: intentionRaw && isMode(intentionRaw) ? intentionRaw : null,
      openMeetups: feedMeetups.items,
      tbilisiEvents,
    });

    return c.json({ items });
  });

  // ---------- Partners & Meetups ----------
  app.get("/partners", async (c) => {
    const city = cleanText(c.req.query("city"), LIMITS.city) || "Tbilisi";
    const intentionRaw = c.req.query("intention");
    if (intentionRaw && !isMode(intentionRaw)) return c.json({ error: "bad intention" }, 400);
    const intention = intentionRaw && isMode(intentionRaw) ? intentionRaw : null;
    const all = await matching.getPartners(city);
    const items = intention ? all.filter((p) => p.supported_intentions?.includes(intention)) : all;
    return c.json({ items });
  });

  function sendMeetupFeedbackAsync(userId: string, spaceId: string | null, eventType: "meetup_rsvp" | "partner_checkin", partnerId: string | null) {
    if (!spaceId || !matching.isConfigured) return;
    void matching
      .sendFeedback({
        user_id: userId,
        space_id: spaceId,
        event_type: eventType,
        rating_note: partnerId ? `partner:${partnerId}` : null,
      })
      .catch((err) => {
        console.warn(`Matching feedback (${eventType}) failed:`, err instanceof Error ? err.message : err);
      });
  }

  /** Tells the Chat VPS who is in a meetup's chat after an RSVP changes. */
  async function syncMeetupChat(chatSpaceId: string | null, userId: string, going: boolean) {
    if (!chatSpaceId || !chat.isConfigured) return;
    try {
      if (!going) return void (await chat.notifyMemberLeft(chatSpaceId, userId));
      const data = await db.getSpaceWithMembers(chatSpaceId);
      if (data) await chat.syncSpace({ id: data.space.id, name: data.space.name, mode: data.space.mode }, data.memberIds);
    } catch (err) {
      console.warn("Chat sync for meetup failed:", err instanceof Error ? err.message : err);
    }
  }

  app.get("/meetups", async (c) => {
    const spaceId = c.req.query("spaceId")?.trim() || null;
    const scopeRaw = c.req.query("scope");
    const scope: "feed" | "space" =
      scopeRaw === "space" || (scopeRaw === undefined && spaceId !== null) ? "space" : "feed";
    if (scopeRaw && scopeRaw !== "feed" && scopeRaw !== "space") {
      return c.json({ error: "bad scope" }, 400);
    }

    const intentionRaw = c.req.query("intention");
    if (intentionRaw && !isMode(intentionRaw)) return c.json({ error: "bad intention" }, 400);
    const city = cleanText(c.req.query("city"), LIMITS.city) || null;

    if (scope === "space") {
      if (!spaceId || !UUID_RE.test(spaceId)) return notFound(c);
      if (!(await db.isSpaceMember(spaceId, uid(c)))) return notFound(c);
    }

    return c.json(
      await db.listMeetups({
        userId: uid(c),
        scope,
        spaceId,
        intention: intentionRaw && isMode(intentionRaw) ? intentionRaw : null,
        city,
      }),
    );
  });

  app.post("/meetups", async (c) => {
    const raw = await body(c);
    const parsed = parseNewMeetup(raw);
    if (!parsed.ok) return bad(c, parsed);

    let intention = parsed.value.intention;
    if (parsed.value.space_id) {
      if (!(await db.isSpaceMember(parsed.value.space_id, uid(c)))) return notFound(c);
      const spaceData = await db.getSpaceWithMembers(parsed.value.space_id);
      if (!spaceData) return notFound(c);
      const rawObj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      if (rawObj["intention"] === undefined) intention = spaceData.space.mode;
    }

    const { meetup, chatMessage, chatSpace } = await db.createMeetup({
      spaceId: parsed.value.space_id,
      creatorId: uid(c),
      title: parsed.value.title,
      description: parsed.value.description,
      intention,
      city: parsed.value.city,
      district: parsed.value.district,
      partnerId: parsed.value.partner_id,
      venueName: parsed.value.venue_name,
      venueAddress: parsed.value.venue_address,
      latitude: parsed.value.latitude,
      longitude: parsed.value.longitude,
      startsAt: parsed.value.starts_at,
      maxSeats: parsed.value.max_seats,
    });

    if (parsed.value.space_id && chatMessage && chat.isConfigured) {
      void chat.publishMessage(parsed.value.space_id, chatMessage).catch(() => {});
    }
    if (chatSpace && chat.isConfigured) void chat.syncSpace(chatSpace, [uid(c)]).catch(() => {});

    return c.json({ meetup, message: chatMessage }, 201);
  });

  app.get("/spaces/:id/meetups", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    return c.json(await db.listMeetups({ userId: uid(c), scope: "space", spaceId: id }));
  });

  app.post("/spaces/:id/meetups", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    const spaceData = await db.getSpaceWithMembers(id);
    if (!spaceData) return notFound(c);

    const raw = await body(c);
    const rawObj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const parsed = parseNewMeetup({
      ...rawObj,
      space_id: id,
      intention: rawObj["intention"] ?? spaceData.space.mode,
    });
    if (!parsed.ok) return bad(c, parsed);

    const { meetup, chatMessage } = await db.createMeetup({
      spaceId: id,
      creatorId: uid(c),
      title: parsed.value.title,
      description: parsed.value.description,
      intention: parsed.value.intention,
      city: parsed.value.city,
      district: parsed.value.district,
      partnerId: parsed.value.partner_id,
      venueName: parsed.value.venue_name,
      venueAddress: parsed.value.venue_address,
      latitude: parsed.value.latitude,
      longitude: parsed.value.longitude,
      startsAt: parsed.value.starts_at,
      maxSeats: parsed.value.max_seats,
    });

    if (chatMessage && chat.isConfigured) {
      void chat.publishMessage(id, chatMessage).catch(() => {});
    }

    return c.json({ meetup, message: chatMessage }, 201);
  });

  app.post("/meetups/:id/rsvp", async (c) => {
    const meetup = await db.getMeetupById(c.req.param("id"));
    if (!meetup || (meetup.space_id && !(await db.isSpaceMember(meetup.space_id, uid(c))))) return notFound(c);
    const parsed = parseMeetupRsvp(await body(c));
    if (!parsed.ok) return bad(c, parsed);

    const result = await db.rsvpMeetup(meetup.id, uid(c), parsed.value);
    if (!result.ok) {
      if (result.reason === "not_found") return notFound(c);
      if (result.reason === "full") return c.json({ error: "This meetup is full" }, 409);
      return c.json({ error: "This meetup is no longer active" }, 400);
    }

    if (parsed.value === "going") {
      sendMeetupFeedbackAsync(uid(c), meetup.matching_space_id || meetup.space_id, "meetup_rsvp", meetup.partner_id);
    }
    void syncMeetupChat(result.meetup?.chat_space_id ?? null, uid(c), parsed.value === "going");

    return c.json({ ok: true, meetup: result.meetup });
  });

  app.post("/meetups/:id/checkin", async (c) => {
    const meetup = await db.getMeetupById(c.req.param("id"));
    if (!meetup || (meetup.space_id && !(await db.isSpaceMember(meetup.space_id, uid(c))))) return notFound(c);

    const result = await db.checkinMeetup(meetup.id, uid(c));
    if (!result.ok) {
      if (result.reason === "not_found") return notFound(c);
      if (result.reason === "full") return c.json({ error: "This meetup is full" }, 409);
      return c.json({ error: "This meetup is no longer active" }, 400);
    }

    sendMeetupFeedbackAsync(uid(c), meetup.space_id, "partner_checkin", meetup.partner_id);
    void syncMeetupChat(result.meetup?.chat_space_id ?? null, uid(c), true);

    return c.json({ ok: true, meetup: result.meetup });
  });

  return app;
}
