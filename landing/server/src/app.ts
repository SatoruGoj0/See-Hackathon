import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import {
  cleanText,
  internationalOptIn,
  isFeedScope,
  isMode,
  LIMITS,
  normalizeCity,
  normalizeInterests,
  normalizeIntentions,
  PAGE,
  parseComment,
  parseCursor,
  parseLimit,
  parseMessage,
  parseNewGame,
  parseNewPost,
  parseProfilePatch,
  parseVoteChoice,
  type Result,
} from "../../shared/validation.ts";

export type AppConfig = {
  pool: pg.Pool;
  /** Public URL of the site, e.g. https://see.example.com */
  appUrl: string;
  google?: { clientId: string; clientSecret: string };
  sessionDays?: number;
  /** Lets tests replace calls to Google. */
  fetch?: typeof fetch;
};

type Vars = { userId: string };
type C = Context<{ Variables: Vars }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_COOKIE = "see_session";
const STATE_COOKIE = "see_oauth_state";

/** Only a hash of each session token is stored, so a copy of the database can't be used to sign in. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** SQL for a row's page cursor (see parseCursor in shared/validation.ts). */
const cursorSql = (alias: string) =>
  `to_char(${alias}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '~' || ${alias}.id`;

type AuthorRow = { id: string; name: string; initials: string | null; avatar_url: string | null; hue: number; is_persona: boolean };

