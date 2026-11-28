import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import {
  cleanText,
  isFeedScope,
  isMode,
  LIMITS,
  normalizeIntentions,
  PAGE,
  parseComment,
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
  type Result,
} from "../../shared/validation.ts";
import { createChatClient, createMatchingClient } from "./clients.ts";
import type { ChatServiceConfig, RemoteServiceConfig } from "./config.ts";
import { createDb } from "./db.ts";
import { createInternalRoutes } from "./internal.ts";

export type AppConfig = {
  pool: pg.Pool;
  /** Public URL of the site, e.g. https://see.example.com */
  appUrl: string;
  /** Additional browser origins (e.g. Vercel / Lovable) permitted to call this API. */
  allowedOrigins?: string[];
  google?: { clientId: string; clientSecret: string };
  sessionDays?: number;
  /** Shared secret for Matching Engine VPS and Chat VPS calling /api/internal/*. */
  internalApiKey?: string | null;
  matching?: RemoteServiceConfig;
  chat?: ChatServiceConfig;
  /** Lets tests replace external HTTP calls (Google OAuth, Matching, Chat). */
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

  const db = createDb(cfg.pool);
  const matching = createMatchingClient(cfg.matching ?? { url: null, apiKey: null, timeoutMs: 5_000 }, http);
  const chat = createChatClient(
    cfg.chat ?? { url: null, wsUrl: null, apiKey: null, timeoutMs: 5_000, proxyMessages: false },
    http,
  );

  const app = new Hono<{ Variables: Vars }>().basePath("/api");

  const bad = (c: C, r: Result<unknown> & { ok: false }) => c.json({ error: r.error }, 400);
  const notFound = (c: C) => c.json({ error: "not found" }, 404);
  const body = (c: C) => c.req.json().catch(() => ({})) as Promise<unknown>;
  const uid = (c: C) => c.get("userId");

  app.onError((error, c) => {
    console.error(error);
    return c.json({ error: "Something went wrong" }, 500);
  });
  app.notFound((c) => c.json({ error: "not found" }, 404));

  app.use("*", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }));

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
    const i = parts.findIndex((p) => p === "posts" || p === "spaces" || p === "games" || p === "meetups");
    const id = i >= 0 ? parts[i + 1] : undefined;
    if (id && !UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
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

  // ---------- Google OAuth ----------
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
      const info = (await infoRes.json()) as { sub?: string; email?: string; name?: string; picture?: string };
      if (!info.sub) return fail();

      const user = await db.upsertGoogleUser({
        googleSub: info.sub,
        email: info.email,
        name: info.name,
        picture: info.picture,
      });
      const token = randomBytes(32).toString("hex");
      await db.createSession(hashToken(token), user.id, sessionDays);
      setCookie(c, SESSION_COOKIE, token, {
        httpOnly: true,
        secure,
        sameSite: "Lax",
        path: "/",
        maxAge: 60 * 60 * 24 * sessionDays,
      });
      return c.redirect(`${appUrl}${user.onboarded ? "/app" : "/onboarding"}`);
    } catch (error) {
      console.error("Google sign-in failed", error);
      return fail();
    }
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
   * Assigns Spaces after onboarding or profile updates:
   * calls the external Matching Engine VPS when configured, and falls back to local demo Space
   * assignment if no external engine is configured or no match is returned yet.
   */
  async function assignSpacesForUser(userId: string) {
    if (matching.isConfigured) {
      const user = await db.getUserById(userId);
      if (user) {
        const res = await matching.requestMatch(user);
        if (res.ok && Array.isArray(res.data.spaces) && res.data.spaces.length > 0) {
          for (const proposal of res.data.spaces) {
            if (!proposal.name || !isMode(proposal.mode) || !Array.isArray(proposal.memberIds)) continue;
            const created = await db.createSpace({
              name: cleanText(proposal.name, 120) || "SEE Space",
              mode: proposal.mode,
              description: cleanText(proposal.description, 500),
              memberIds: proposal.memberIds,
              matchScore: proposal.matchScore ?? null,
              matchReasons: proposal.matchReasons ?? [],
              welcomeMessage: proposal.welcomeMessage ?? null,
            });
            await chat
              .syncSpace({ id: created.space.id, name: created.space.name, mode: created.space.mode }, created.addedMemberIds)
              .catch(() => {});
          }
          return;
        }
        // If the external engine already matched existing Spaces in the shared DB, keep them;
        // otherwise fall back to demo Spaces so newly onboarded users aren't stranded.
        const current = await db.listUserSpaces(userId);
        if (current.length > 0) return;
      }
    }
    await db.assignDemoSpaces(userId);
  }

  // ---------- Profile ----------
  app.get("/me", async (c) => {
    const me = await db.getUserById(uid(c));
    return me ? c.json(me) : c.json({ error: "unauthorized" }, 401);
  });

  app.patch("/me", async (c) => {
    const parsed = parseProfilePatch(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { onboarded } = await db.updateUserProfile(uid(c), parsed.value);
    if (onboarded) await assignSpacesForUser(uid(c));
    return c.json({ ok: true });
  });

  // ---------- Matching Queue ----------
  app.post("/matching/request", async (c) => {
    const parsed = parseMatchRequest(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const me = await db.getUserById(uid(c));
    if (!me) return c.json({ error: "unauthorized" }, 401);
    if (!normalizeIntentions(me.intentions).includes(parsed.value.mode)) {
      return c.json({ error: "Choose this intention in your profile first" }, 403);
    }
    const request = await db.upsertMatchRequest(uid(c), parsed.value.mode, {
      minGroupSize: parsed.value.min_group_size,
      maxGroupSize: parsed.value.max_group_size,
    });
    if (matching.isConfigured) {
      await matching.requestMatch(me, { mode: parsed.value.mode }).catch(() => {});
    }
    return c.json({ ok: true, request, matchingConfigured: matching.isConfigured });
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
    return data ? c.json(data) : notFound(c);
  });

  /** Leave a Space on your own. You are not put back automatically. */
  app.post("/spaces/:id/leave", async (c) => {
    const id = c.req.param("id");
    const left = await db.removeMemberFromSpace(id, uid(c));
    if (!left) return notFound(c);
    await Promise.allSettled([
      matching.notifySpaceLeft(id, uid(c)),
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
    return page ? c.json(page) : notFound(c);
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

  // ---------- Meetups ----------
  app.get("/spaces/:id/meetups", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    return c.json(await db.listSpaceMeetups(id));
  });

  app.post("/spaces/:id/meetups", async (c) => {
    const id = c.req.param("id");
    if (!(await db.isSpaceMember(id, uid(c)))) return notFound(c);
    const parsed = parseNewMeetup(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const meetup = await db.createMeetup({
      spaceId: id,
      creatorId: uid(c),
      title: parsed.value.title,
      locationName: parsed.value.location_name,
      address: parsed.value.address,
      scheduledAt: parsed.value.scheduled_at,
    });
    return c.json({ meetup }, 201);
  });

  app.post("/meetups/:id/rsvp", async (c) => {
    const meetup = await db.getMeetupById(c.req.param("id"));
    if (!meetup || !(await db.isSpaceMember(meetup.space_id, uid(c)))) return notFound(c);
    const parsed = parseMeetupRsvp(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    await db.rsvpMeetup(meetup.id, uid(c), parsed.value);
    return c.json({ ok: true });
  });

  return app;
}
