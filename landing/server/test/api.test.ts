// API tests against a real Postgres, using the repository's shared migrations (../../../migrations).
// Each run creates its own schema, applies the migrations there, runs the API as the see_app role
// (so missing grants fail the tests) and drops the schema afterwards:
//   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/see_test npm test
// The user needs to be a superuser (it creates the roles and the schema). Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createApp, hashToken } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDb } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";

const DB = process.env["TEST_DATABASE_URL"];
const APP_URL = "http://localhost:8080";
const MIGRATIONS = new URL("../../../migrations/", import.meta.url);
const keys = loadKeyRing(`1:${randomBytes(32).toString("base64")}`, 1);

describe("SEE API", { skip: !DB && "set TEST_DATABASE_URL to run API tests" }, () => {
  const schema = `test_${randomBytes(4).toString("hex")}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof createApp>;
  const outbox: Email[] = [];
  const lastLink = (to: string) => {
    const mail = [...outbox].reverse().find((m) => m.to.toLowerCase() === to.toLowerCase());
    return /token=([0-9a-f]{64})/.exec(mail?.text ?? "")?.[1];
  };
  let googleUser = { sub: "g-1", email: "google.user@example.com", email_verified: true, name: "Google User" };

  before(async () => {
    admin = new pg.Pool({ connectionString: DB, options: `-c search_path=${schema},public` });
    for (const role of ["see_owner", "see_chat", "see_matching", "see_app"]) {
      await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} NOLOGIN; END IF; END $$`);
    }
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO see_app`);
    await admin.query(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY)`);
    for (const file of (await readdir(MIGRATIONS)).filter((f) => f.endsWith(".sql")).sort()) {
      await admin.query(await readFile(new URL(file, MIGRATIONS), "utf8"));
    }
    // The API runs as see_app, exactly like in production.
    pool = new pg.Pool({ connectionString: DB, options: `-c search_path=${schema} -c role=see_app` });
    const fakeGoogle = (async (url: string | URL) =>
      String(url).includes("/token")
        ? Response.json({ access_token: "t" })
        : Response.json(googleUser)) as typeof fetch;
    app = createApp({ pool, appUrl: APP_URL, keys, google: { clientId: "id", clientSecret: "secret" }, fetch: fakeGoogle,
      mailer: async (m) => { outbox.push(m); } });
  });

  after(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin?.end();
  });

  /** A Space as the matching service creates it: a group, its chat room and accepted members. */
  async function space(mode: "friendship" | "collaboration", members: string[]) {
    const id = randomUUID();
    await admin.query(`INSERT INTO match_groups (id, goal_type, name, status) VALUES ($1, $2, 'Test Space', 'active')`, [id, mode]);
    await admin.query(`INSERT INTO chat_rooms (group_id) VALUES ($1)`, [id]);
    for (const m of members) {
      await admin.query(
        `INSERT INTO group_members (group_id, user_id, consent_status, consented_at, member_status) VALUES ($1, $2, 'accepted', now(), 'active')`,
        [id, m],
      );
    }
    return id;
  }

  const cookieOf = (res: Response) => /see_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];

  async function request(path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string; ip?: string } = {}) {
    const headers: Record<string, string> = {};
    if (init.cookie) headers["cookie"] = `see_session=${init.cookie}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.origin) headers["origin"] = init.origin;
    if (init.ip) headers["x-real-ip"] = init.ip;
    const res = await app.request(`/api${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as any, res };
  }

  /** Registers with email + password and optionally finishes onboarding. */
  async function user(profile: Record<string, unknown> | null = null) {
    const email = `u-${randomUUID()}@example.com`;
    const reg = await request("/auth/register", { method: "POST", body: { email, password: "long enough password" }, ip: randomUUID() });
    assert.equal(reg.status, 200);
    const cookie = cookieOf(reg.res)!;
    const call = (path: string, init: { method?: string; body?: unknown; origin?: string } = {}) => request(path, { ...init, cookie });
    const me = (await call("/me")).json;
    if (profile) assert.equal((await call("/me", { method: "PATCH", body: { birth_date: "2000-01-01", onboarded: true, ...profile } })).status, 200);
    return { id: me.id as string, email, cookie, call };
  }

  // ---------- Accounts ----------

  it("registers, signs in with any letter case and rejects a wrong password", async () => {
    const reg = await request("/auth/register", { method: "POST", body: { email: "Pavel@Example.com", password: "correct horse battery" } });
    assert.equal(reg.status, 200);
    assert.equal((await request("/auth/register", { method: "POST", body: { email: "pavel@example.COM", password: "another long password" } })).status, 409);
    const ok = await request("/auth/login", { method: "POST", body: { email: "PAVEL@example.com", password: "correct horse battery" } });
    assert.equal(ok.status, 200);
    assert.ok(cookieOf(ok.res));
    const wrong = await request("/auth/login", { method: "POST", body: { email: "pavel@example.com", password: "wrong password!!" } });
    assert.equal(wrong.status, 401);
    const unknown = await request("/auth/login", { method: "POST", body: { email: "nobody@example.com", password: "wrong password!!" } });
    assert.deepEqual(unknown.json, wrong.json, "same answer whether or not the account exists");
  });

  it("stores a scrypt hash, never the password", async () => {
    await request("/auth/register", { method: "POST", body: { email: "hash@example.com", password: "my secret password" } });
    const { rows } = await admin.query(`SELECT password_hash FROM users WHERE email = 'hash@example.com'`);
    assert.match(rows[0].password_hash, /^scrypt\$/);
    assert.ok(!rows[0].password_hash.includes("my secret password"));
  });

  it("locks an email after 10 failed sign-ins", async () => {
    await request("/auth/register", { method: "POST", body: { email: "target@example.com", password: "the real password" } });
    for (let i = 0; i < 10; i++) {
      await request("/auth/login", { method: "POST", body: { email: "target@example.com", password: "guess " + i + "xxxxx" }, ip: `10.0.0.${i}` });
    }
    const locked = await request("/auth/login", { method: "POST", body: { email: "target@example.com", password: "the real password" }, ip: "10.0.1.1" });
    assert.equal(locked.status, 429);
  });

  it("rejects short passwords", async () => {
    assert.equal((await request("/auth/register", { method: "POST", body: { email: "short@example.com", password: "short" } })).status, 400);
  });

  it("signs out by revoking the session", async () => {
    const a = await user();
    await a.call("/auth/logout", { method: "POST" });
    assert.equal((await a.call("/me")).status, 401);
    const { rows } = await admin.query(`SELECT revoked_at FROM sessions WHERE token_hash = $1`, [hashToken(a.cookie)]);
    assert.ok(rows[0].revoked_at);
  });

  // ---------- Emails ----------

  it("sends a confirmation link that works once", async () => {
    const reg = await request("/auth/register", { method: "POST", body: { email: "confirm@example.com", password: "long enough password" } });
    const cookie = cookieOf(reg.res)!;
    assert.equal((await request("/me", { cookie })).json.email_verified, false);
    const token = lastLink("confirm@example.com");
    assert.ok(token, "confirmation email sent");
    assert.equal((await request("/auth/verify-email", { method: "POST", body: { token } })).status, 200);
    assert.equal((await request("/me", { cookie })).json.email_verified, true);
    assert.equal((await request("/auth/verify-email", { method: "POST", body: { token } })).status, 400, "single use");
    assert.equal((await request("/auth/verify-email", { method: "POST", body: { token: "zz" } })).status, 400);
  });

  it("resets a password by email without revealing which emails have accounts", async () => {
    const reg = await request("/auth/register", { method: "POST", body: { email: "forgot@example.com", password: "old password here" } });
    const oldCookie = cookieOf(reg.res)!;
    const unknown = await request("/auth/forgot-password", { method: "POST", body: { email: "nobody-here@example.com" } });
    const known = await request("/auth/forgot-password", { method: "POST", body: { email: "Forgot@Example.com" } });
    assert.deepEqual(unknown.json, known.json);
    assert.equal(lastLink("nobody-here@example.com"), undefined);
    const token = lastLink("forgot@example.com");
    assert.ok(token);
    assert.equal((await request("/auth/reset-password", { method: "POST", body: { token, password: "short" } })).status, 400);
    const reset = await request("/auth/reset-password", { method: "POST", body: { token, password: "brand new password" } });
    assert.equal(reset.status, 200);
    assert.ok(cookieOf(reset.res), "signed in after the reset");
    assert.equal((await request("/me", { cookie: oldCookie })).status, 401, "old sessions end");
    assert.equal((await request("/auth/login", { method: "POST", body: { email: "forgot@example.com", password: "old password here" } })).status, 401);
    assert.equal((await request("/auth/login", { method: "POST", body: { email: "forgot@example.com", password: "brand new password" } })).status, 200);
    assert.equal((await request("/auth/reset-password", { method: "POST", body: { token, password: "another new password" } })).status, 400, "single use");
  });

  // ---------- Google ----------

  async function googleSignIn() {
    const start = await app.request("/api/auth/google");
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await app.request(`/api/auth/google/callback?code=c&state=${state}`, { headers: { cookie: `see_oauth_state=${state}` } });
    return { location: res.headers.get("location"), cookie: cookieOf(res) };
  }

  it("creates an account on the first Google sign-in and reuses it after", async () => {
    googleUser = { sub: "g-new", email: "New.Google@example.com", email_verified: true, name: "New Google" };
    const first = await googleSignIn();
    assert.equal(first.location, `${APP_URL}/onboarding`);
    const second = await googleSignIn();
    assert.ok(second.cookie);
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM users WHERE google_sub = 'g-new'`);
    assert.equal(rows[0].n, 1);
  });

  it("takes over an email someone registered with a password: the password and its sessions stop working", async () => {
    const squatter = await request("/auth/register", { method: "POST", body: { email: "owner@example.com", password: "squatter password" } });
    const squatterCookie = cookieOf(squatter.res)!;
    googleUser = { sub: "g-owner", email: "owner@example.com", email_verified: true, name: "Real Owner" };
    const owner = await googleSignIn();
    assert.ok(owner.cookie);
    assert.equal((await request("/me", { cookie: squatterCookie })).status, 401, "old password session signed out");
    assert.equal((await request("/auth/login", { method: "POST", body: { email: "owner@example.com", password: "squatter password" } })).status, 401);
  });

  it("adds Google to a confirmed account and keeps its password", async () => {
    await request("/auth/register", { method: "POST", body: { email: "both@example.com", password: "my own password" } });
    await request("/auth/verify-email", { method: "POST", body: { token: lastLink("both@example.com") } });
    googleUser = { sub: "g-both", email: "both@example.com", email_verified: true, name: "Both" };
    assert.ok((await googleSignIn()).cookie);
    assert.equal((await request("/auth/login", { method: "POST", body: { email: "both@example.com", password: "my own password" } })).status, 200);
  });

  it("refuses a Google account whose email isn't verified", async () => {
    googleUser = { sub: "g-unverified", email: "unverified@example.com", email_verified: false, name: "X" };
    assert.equal((await googleSignIn()).location, `${APP_URL}/auth?error=1`);
  });

  // ---------- Profile ----------

  it("requires a birth date at least 16 years ago before onboarding", async () => {
    const a = await user();
    assert.equal((await a.call("/me", { method: "PATCH", body: { intentions: ["friendship"], onboarded: true } })).status, 400);
    assert.equal((await a.call("/me", { method: "PATCH", body: { birth_date: "2020-01-01" } })).status, 400);
    assert.equal((await a.call("/me", { method: "PATCH", body: { birth_date: "2000-01-01", intentions: ["friendship"], onboarded: true } })).status, 200);
    assert.equal((await a.call("/me")).json.birth_date, "2000-01-01");
  });

  it("encrypts the intro at rest and posts it once in each Space the matching service adds", async () => {
    const a = await user({ intentions: ["friendship", "collaboration"], bio: "I like long walks", interests: ["Hiking", "Chess"] });
    const me = (await a.call("/me")).json;
    assert.equal(me.bio, "I like long walks");
    assert.deepEqual(me.interests, ["Chess", "Hiking"]);
    const { rows } = await admin.query(`SELECT bio_encrypted FROM users WHERE id = $1`, [a.id]);
    assert.ok(!rows[0].bio_encrypted.toString("latin1").includes("long walks"), "bio is encrypted in the database");
    assert.deepEqual((await a.call("/spaces")).json, [], "no Space until matching adds one");
    const s1 = await space("friendship", [a.id]);
    const s2 = await space("collaboration", [a.id]);
    await a.call("/spaces");
    await a.call("/spaces");
    for (const id of [s1, s2]) {
      const intros = (await a.call(`/spaces/${id}/messages`)).json.items.filter((m: any) => m.kind === "intro");
      assert.equal(intros.length, 1);
      assert.equal(intros[0].body, "I like long walks");
    }
  });

  // ---------- Access rules ----------

  it("rejects requests without a session, with a fake cookie or from another origin", async () => {
    assert.equal((await request("/me")).status, 401);
    assert.equal((await request("/me", { cookie: "forged" })).status, 401);
    const a = await user();
    assert.equal((await a.call("/me", { method: "PATCH", body: { city: "x" }, origin: "https://evil.example" })).status, 403);
  });

  it("keeps feeds separate and hides who liked a post", async () => {
    const friend = await user({ intentions: ["friendship"] });
    const maker = await user({ intentions: ["collaboration"] });
    const post = (await maker.call("/posts", { method: "POST", body: { mode: "collaboration", body: "Need a designer" } })).json;
    assert.equal((await friend.call("/posts?mode=collaboration&scope=out")).json.items.length, 0);
    assert.equal((await friend.call(`/posts/${post.id}/like`, { method: "POST" })).status, 404);
    assert.equal((await friend.call("/posts", { method: "POST", body: { mode: "collaboration", body: "x" } })).status, 403);
    await maker.call(`/posts/${post.id}/like`, { method: "POST" });
    const mine = (await maker.call("/posts?mode=collaboration&scope=in")).json.items.find((p: any) => p.id === post.id);
    assert.equal(mine.like_count, 1);
    assert.equal(mine.liked, true);
    assert.equal(mine.likes, undefined, "no list of user ids");
  });

  it("splits In and Out network and paginates without gaps", async () => {
    const reader = await user({ intentions: ["friendship"] });
    const mate = await user({ intentions: ["friendship"] });
    const stranger = await user({ intentions: ["friendship"] });
    await space("friendship", [reader.id, mate.id]);
    await mate.call("/posts", { method: "POST", body: { mode: "friendship", body: "from my Space" } });
    for (let i = 0; i < 3; i++) await stranger.call("/posts", { method: "POST", body: { mode: "friendship", body: `stranger ${i}` } });
    const ids = new Set<string>();
    let next: string | null = null;
    do {
      const r: any = (await reader.call(`/posts?mode=friendship&scope=out&limit=1${next ? `&before=${encodeURIComponent(next)}` : ""}`)).json;
      r.items.forEach((p: any) => ids.add(p.id));
      next = r.next;
    } while (next);
    const inNet: any = (await reader.call("/posts?mode=friendship&scope=in&limit=50")).json;
    assert.ok(inNet.items.length > 0);
    for (const p of inNet.items) assert.ok(!ids.has(p.id), "a post is either In or Out, never both");
    assert.ok(inNet.items.some((p: any) => p.user_id === mate.id));
    assert.ok(ids.size >= 3, "the stranger's posts are Out network");
  });

  it("encrypts chat messages and pages through them", async () => {
    const a = await user({ intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [a.id]);
    for (let i = 0; i < 55; i++) await a.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: `note ${i}` } });
    const newest = (await a.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.equal(newest.items.length, 50);
    assert.equal(newest.hasMore, true);
    const older = (await a.call(`/spaces/${S_FRIEND}/messages?before=${encodeURIComponent(newest.items[0].cursor)}`)).json;
    assert.ok(older.items.length > 0);
    const { rows } = await admin.query(`SELECT body_encrypted FROM messages WHERE sender_id = $1 LIMIT 1`, [a.id]);
    assert.ok(!rows[0].body_encrypted.toString("latin1").includes("note"), "message body is encrypted in the database");
  });

  it("clears the chat for one member and lets a member leave", async () => {
    const a = await user({ intentions: ["friendship"] });
    const b = await user({ intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [a.id, b.id]);
    await a.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: "before clear" } });
    await a.call(`/spaces/${S_FRIEND}/clear`, { method: "POST" });
    assert.equal((await a.call(`/spaces/${S_FRIEND}/messages`)).json.items.length, 0);
    assert.ok((await b.call(`/spaces/${S_FRIEND}/messages`)).json.items.some((m: any) => m.body === "before clear"));

    assert.equal((await a.call(`/spaces/${S_FRIEND}/leave`, { method: "POST" })).status, 200);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/messages`)).status, 404);
    assert.ok((await a.call("/spaces")).json.every((s: any) => s.id !== S_FRIEND), "gone from the list");
    assert.ok((await b.call(`/spaces/${S_FRIEND}`)).json.memberIds.every((id: string) => id !== a.id), "others no longer see them as a member");
  });

  it("hides the lie until revealed and blocks voting on your own game", async () => {
    const host = await user({ intentions: ["friendship"] });
    const guest = await user({ intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [host.id, guest.id]);
    await host.call(`/spaces/${S_FRIEND}/games`, { method: "POST", body: { type: "two_truths", options: ["a", "b", "c"], lie_index: 2 } });
    const game = (await guest.call(`/spaces/${S_FRIEND}/games`)).json.items[0];
    assert.equal(game.lie_index, null);
    assert.equal((await host.call(`/games/${game.id}/vote`, { method: "POST", body: { choice: 0 } })).status, 400);
    assert.equal((await guest.call(`/games/${game.id}/vote`, { method: "POST", body: { choice: 1 } })).status, 200);
    await host.call(`/games/${game.id}/reveal`, { method: "POST" });
    assert.equal((await guest.call(`/spaces/${S_FRIEND}/games`)).json.items[0].lie_index, 2);
  });

  it("answers 404, not 500, for other people's Spaces and malformed ids", async () => {
    const outsider = await user({ intentions: ["collaboration"] });
    const S_FRIEND = await space("friendship", []);
    assert.equal((await outsider.call(`/spaces/${S_FRIEND}/messages`)).status, 404);
    assert.equal((await outsider.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: "hi" } })).status, 404);
    assert.equal((await outsider.call("/spaces/not-a-uuid/messages")).status, 404);
  });

  it("loads env config for DB, Matching Engine VPS, and Chat VPS", () => {
    const cfg = loadConfig({
      APP_URL: "https://see.example.com",
      ALLOWED_ORIGINS: "https://app.vercel.app, https://demo.lovable.app",
      DB_HOST: "10.0.0.5",
      DB_PORT: "5432",
      DB_NAME: "see",
      DB_USER: "see_api",
      DB_PASSWORD: "secret",
      DB_SSL: "require",
      MATCHING_ENGINE_URL: "10.0.0.10:8000",
      CHAT_SERVER_URL: "https://chat.example.com/",
      INTERNAL_API_KEY: "shared-secret",
    });
    assert.equal(cfg.db.host, "10.0.0.5");
    assert.equal(cfg.db.sslMode, "require");
    assert.equal(cfg.matching.url, "http://10.0.0.10:8000");
    assert.equal(cfg.chat.url, "https://chat.example.com");
    assert.equal(cfg.chat.wsUrl, "wss://chat.example.com");
    assert.deepEqual(cfg.allowedOrigins, [
      "https://see.example.com",
      "https://app.vercel.app",
      "https://demo.lovable.app",
    ]);
  });

  it("supports internal DB/matching/chat endpoints, meetups, and allowed CORS origins", async () => {
    const remoteCalls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const parsedBody = init?.body ? JSON.parse(init.body.toString()) : null;
      remoteCalls.push({ url, headers, body: parsedBody });
      if (url.endsWith("/health")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url.endsWith("/match")) {
        return new Response(
          JSON.stringify({
            spaces: [
              {
                name: "Tbilisi Makers",
                mode: "collaboration",
                description: "Matched by engine",
                memberIds: [parsedBody.user_id],
                matchScore: 91,
                matchReasons: ["Shared interests: AI, Design"],
                welcomeMessage: "Welcome to Tbilisi Makers!",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const wired = createApp({
      pool,
      appUrl: APP_URL,
      allowedOrigins: ["https://see-app.vercel.app"],
      internalApiKey: "secret-key-123",
      matching: { url: "http://matching.internal:8000", apiKey: "m-key", timeoutMs: 2000 },
      chat: { url: "http://chat.internal:8001", wsUrl: "wss://chat.internal/ws", apiKey: "c-key", timeoutMs: 2000, proxyMessages: false },
      fetch: mockFetch,
    });

    // CORS preflight allowed for configured Vercel origin, blocked for unknown origin
    const preflight = await wired.request("/api/me", {
      method: "OPTIONS",
      headers: { origin: "https://see-app.vercel.app" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://see-app.vercel.app");

    const badOrigin = await wired.request("/api/me", {
      method: "PATCH",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ bio: "x" }),
    });
    assert.equal(badOrigin.status, 403);

    // Create a user directly and onboard through the wired app (triggers Matching Engine + Chat sync)
    const uid = randomUUID();
    await pool.query(`INSERT INTO users (id, google_sub, display_name) VALUES ($1,$2,$3)`, [uid, `sub-${uid}`, "Nika"]);
    const token = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(token), uid]);

    const patchRes = await wired.request("/api/me", {
      method: "PATCH",
      headers: { cookie: `see_session=${token}`, origin: "https://see-app.vercel.app", "content-type": "application/json" },
      body: JSON.stringify({
        age: 24,
        intentions: ["collaboration"],
        interests: ["AI", "Design"],
        city: "Tbilisi",
        bio: "Building SEE!",
        onboarded: true,
      }),
    });
    assert.equal(patchRes.status, 200);
    assert.ok(remoteCalls.some((c) => c.url === "http://matching.internal:8000/match"));
    assert.ok(remoteCalls.some((c) => c.url === "http://chat.internal:8001/rooms/sync"));

    const mySpaces = (await (await wired.request("/api/spaces", { headers: { cookie: `see_session=${token}` } })).json()) as any[];
    const realSpace = mySpaces.find((s) => s.name === "Tbilisi Makers");
    assert.ok(realSpace, "matched Space was created in DB");
    assert.equal(realSpace.match_score, 91);

    // Internal endpoints require key
    assert.equal((await wired.request("/api/internal/health")).status, 401);
    const intHealth = await wired.request("/api/internal/health", { headers: { "x-internal-key": "secret-key-123" } });
    assert.equal(intHealth.status, 200);
    const candidatesRes = await wired.request("/api/internal/matching/candidates?mode=collaboration&city=Tbilisi", {
      headers: { authorization: "Bearer secret-key-123" },
    });
    assert.equal(candidatesRes.status, 200);
    const candidatesJson = (await candidatesRes.json()) as { items: any[] };
    assert.ok(candidatesJson.items.some((u) => u.id === uid));

    // Chat VPS posts a SEEGuide message via internal API
    const guideMsg = await wired.request(`/api/internal/spaces/${realSpace.id}/messages`, {
      method: "POST",
      headers: { "x-internal-key": "secret-key-123", "content-type": "application/json" },
      body: JSON.stringify({ kind: "guide", body: "Time to pick a cafe!" }),
    });
    assert.equal(guideMsg.status, 201);

    // Meetups in the Space
    const db = createDb(pool);
    assert.equal(await db.isSpaceMember(realSpace.id, uid), true);
    const meetupRes = await wired.request(`/api/spaces/${realSpace.id}/meetups`, {
      method: "POST",
      headers: { cookie: `see_session=${token}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "Kickoff Coffee", location_name: "Stamba", scheduled_at: "2026-12-10T17:00:00Z" }),
    });
    assert.equal(meetupRes.status, 201);
    const { meetup } = (await meetupRes.json()) as { meetup: { id: string } };
    const rsvpRes = await wired.request(`/api/meetups/${meetup.id}/rsvp`, {
      method: "POST",
      headers: { cookie: `see_session=${token}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "going" }),
    });
    assert.equal(rsvpRes.status, 200);

    // /api/config exposes chatWsUrl without secrets
    const cfgRes = await wired.request("/api/config", { headers: { cookie: `see_session=${token}` } });
    assert.equal(cfgRes.status, 200);
    assert.deepEqual(await cfgRes.json(), {
      matchingConfigured: true,
      chatConfigured: true,
      chatWsUrl: "wss://chat.internal/ws",
    });
  });
});