export function createApp(cfg: AppConfig) {
  const appUrl = cfg.appUrl.replace(/\/+$/, "");
  const appOrigin = new URL(appUrl).origin;
  const secure = appUrl.startsWith("https://");
  const sessionDays = cfg.sessionDays ?? 30;
  const http = cfg.fetch ?? fetch;
  const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => cfg.pool.query<T>(text, params);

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

      const { rows } = await q<{ id: string; onboarded: boolean }>(
        `INSERT INTO users (google_sub, email, display_name, avatar_url) VALUES ($1,$2,$3,$4)
         ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email, avatar_url = EXCLUDED.avatar_url
         RETURNING id, onboarded`,
        [info.sub, info.email ?? null, cleanText(info.name, LIMITS.displayName) || info.email?.split("@")[0] || "SEE member", info.picture ?? null],
      );
      const user = rows[0]!;
      const token = randomBytes(32).toString("hex");
      await q(`DELETE FROM sessions WHERE expires_at < now()`);
      await q(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + make_interval(days => $3))`, [hashToken(token), user.id, sessionDays]);
      setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: 60 * 60 * 24 * sessionDays });
      return c.redirect(`${appUrl}${user.onboarded ? "/app" : "/onboarding"}`);
    } catch (error) {
      console.error("Google sign-in failed", error);
      return fail();
    }
  });

  app.post("/auth/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await q(`DELETE FROM sessions WHERE token = $1`, [hashToken(token)]);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ---------- Auth guard ----------
  app.use("*", async (c, next) => {
    if (c.req.path.startsWith("/api/auth/")) return next();
    const token = getCookie(c, SESSION_COOKIE);
    if (!token) return c.json({ error: "unauthorized" }, 401);
    const { rows } = await q<{ user_id: string }>(`SELECT user_id FROM sessions WHERE token = $1 AND expires_at > now()`, [hashToken(token)]);
    if (!rows[0]) return c.json({ error: "unauthorized" }, 401);
    c.set("userId", rows[0].user_id);
    return next();
  });

  // ---------- Helpers ----------
  async function isMember(spaceId: string, userId: string) {
    const { rowCount } = await q(`SELECT 1 FROM space_members WHERE space_id = $1 AND user_id = $2`, [spaceId, userId]);
    return (rowCount ?? 0) > 0;
  }

  /** A post is in the user's feeds when its mode is one of their intentions, or they wrote it. */
  async function canSeePost(postId: string, userId: string) {
    const { rowCount } = await q(
      `SELECT 1 FROM posts p JOIN users u ON u.id = $2 WHERE p.id = $1 AND (p.mode = ANY(u.intentions) OR p.user_id = u.id)`,
      [postId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Name and avatar for the people and demo personas referenced by a response. */
  async function authorsFor(userIds: Iterable<string | null>, personaIds: Iterable<string | null>): Promise<AuthorRow[]> {
    const users = [...new Set([...userIds].filter((x): x is string => !!x))];
    const personas = [...new Set([...personaIds].filter((x): x is string => !!x))];
    const [u, p] = await Promise.all([
      users.length ? q(`SELECT id, display_name, avatar_url FROM users WHERE id = ANY($1::uuid[])`, [users]) : { rows: [] },
      personas.length ? q(`SELECT id, name, initials, hue FROM demo_personas WHERE id = ANY($1::uuid[])`, [personas]) : { rows: [] },
    ]);
    return [
      ...p.rows.map((r: any) => ({ id: r.id, name: r.name, initials: r.initials, avatar_url: null, hue: r.hue, is_persona: true })),
      ...u.rows.map((r: any) => ({ id: r.id, name: r.display_name || "SEE member", initials: null, avatar_url: r.avatar_url, hue: 30, is_persona: false })),
    ];
  }

  /**
   * Puts the user into the demo Spaces that match their intentions, skipping Spaces they left.
   * A separate matching service will take this over.
   * On joining a Space, the user's intro (if they wrote one) is posted as their first message there.
   * Dropping an intention doesn't remove anyone from a Space; people leave on their own.
   */
  async function assignSpaces(userId: string) {
    const { rows: joined } = await q<{ space_id: string }>(
      `WITH ins AS (
         INSERT INTO space_members (space_id, user_id)
         SELECT s.id, u.id FROM spaces s JOIN users u ON u.id = $1
         WHERE s.is_demo AND s.mode = ANY(u.intentions)
           AND NOT EXISTS (SELECT 1 FROM space_exits e WHERE e.space_id = s.id AND e.user_id = u.id)
         ON CONFLICT DO NOTHING RETURNING space_id)
       SELECT space_id FROM ins`,
      [userId],
    );
    if (!joined.length) return;
    const { rows } = await q<{ bio: string | null }>(`SELECT bio FROM users WHERE id = $1`, [userId]);
    const intro = rows[0]?.bio?.trim();
    if (!intro) return;
    for (const j of joined) {
      await q(`INSERT INTO messages (space_id, user_id, kind, body) VALUES ($1,$2,'intro',$3)`, [j.space_id, userId, intro.slice(0, LIMITS.message)]);
    }
  }

  // ---------- Profile ----------
  app.get("/me", async (c) => {
    const { rows } = await q(
      `SELECT id, email, display_name, avatar_url, bio, age, is_student, university, intentions, interests,
              city, connect_internationally, onboarded, space_tour_done
       FROM users WHERE id = $1`,
      [uid(c)],
    );
    const me = rows[0];
    if (!me) return c.json({ error: "unauthorized" }, 401);
    return c.json({
      ...me,
      intentions: normalizeIntentions(me.intentions),
      interests: normalizeInterests(me.interests),
      city: normalizeCity(me.city),
      connect_internationally: internationalOptIn(me.connect_internationally),
    });
  });

  app.patch("/me", async (c) => {
    const parsed = parseProfilePatch(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const entries = Object.entries(parsed.value);
    if (entries.length) {
      // Column names come from parseProfilePatch's fixed list, never straight from the request.
      const sets = entries.map(([col], i) => `${col} = $${i + 1}`);
      await q(`UPDATE users SET ${sets.join(", ")} WHERE id = $${entries.length + 1}`, [...entries.map(([, v]) => v), uid(c)]);
    }
    const { rows } = await q<{ onboarded: boolean }>(`SELECT onboarded FROM users WHERE id = $1`, [uid(c)]);
    if (rows[0]?.onboarded) await assignSpaces(uid(c));
    return c.json({ ok: true });
  });

  // ---------- Feeds ----------
  /**
   * GET /posts?mode=friendship&scope=in&before=<cursor>&limit=20
   * scope "in": posts by people and personas in the user's Spaces (and the user); "out": everyone else.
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
       my_spaces AS (SELECT space_id FROM space_members WHERE user_id = $1),
       net_users AS (SELECT user_id FROM space_members WHERE space_id IN (SELECT space_id FROM my_spaces) UNION SELECT $1::uuid),
       net_personas AS (SELECT DISTINCT unnest(persona_ids) AS pid FROM spaces WHERE id IN (SELECT space_id FROM my_spaces))
       SELECT p.id, p.mode, p.user_id, p.persona_id, p.tag, p.body, p.created_at, ${cursorSql("p")} AS cursor,
         COALESCE((SELECT json_agg(l.user_id) FROM post_likes l WHERE l.post_id = p.id), '[]') AS likes,
         COALESCE((SELECT json_agg(json_build_object('id', cm.id, 'user_id', cm.user_id, 'persona_id', cm.persona_id, 'body', cm.body, 'created_at', cm.created_at) ORDER BY cm.created_at)
                   FROM comments cm WHERE cm.post_id = p.id), '[]') AS comments
       FROM posts p, me
       WHERE p.mode = $2
         AND (p.mode = ANY(me.intentions) OR p.user_id = me.id)
         AND (COALESCE(p.user_id IN (SELECT user_id FROM net_users), false)
              OR COALESCE(p.persona_id IN (SELECT pid FROM net_personas), false)) = $3
         AND ($4::timestamptz IS NULL OR (p.created_at, p.id) < ($4::timestamptz, $5::uuid))
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT $6`,
      [uid(c), mode, scope === "in", before?.ts ?? null, before?.id ?? null, limit + 1],
    );
    const items = rows.slice(0, limit);
    const authors = await authorsFor(
      items.flatMap((p) => [p.user_id, ...p.comments.map((cm: any) => cm.user_id)]),
      items.flatMap((p) => [p.persona_id, ...p.comments.map((cm: any) => cm.persona_id)]),
    );
    return c.json({ items, authors, next: rows.length > limit ? items[items.length - 1]!.cursor : null });
  });

  app.post("/posts", async (c) => {
    const parsed = parseNewPost(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { mode, body: text, tag } = parsed.value;
    const { rows: me } = await q<{ intentions: string[] }>(`SELECT intentions FROM users WHERE id = $1`, [uid(c)]);
    if (!normalizeIntentions(me[0]?.intentions).includes(mode)) return c.json({ error: "Choose this intention in your profile first" }, 403);
    const { rows } = await q(`INSERT INTO posts (mode, user_id, tag, body) VALUES ($1,$2,$3,$4) RETURNING id`, [mode, uid(c), tag, text]);
    return c.json(rows[0]);
  });

  app.delete("/posts/:id", async (c) => {
    await q(`DELETE FROM posts WHERE id = $1 AND user_id = $2`, [c.req.param("id"), uid(c)]);
    return c.json({ ok: true });
  });

  app.post("/posts/:id/like", async (c) => {
    const id = c.req.param("id");
    if (!(await canSeePost(id, uid(c)))) return notFound(c);
    const del = await q(`DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2`, [id, uid(c)]);
    if (!del.rowCount) await q(`INSERT INTO post_likes (post_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, uid(c)]);
    return c.json({ ok: true });
  });

  app.post("/posts/:id/comments", async (c) => {
    const id = c.req.param("id");
    const parsed = parseComment(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    if (!(await canSeePost(id, uid(c)))) return notFound(c);
    await q(`INSERT INTO comments (post_id, user_id, body) VALUES ($1,$2,$3)`, [id, uid(c), parsed.value.body]);
    return c.json({ ok: true });
  });

  // ---------- Spaces ----------
  app.get("/spaces", async (c) => {
    const { rows } = await q(
      `SELECT s.*, (SELECT count(*)::int FROM space_members m WHERE m.space_id = s.id) AS member_count
       FROM spaces s JOIN space_members m ON m.space_id = s.id AND m.user_id = $1 ORDER BY s.mode`,
      [uid(c)],
    );
    return c.json(rows);
  });

  app.get("/spaces/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await isMember(id, uid(c)))) return notFound(c);
    const [space, members] = await Promise.all([
      q(`SELECT * FROM spaces WHERE id = $1`, [id]),
      q<{ user_id: string }>(`SELECT user_id FROM space_members WHERE space_id = $1 ORDER BY joined_at`, [id]),
    ]);
    const s = space.rows[0];
    const memberIds = members.rows.map((r) => r.user_id);
    return c.json({ space: s, memberIds, authors: await authorsFor(memberIds, s?.persona_ids ?? []) });
  });

  /** Leave a Space on your own. You are not put back automatically. */
  app.post("/spaces/:id/leave", async (c) => {
    const id = c.req.param("id");
    const client = await cfg.pool.connect();
    try {
      await client.query("BEGIN");
      const del = await client.query(`DELETE FROM space_members WHERE space_id = $1 AND user_id = $2`, [id, uid(c)]);
      if (!del.rowCount) {
        await client.query("ROLLBACK");
        return notFound(c);
      }
      await client.query(
        `INSERT INTO space_exits (space_id, user_id) VALUES ($1,$2) ON CONFLICT (space_id, user_id) DO UPDATE SET left_at = now()`,
        [id, uid(c)],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    return c.json({ ok: true });
  });

  /** Clear the chat history for yourself only. Other members still see every message. */
  app.post("/spaces/:id/clear", async (c) => {
    const res = await q(`UPDATE space_members SET cleared_at = now() WHERE space_id = $1 AND user_id = $2`, [c.req.param("id"), uid(c)]);
    return res.rowCount ? c.json({ ok: true }) : notFound(c);
  });

  // ---------- Messenger ----------
  /**
   * GET /spaces/:id/messages            newest page
   * GET /spaces/:id/messages?before=... older page
   * GET /spaces/:id/messages?after=...  messages newer than the cursor. Also re-sends the last
   *                                     5 seconds, so nothing saved a moment late is missed;
   *                                     the app drops the duplicates.
   * Items are oldest first. hasMore: older messages exist (before/newest), or more new ones (after).
   */
  app.get("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    const me = uid(c);
    const beforeRaw = c.req.query("before");
    const afterRaw = c.req.query("after");
    const before = beforeRaw ? parseCursor(beforeRaw) : null;
    const after = afterRaw ? parseCursor(afterRaw) : null;
    if ((beforeRaw && (!before || !UUID_RE.test(before.id))) || (afterRaw && !after)) return c.json({ error: "bad cursor" }, 400);
    const limit = parseLimit(c.req.query("limit"), PAGE.messages, PAGE.messagesMax);

    const { rows: member } = await q<{ cleared_at: string | null }>(`SELECT cleared_at FROM space_members WHERE space_id = $1 AND user_id = $2`, [id, me]);
    if (!member[0]) return notFound(c);
    const cleared = member[0].cleared_at;

    let rows: any[];
    if (after) {
      ({ rows } = await q(
        `SELECT m.*, ${cursorSql("m")} AS cursor FROM messages m
         WHERE m.space_id = $1 AND ($2::timestamptz IS NULL OR m.created_at > $2)
           AND m.created_at >= $3::timestamptz - interval '5 seconds'
         ORDER BY m.created_at ASC, m.id ASC LIMIT $4`,
        [id, cleared, after.ts, limit + 1],
      ));
    } else {
      ({ rows } = await q(
        `SELECT m.*, ${cursorSql("m")} AS cursor FROM messages m
         WHERE m.space_id = $1 AND ($2::timestamptz IS NULL OR m.created_at > $2)
           AND ($3::timestamptz IS NULL OR (m.created_at, m.id) < ($3::timestamptz, $4::uuid))
         ORDER BY m.created_at DESC, m.id DESC LIMIT $5`,
        [id, cleared, before?.ts ?? null, before?.id ?? null, limit + 1],
      ));
    }
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);
    if (!after) items.reverse();
    const authors = await authorsFor(items.map((m) => m.user_id), items.map((m) => m.persona_id));
    return c.json({ items, authors, hasMore });
  });

  app.post("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (!(await isMember(id, uid(c)))) return notFound(c);
    const parsed = parseMessage(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const { rows } = await q(
      `INSERT INTO messages (space_id, user_id, kind, body) VALUES ($1,$2,$3,$4) RETURNING id`,
      [id, uid(c), parsed.value.kind, parsed.value.body],
    );
    return c.json(rows[0]);
  });

  // ---------- Games ----------
  app.get("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    const me = uid(c);
    if (!(await isMember(id, me))) return notFound(c);
    const { rows } = await q(
      `SELECT g.id, g.user_id, g.type, g.options, g.revealed, g.created_at,
         CASE WHEN g.revealed OR g.user_id = $2 THEN g.lie_index END AS lie_index,
         COALESCE((SELECT json_agg(json_build_object('user_id', v.user_id, 'choice', v.choice)) FROM game_votes v WHERE v.game_id = g.id), '[]') AS votes
       FROM games g WHERE g.space_id = $1 ORDER BY g.created_at DESC LIMIT 30`,
      [id, me],
    );
    return c.json({ items: rows, authors: await authorsFor(rows.map((g) => g.user_id), []) });
  });

  app.post("/spaces/:id/games", async (c) => {
    const id = c.req.param("id");
    if (!(await isMember(id, uid(c)))) return notFound(c);
    const parsed = parseNewGame(await body(c));
    if (!parsed.ok) return bad(c, parsed);
    const g = parsed.value;
    await q(
      `INSERT INTO games (space_id, user_id, type, options, lie_index) VALUES ($1,$2,$3,$4,$5)`,
      [id, uid(c), g.type, g.options, g.type === "two_truths" ? g.lie_index : null],
    );
    return c.json({ ok: true });
  });

  app.post("/games/:id/vote", async (c) => {
    const { rows } = await q<{ space_id: string; user_id: string; options: string[]; type: string; revealed: boolean }>(
      `SELECT space_id, user_id, options, type, revealed FROM games WHERE id = $1`,
      [c.req.param("id")],
    );
    const g = rows[0];
    if (!g || !(await isMember(g.space_id, uid(c)))) return notFound(c);
    if (g.user_id === uid(c)) return c.json({ error: "You can't vote on your own game" }, 400);
    if (g.type === "two_truths" && g.revealed) return c.json({ error: "The lie is already revealed" }, 400);
    const choice = parseVoteChoice(await body(c), g.options.length);
    if (!choice.ok) return bad(c, choice);
    await q(
      `INSERT INTO game_votes (game_id, user_id, choice) VALUES ($1,$2,$3) ON CONFLICT (game_id, user_id) DO UPDATE SET choice = EXCLUDED.choice`,
      [c.req.param("id"), uid(c), choice.value],
    );
    return c.json({ ok: true });
  });

  app.post("/games/:id/reveal", async (c) => {
    await q(`UPDATE games SET revealed = true WHERE id = $1 AND user_id = $2`, [c.req.param("id"), uid(c)]);
    return c.json({ ok: true });
  });

  return app;
}
