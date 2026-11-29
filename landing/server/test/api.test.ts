// API tests against a real Postgres. Each run creates its own schema and drops it afterwards,
// so a development database is fine:
//   TEST_DATABASE_URL=postgres://see:see@localhost:5432/see npm test
// Without TEST_DATABASE_URL these tests are skipped.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createApp, hashToken } from "../src/app.ts";
import { createMatchingClient } from "../src/clients.ts";
import { createConcierge, computeOverlappingTimeSlots, isLikelyEnglishAscii, validateGroundedSuggestions } from "../src/concierge.ts";
import { loadConfig } from "../src/config.ts";
import { createDb, type UserRecord } from "../src/db.ts";
import type { Email } from "../src/email.ts";
import { persistSpaceProposals } from "../src/internal.ts";
import { migrate } from "../src/migrate.ts";

const DB = process.env["TEST_DATABASE_URL"];
const APP_URL = "http://localhost:8080";
const ADULT = "2000-01-01";

describe("createMatchingClient", () => {
  const sampleUser: UserRecord = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "nika@example.com",
    display_name: "Nika",
    avatar_url: null,
    bio: "Building in Tbilisi",
    age: 24,
    is_student: false,
    university: null,
    intentions: ["collaboration"],
    interests: ["AI", "Design"],
    city: "Tbilisi",
    connect_internationally: true,
    onboarded: true,
    space_tour_done: false,
  };

  it("syncs user via POST /api/v1/users then calls POST /api/v1/spaces/match and maps Space proposals", async () => {
    const calls: { method: string; url: string; body: any }[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ method, url, body });

      if (url.endsWith("/api/v1/users")) {
        return Response.json({ ...body, reliability_score: 0.75 });
      }
      if (url.endsWith("/api/v1/spaces/match")) {
        return Response.json({
          city: body.city,
          intention: body.intention,
          dry_run: false,
          matched_count: 4,
          unmatched_user_ids: [],
          spaces: [
            {
              space_id: "spc_abc123def456",
              intention: "collaboration",
              city: "Tbilisi",
              member_ids: [sampleUser.id],
              shared_ground_pct: 89,
              why_together_cards: [{ key: "creative_energy", title: "Creative Energy" }],
              seeguide_context: {
                suggested_space_title: "Ai Builders · Tbilisi",
                why_together_summary: "Strong alignment on AI and design.",
                starter_icebreakers: ["What are you shipping this week?"],
              },
              recommended_partners: [],
            },
          ],
          duration_ms: 4.2,
        });
      }
      return new Response("not found", { status: 404 });
    };

    const client = createMatchingClient(
      { url: "http://matching.internal:8000", apiKey: "k", timeoutMs: 2000 },
      mockFetch,
    );
    const defaultRes = await client.requestMatch(sampleUser);
    assert.equal(defaultRes.ok, true);
    assert.equal(calls[0]!.url, "http://matching.internal:8000/api/v1/users");
    assert.equal(calls[1]!.url, "http://matching.internal:8000/api/v1/spaces/match");
    assert.equal(calls[1]!.body.min_size, 2, "defaults min_size to 2 when MATCHING_MIN_GROUP_SIZE is unset");
    assert.equal(calls[1]!.body.max_size, 6, "defaults max_size to 6");

    const prevEnvMin = process.env["MATCHING_MIN_GROUP_SIZE"];
    process.env["MATCHING_MIN_GROUP_SIZE"] = "3";
    try {
      const envRes = await client.requestMatch(sampleUser);
      assert.equal(envRes.ok, true);
      assert.equal(calls[3]!.body.min_size, 3, "respects MATCHING_MIN_GROUP_SIZE when configured");
    } finally {
      if (prevEnvMin === undefined) delete process.env["MATCHING_MIN_GROUP_SIZE"];
      else process.env["MATCHING_MIN_GROUP_SIZE"] = prevEnvMin;
    }

    const res = await client.requestMatch(sampleUser, { minGroupSize: 1, maxGroupSize: 9 });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(calls.length, 6);
    assert.equal(calls[4]!.url, "http://matching.internal:8000/api/v1/users");
    assert.equal(calls[4]!.body.user_id, sampleUser.id);
    assert.equal(calls[4]!.body.name, "Nika");
    assert.equal(calls[4]!.body.intention, "collaboration");
    assert.equal(calls[4]!.body.status, "waiting");
    assert.equal(calls[4]!.body.district, "Vera");
    assert.deepEqual(calls[4]!.body.languages, ["en", "ka"]);
    assert.equal(calls[4]!.body.segment, "entrepreneur_builder");

    assert.equal(calls[5]!.url, "http://matching.internal:8000/api/v1/spaces/match");
    assert.equal(calls[5]!.body.min_size, 2, "min_size clamped to 2..6");
    assert.equal(calls[5]!.body.max_size, 6, "max_size clamped to 2..6");
    assert.equal(calls[5]!.body.dry_run, false);

    assert.equal(res.data.spaces.length, 1);
    const s = res.data.spaces[0]!;
    assert.equal(s.matchingSpaceId, "spc_abc123def456");
    assert.equal(s.name, "Ai Builders · Tbilisi");
    assert.equal(s.mode, "collaboration");
    assert.equal(s.matchScore, 89);
    assert.equal(s.description, "Strong alignment on AI and design.");
    assert.match(s.welcomeMessage ?? "", /Strong alignment on AI and design\./);
    assert.match(s.welcomeMessage ?? "", /What are you shipping this week\?/);
  });

  it("warns and returns error on non-2xx responses, and resets user to waiting in notifySpaceLeft without 404 throw", async () => {
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));

    try {
      const failingClient = createMatchingClient(
        { url: "http://matching.internal:8000", apiKey: null, timeoutMs: 1000 },
        async (input) => {
          if (String(input).endsWith("/api/v1/users")) {
            return Response.json({ error: "validation failed" }, { status: 422 });
          }
          return Response.json({}, { status: 500 });
        },
      );
      const failRes = await failingClient.requestMatch(sampleUser);
      assert.equal(failRes.ok, false);
      assert.ok(warnings.some((w) => w.includes("/api/v1/users")));

      // notifySpaceLeft ignores 404 cleanly
      const notFoundClient = createMatchingClient(
        { url: "http://matching.internal:8000", apiKey: null, timeoutMs: 1000 },
        async () => new Response("Not Found", { status: 404 }),
      );
      await notFoundClient.notifySpaceLeft("spc_1", sampleUser.id);

      // notifySpaceLeft resets status to "waiting" when user exists
      const leaveCalls: { method: string; url: string; body: any }[] = [];
      const leaveClient = createMatchingClient(
        { url: "http://matching.internal:8000", apiKey: null, timeoutMs: 1000 },
        async (input, init) => {
          const url = String(input);
          const method = init?.method ?? "GET";
          const body = init?.body ? JSON.parse(String(init.body)) : null;
          leaveCalls.push({ method, url, body });
          if (method === "GET") {
            return Response.json({
              user_id: sampleUser.id,
              name: "Nika",
              intention: "collaboration",
              status: "in_space",
              city: "Tbilisi",
              district: "Vera",
              languages: ["en", "ka"],
              segment: "entrepreneur_builder",
            });
          }
          return Response.json({ status: "waiting" });
        },
      );
      await leaveClient.notifySpaceLeft("spc_1", sampleUser.id);
      assert.equal(leaveCalls.length, 2);
      assert.equal(leaveCalls[0]!.method, "GET");
      assert.equal(leaveCalls[1]!.method, "POST");
      assert.equal(leaveCalls[1]!.url, "http://matching.internal:8000/api/v1/users");
      assert.equal(leaveCalls[1]!.body.status, "waiting");
    } finally {
      console.warn = origWarn;
    }
  });
});

describe("translation helpers", () => {
  it("detects ASCII English messages and skips unnecessary rewrites", () => {
    assert.equal(isLikelyEnglishAscii("Hey Nino! Coffee at 7? 👋"), true);
    assert.equal(isLikelyEnglishAscii("გამარჯობა, შევხვდეთ სტამბაში"), false);
    assert.equal(isLikelyEnglishAscii("Привет! Как дела?"), false);
  });

  it("translates via configured LLM, preserves same-language text, and throws when unconfigured", async () => {
    const unconfigured = createConcierge({
      provider: null,
      apiKey: null,
      model: "gpt-4o-mini",
      baseUrl: null,
      timeoutMs: 2000,
    });
    await assert.rejects(unconfigured.translateText({ text: "გამარჯობა", targetLang: "en" }), /not configured/);

    const mocked = createConcierge(
      { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini", baseUrl: null, timeoutMs: 2000 },
      async () =>
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({ sourceLang: "ka", translatedText: "Hello, let's meet at Stamba!" }),
              },
            },
          ],
        }),
    );
    const res = await mocked.translateText({ text: "გამარჯობა, შევხვდეთ სტამბაში!", targetLang: "en" });
    assert.deepEqual(res, {
      translatedText: "Hello, let's meet at Stamba!",
      sourceLang: "ka",
      alreadyInTargetLang: false,
    });

    const sameLang = createConcierge(
      { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini", baseUrl: null, timeoutMs: 2000 },
      async () =>
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({ sourceLang: "ka", translatedText: "Slightly reworded" }),
              },
            },
          ],
        }),
    );
    const sameRes = await sameLang.translateText({ text: "გამარჯობა", targetLang: "ka" });
    assert.deepEqual(sameRes, {
      translatedText: "გამარჯობა",
      sourceLang: "ka",
      alreadyInTargetLang: true,
    });

    // Gemini provider with fenced JSON and 404 fallback to gemini-2.5-flash
    const geminiModels: string[] = [];
    const geminiMock = createConcierge(
      { provider: "gemini", apiKey: "gm-key", model: "gemini-2.0-flash", baseUrl: null, timeoutMs: 4000 },
      async (input) => {
        geminiModels.push(String(input));
        if (String(input).includes("gemini-2.0-flash")) {
          return new Response(JSON.stringify({ error: { message: "not found" } }), { status: 404 });
        }
        return Response.json({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"sourceLang": "ru", "translatedText": "Hi everyone!"}\n```',
                  },
                ],
              },
            },
          ],
        });
      },
    );
    const geminiRes = await geminiMock.translateText({ text: "Привет всем!", targetLang: "en" });
    assert.deepEqual(geminiRes, {
      translatedText: "Hi everyone!",
      sourceLang: "ru",
      alreadyInTargetLang: false,
    });
    assert.equal(geminiModels.length, 2);
    assert.ok(geminiModels[1]!.includes("gemini-2.5-flash"));
  });
});

describe("persistSpaceProposals deduplication", () => {
  it("skips creating a duplicate Space when member set matches an existing Space and marks members in_space", async () => {
    const existingSpace = { id: "spc-existing", name: "Existing Space", mode: "collaboration" as const };
    let createCount = 0;
    let chatSyncCount = 0;
    const upsertedStatuses: { id: string; status: string }[] = [];

    const fakeDb = {
      getSpaceByExternalRoomId: async () => null,
      findSpaceByMemberSet: async (memberIds: string[]) =>
        [...memberIds].sort().join(",") === "11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222"
          ? existingSpace
          : null,
      getUsersByIds: async (ids: string[]) =>
        ids.map((id) => ({
          id,
          email: null,
          display_name: id,
          avatar_url: null,
          bio: null,
          age: 24,
          is_student: false,
          university: null,
          intentions: ["collaboration" as const],
          interests: ["AI"],
          city: "Tbilisi",
          connect_internationally: true,
          onboarded: true,
          space_tour_done: false,
        })),
      createSpace: async () => {
        createCount++;
        return { space: { id: "new-spc", name: "Dup", mode: "collaboration" }, addedMemberIds: [] };
      },
    } as any;

    const fakeChat = {
      syncSpace: async () => {
        chatSyncCount++;
        return null;
      },
    } as any;

    const fakeMatching = {
      isConfigured: true,
      upsertUser: async (u: UserRecord, _mode: string, status: string) => {
        upsertedStatuses.push({ id: u.id, status });
        return { ok: true, status: 200, data: {} };
      },
    } as any;

    const out = await persistSpaceProposals({ db: fakeDb, chat: fakeChat, matching: fakeMatching }, [
      {
        matchingSpaceId: "spc_dup_proposal",
        name: "Duplicate Makers",
        mode: "collaboration",
        description: "Duplicate",
        city: "Tbilisi",
        memberIds: [
          "22222222-2222-4222-8222-222222222222",
          "11111111-1111-4111-8111-111111111111",
        ],
      },
    ]);

    assert.equal(createCount, 0);
    assert.equal(chatSyncCount, 0);
    assert.equal(out.length, 1);
    assert.equal(out[0].id, "spc-existing");
    assert.equal(upsertedStatuses.length, 2);
    assert.ok(upsertedStatuses.every((x) => x.status === "in_space"));
  });
});

describe("SEE API", { skip: !DB && "set TEST_DATABASE_URL to run API tests" }, () => {
  const schema = `test_${randomBytes(4).toString("hex")}`;
  let pool: pg.Pool;
  let app: ReturnType<typeof createApp>;
  let db: ReturnType<typeof createDb>;
  const outbox: Email[] = [];

  before(async () => {
    const admin = new pg.Pool({ connectionString: DB });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: DB, options: `-c search_path=${schema},public` });
    await migrate(pool, undefined, () => {});
    db = createDb(pool);
    app = createApp({ pool, appUrl: APP_URL, mailer: async (m) => void outbox.push(m) });
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool?.end();
  });

  /** Creates a signed-in user (skipping Google) and returns a helper to call the API as them. */
  async function user(name: string, profile: Record<string, unknown> = {}) {
    const id = randomUUID();
    await pool.query(`INSERT INTO users (id, google_sub, display_name) VALUES ($1,$2,$3)`, [id, `sub-${id}`, name]);
    const token = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(token), id]);
    const call = async (path: string, init: { method?: string; body?: unknown; origin?: string } = {}) => {
      const headers: Record<string, string> = { cookie: `see_session=${token}` };
      if (init.body !== undefined) headers["content-type"] = "application/json";
      if (init.origin) headers["origin"] = init.origin;
      const res = await app.request(`/api${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      return { status: res.status, json: (await res.json()) as any };
    };
    if (Object.keys(profile).length) {
      const r = await call("/me", { method: "PATCH", body: { birth_date: ADULT, onboarded: true, ...profile } });
      assert.equal(r.status, 200);
    }
    /** Sends raw bytes, for the photo upload. */
    const upload = async (path: string, type: string, data: Uint8Array) => {
      const res = await app.request(`/api${path}`, { method: "POST", headers: { cookie: `see_session=${token}`, "content-type": type }, body: data });
      return { status: res.status, json: (await res.json()) as any };
    };
    return { id, call, upload, token };
  }

  /** A Space as the Matching Engine creates it through /api/internal. */
  const space = async (mode: "friendship" | "collaboration", memberIds: string[]) =>
    (await db.createSpace({ name: "Test Space", mode, memberIds })).space.id as string;

  /** Calls the API without a session; keeps the cookie it sets. */
  function visitor() {
    let cookie = "";
    return async (path: string, init: { method?: string; body?: unknown } = {}) => {
      const headers: Record<string, string> = cookie ? { cookie } : {};
      if (init.body !== undefined) headers["content-type"] = "application/json";
      const res = await app.request(`/api${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const set = res.headers.get("set-cookie")?.match(/see_session=([^;]*)/);
      if (set) cookie = `see_session=${set[1]}`;
      return { status: res.status, json: (await res.json().catch(() => null)) as any };
    };
  }
  const linkToken = (m: Email | undefined) => m?.text.match(/token=([0-9a-f]{64})/)?.[1] ?? "";

  it("rejects requests without a session, with a fake cookie or from another origin", async () => {
    assert.equal((await app.request("/api/me")).status, 401);
    assert.equal((await app.request("/api/me", { headers: { cookie: "see_session=forged" } })).status, 401);
    const a = await user("Origin");
    assert.equal((await a.call("/me", { method: "PATCH", body: { bio: "x" }, origin: "https://evil.example" })).status, 403);
  });

  it("stores only a hash of the session token", async () => {
    const { rows } = await pool.query(`SELECT token FROM sessions LIMIT 1`);
    assert.match(rows[0].token, /^[0-9a-f]{64}$/);
  });

  it("validates the profile with the shared rules and needs a date of birth to finish onboarding", async () => {
    const a = await user("Young");
    assert.equal((await a.call("/me", { method: "PATCH", body: { birth_date: "2015-01-01" } })).status, 400);
    assert.equal((await a.call("/me", { method: "PATCH", body: { intentions: [] } })).status, 400);
    assert.equal((await a.call("/me", { method: "PATCH", body: { intentions: ["friendship"], onboarded: true } })).status, 400);
    await a.call("/me", { method: "PATCH", body: { birth_date: ADULT, intentions: ["friendship"], bio: "Hello!", onboarded: true } });
    const me = (await a.call("/me")).json;
    assert.equal(me.birth_date, ADULT);
    assert.ok(me.age >= 26, "age follows the date of birth for the matching engine");
    assert.deepEqual((await a.call("/spaces")).json, [], "no demo Spaces: the user waits for a match");
  });

  it("posts the intro when matching adds someone to a Space, and remembers the finished tour", async () => {
    const a = await user("Builder", { intentions: ["collaboration"], bio: "I build things" });
    const id = await space("collaboration", [a.id]);
    const chat = (await a.call(`/spaces/${id}/messages`)).json;
    assert.ok(chat.items.some((m: any) => m.user_id === a.id && m.kind === "intro" && m.body === "I build things"));
    assert.equal((await a.call("/me")).json.space_tour_done, false);
    await a.call("/me", { method: "PATCH", body: { space_tour_done: true } });
    assert.equal((await a.call("/me")).json.space_tour_done, true);
  });

  it("signs up with email, confirms it, signs in and resets the password", async () => {
    const call = visitor();
    assert.equal((await call("/auth/register", { method: "POST", body: { email: "short@example.com", password: "short" } })).status, 400);
    const reg = await call("/auth/register", { method: "POST", body: { email: "Mail@Example.com", password: "long enough password" } });
    assert.equal(reg.status, 200);
    assert.equal((await call("/me")).json.email_verified, false);
    assert.equal((await call("/auth/register", { method: "POST", body: { email: "mail@example.com", password: "another password" } })).status, 409);

    const confirm = linkToken(outbox.filter((m) => m.to === "mail@example.com").at(-1));
    await call("/me/verify-email/resend", { method: "POST" });
    assert.notEqual(linkToken(outbox.filter((m) => m.to === "mail@example.com").at(-1)), confirm);
    assert.equal((await call("/auth/verify-email", { method: "POST", body: { token: confirm } })).status, 200, "the first email still works after a resend");
    assert.equal((await call("/auth/verify-email", { method: "POST", body: { token: confirm } })).status, 200, "opening it again just says confirmed");
    assert.equal((await call("/auth/verify-email", { method: "POST", body: { token: "0".repeat(64) } })).status, 400);
    assert.equal((await call("/me")).json.email_verified, true);

    const other = visitor();
    assert.equal((await other("/auth/login", { method: "POST", body: { email: "mail@example.com", password: "wrong password" } })).status, 401);
    assert.equal((await other("/auth/login", { method: "POST", body: { email: "MAIL@example.com", password: "long enough password" } })).status, 200);

    assert.equal((await other("/auth/forgot-password", { method: "POST", body: { email: "nobody@example.com" } })).status, 200);
    await other("/auth/forgot-password", { method: "POST", body: { email: "mail@example.com" } });
    const reset = linkToken(outbox.filter((m) => m.to === "mail@example.com").at(-1));
    assert.equal((await other("/auth/reset-password", { method: "POST", body: { token: reset, password: "brand new password" } })).status, 200);
    assert.equal((await call("/me")).status, 401, "old sessions end after a reset");
    assert.equal((await other("/me")).status, 200);
    const again = visitor();
    assert.equal((await again("/auth/login", { method: "POST", body: { email: "mail@example.com", password: "brand new password" } })).status, 200);
  });

  it("links Google to an email account and drops an unconfirmed password", async () => {
    const google = (sub: string, email: string): typeof fetch => async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "t" });
      return Response.json({ sub, email, email_verified: true, name: "G" });
    };
    const signIn = async (f: typeof fetch) => {
      const g = createApp({ pool, appUrl: APP_URL, google: { clientId: "id", clientSecret: "s" }, fetch: f, mailer: async () => {} });
      const res = await g.request("/api/auth/google/callback?code=c&state=s1", { headers: { cookie: "see_oauth_state=s1" } });
      return res.headers.get("location") ?? "";
    };

    const call = visitor();
    await call("/auth/register", { method: "POST", body: { email: "squat@example.com", password: "long enough password" } });
    assert.match(await signIn(google("sub-squat", "squat@example.com")), /\/onboarding$/);
    assert.equal((await call("/me")).status, 401, "the unconfirmed registration's session ends");
    const { rows } = await pool.query(`SELECT password_hash, google_sub FROM users WHERE email = 'squat@example.com'`);
    assert.equal(rows[0].password_hash, null);
    assert.equal(rows[0].google_sub, "sub-squat");
    assert.match(await signIn(google("sub-other", "squat@example.com")), /error=1/, "one Google account per email");
  });

  it("completes native Google OAuth via a single-use deep-link exchange code", async () => {
    const googleFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "t" });
      return Response.json({ sub: "sub-native", email: "native@example.com", email_verified: true, name: "Native User" });
    };
    const app = createApp({
      pool,
      appUrl: APP_URL,
      google: { clientId: "id", clientSecret: "s" },
      fetch: googleFetch,
      mailer: async () => {},
    });

    const startRes = await app.request("/api/auth/google?native=1");
    assert.equal(startRes.status, 302);
    const setCookie = startRes.headers.get("set-cookie") ?? "";
    const stateMatch = setCookie.match(/see_oauth_state=([^;]+)/);
    assert.ok(stateMatch?.[1], "sets native state cookie");
    const authUrl = new URL(startRes.headers.get("location") ?? "");
    const state = authUrl.searchParams.get("state");
    assert.ok(state);

    const cbRes = await app.request(`/api/auth/google/callback?code=c&state=${state}`, {
      headers: { cookie: `see_oauth_state=${decodeURIComponent(stateMatch[1])}` },
    });
    assert.equal(cbRes.status, 302);
    assert.ok(!(cbRes.headers.get("set-cookie") ?? "").includes("see_session="), "does not start session in external browser");
    const location = cbRes.headers.get("location") ?? "";
    const codeMatch = location.match(/^com\.getseeapp\.see:\/\/auth\/callback\?code=([0-9a-f]{64})$/);
    assert.ok(codeMatch?.[1], "redirects to deep link with one-time code");

    const webview = visitor();
    const exchange = await webview("/auth/native/exchange", { method: "POST", body: { code: codeMatch[1] } });
    assert.equal(exchange.status, 200);
    assert.equal(exchange.json.onboarded, false);
    assert.equal((await webview("/me")).status, 200, "sets session cookie inside WebView");

    const replay = await visitor()("/auth/native/exchange", { method: "POST", body: { code: codeMatch[1] } });
    assert.equal(replay.status, 400, "exchange code is single-use");
  });

  it("uploads, serves, replaces and removes a profile photo without its metadata", async () => {
    const photo = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4QA+RXhpZgAATU0AKgAAAAgAAgEPAAIAAAAHAAAAJgEQAAIAAAAIAAAALgAAAABTcHlDYW0AAE1vZGVsIFgA//4AEHNlY3JldCBjb21tZW50/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/aAAwDAQACEQMRAD8AzqKKK9E/PD//2Q==", "base64");
    const a = await user("Photographer", { intentions: ["friendship"] });
    const b = await user("Viewer", { intentions: ["friendship"] });

    assert.equal((await a.upload("/me/avatar", "image/png", photo)).status, 415);
    assert.equal((await a.upload("/me/avatar", "image/jpeg", Buffer.from("not a jpeg"))).status, 400);
    assert.equal((await a.upload("/me/avatar", "image/jpeg", new Uint8Array(600 * 1024))).status, 413);

    const first = await a.upload("/me/avatar", "image/jpeg", photo);
    assert.equal(first.status, 200);
    assert.match(first.json.avatar_url, new RegExp(`^/api/avatars/${a.id}\\?v=\\d+$`));
    assert.equal((await a.call("/me")).json.avatar_url, first.json.avatar_url);

    const served = await app.request(first.json.avatar_url, { headers: { cookie: `see_session=${b.token}` } });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/jpeg");
    assert.equal(served.headers.get("x-content-type-options"), "nosniff");
    assert.ok(!Buffer.from(await served.arrayBuffer()).toString("latin1").includes("SpyCam"), "EXIF removed");
    assert.equal((await app.request(first.json.avatar_url)).status, 401, "only for signed-in members");

    // Google sign-in doesn't replace an uploaded photo.
    await db.upsertGoogleUser({ googleSub: `sub-${a.id}`, email: "photographer@example.com", picture: "https://lh3.googleusercontent.com/new" });
    assert.equal((await a.call("/me")).json.avatar_url, first.json.avatar_url);

    await new Promise((r) => setTimeout(r, 5));
    const second = await a.upload("/me/avatar", "image/jpeg", photo);
    assert.notEqual(second.json.avatar_url, first.json.avatar_url, "a new version gets a new URL");

    assert.equal((await a.call("/me/avatar", { method: "DELETE" })).status, 200);
    assert.equal((await a.call("/me")).json.avatar_url, null);
    assert.equal((await app.request(`/api/avatars/${a.id}`, { headers: { cookie: `see_session=${b.token}` } })).status, 404);
  });

  it("saves notification settings and counts unread messages until the chat is opened", async () => {
    const a = await user("Reader", { intentions: ["friendship"] });
    const b = await user("Writer", { intentions: ["friendship"] });
    const id = await space("friendship", [a.id, b.id]);

    assert.equal((await a.call("/me/notifications", { method: "PATCH", body: { email_digest: false, notify_meetups: false } })).status, 200);
    const me = (await a.call("/me")).json;
    assert.equal(me.email_digest, false);
    assert.equal(me.notify_meetups, false);
    assert.equal(me.notify_messages, true);
    assert.equal((await a.call("/me/notifications", { method: "PATCH", body: { password_hash: "x" } })).status, 400);

    await a.call(`/spaces/${id}/messages`); // a has read everything so far
    await b.call(`/spaces/${id}/messages`, { method: "POST", body: { body: "Anyone up for coffee?" } });
    await a.call(`/spaces/${id}/messages`, { method: "POST", body: { body: "my own message" } });
    let n = (await a.call("/notifications")).json;
    const mine = n.spaces.find((s: any) => s.space_id === id);
    assert.equal(mine.unread, 1, "only what others wrote");
    assert.equal(mine.last_body, "Anyone up for coffee?");
    assert.equal(mine.last_author, "Writer");
    assert.equal(n.total, 1);

    await a.call(`/spaces/${id}/messages`);
    n = (await a.call("/notifications")).json;
    assert.equal(n.total, 0, "opening the chat marks it read");
  });

  it("adds and changes a password and signs out other devices", async () => {
    const a = await user("Secure");
    const other = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(other), a.id]);

    assert.equal((await a.call("/me/password", { method: "POST", body: { password: "short" } })).status, 400);
    assert.equal((await a.call("/me/password", { method: "POST", body: { password: "first long password" } })).status, 200, "Google account adds a password");
    assert.equal((await a.call("/me")).json.has_password, true);
    assert.equal((await a.call("/me/password", { method: "POST", body: { current_password: "wrong one here", password: "second long password" } })).status, 400);
    assert.equal((await a.call("/me/password", { method: "POST", body: { current_password: "first long password", password: "second long password" } })).status, 200);

    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(other), a.id]);
    assert.equal((await a.call("/me/sessions/revoke-others", { method: "POST" })).json.ended, 1);
    const { rowCount } = await pool.query(`SELECT 1 FROM sessions WHERE token = $1`, [hashToken(other)]);
    assert.equal(rowCount, 0);
    assert.equal((await a.call("/me")).status, 200, "this session stays");
  });

  it("keeps feeds separate: no reading, posting or liking in a mode you didn't choose", async () => {
    const friend = await user("Friend", { intentions: ["friendship"] });
    const maker = await user("Maker", { intentions: ["collaboration"] });
    const post = (await maker.call("/posts", { method: "POST", body: { mode: "collaboration", body: "Need a designer" } })).json;
    const seen = (await friend.call("/posts?mode=collaboration&scope=out")).json;
    assert.equal(seen.items.length, 0);
    assert.equal((await friend.call(`/posts/${post.id}/like`, { method: "POST" })).status, 404);
    assert.equal((await friend.call(`/posts/${post.id}/comments`, { method: "POST", body: { body: "hi" } })).status, 404);
    assert.equal((await friend.call("/posts", { method: "POST", body: { mode: "collaboration", body: "x" } })).status, 403);
  });

  it("splits In and Out network on the server and paginates without gaps or duplicates", async () => {
    const reader = await user("Reader", { intentions: ["friendship"] });
    const mate = await user("Mate", { intentions: ["friendship"] });
    await space("friendship", [reader.id, mate.id]);
    const stranger = await user("Stranger");
    await pool.query(`UPDATE users SET intentions = '{friendship}' WHERE id = $1`, [stranger.id]); // in no Space
    await pool.query(
      `INSERT INTO posts (mode, user_id, body, created_at) SELECT 'friendship', $1, 'stranger ' || g, '2026-01-01T00:00:00.123456Z' FROM generate_series(1, 45) g`,
      [stranger.id],
    );
    await mate.call("/posts", { method: "POST", body: { mode: "friendship", body: "from my Space" } });

    const ids = new Set<string>();
    let next: string | null = null;
    let pages = 0;
    do {
      const r: any = (await reader.call(`/posts?mode=friendship&scope=out&limit=20${next ? `&before=${encodeURIComponent(next)}` : ""}`)).json;
      for (const p of r.items) {
        assert.equal(p.user_id, stranger.id);
        ids.add(p.id);
      }
      assert.ok(r.authors.some((x: any) => x.id === stranger.id), "each page carries its authors");
      next = r.next;
      pages++;
    } while (next);
    assert.equal(ids.size, 45);
    assert.equal(pages, 3);

    const inNet = (await reader.call("/posts?mode=friendship&scope=in")).json;
    const matePost = inNet.items.find((p: any) => p.user_id === mate.id);
    assert.ok(matePost);
    await reader.call(`/posts/${matePost.id}/like`, { method: "POST" });
    const liked = (await mate.call("/posts?mode=friendship&scope=in")).json.items.find((p: any) => p.id === matePost.id);
    assert.equal(liked.like_count, 1);
    assert.equal(liked.liked, false);
    assert.equal(liked.likes, undefined, "who liked a post isn't sent");
    assert.ok(inNet.items.every((p: any) => p.user_id !== stranger.id));
    assert.equal((await reader.call("/posts?mode=friendship&before=garbage")).status, 400);
  });

  it("pages the chat backwards and returns only new messages after a cursor", async () => {
    const a = await user("Talker", { intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [a.id]);
    await pool.query(
      `INSERT INTO messages (space_id, user_id, body, created_at) SELECT $1, $2, 'old ' || g, now() - (200 - g) * interval '1 minute' FROM generate_series(1, 120) g`,
      [S_FRIEND, a.id],
    );
    const newest = (await a.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.equal(newest.items.length, 50);
    assert.equal(newest.hasMore, true);
    assert.ok(newest.items[0].created_at < newest.items[49].created_at, "items are oldest first");
    const older = (await a.call(`/spaces/${S_FRIEND}/messages?before=${encodeURIComponent(newest.items[0].cursor)}`)).json;
    assert.ok(older.items.every((m: any) => m.created_at <= newest.items[0].created_at));

    const last = newest.items[newest.items.length - 1];
    await a.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: "brand new" } });
    const fresh = (await a.call(`/spaces/${S_FRIEND}/messages?after=${encodeURIComponent(last.cursor)}`)).json;
    assert.ok(fresh.items.some((m: any) => m.body === "brand new"));
    assert.ok(fresh.items.length < 10, "after= does not resend the whole history");
  });

  it("clears the chat for one member only", async () => {
    const a = await user("Clearer", { intentions: ["friendship"] });
    const b = await user("Keeper", { intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [a.id, b.id]);
    await a.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: "before clear" } });
    assert.equal((await a.call(`/spaces/${S_FRIEND}/clear`, { method: "POST" })).status, 200);
    const mine = (await a.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.equal(mine.items.length, 0);
    const theirs = (await b.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.ok(theirs.items.some((m: any) => m.body === "before clear"));
  });

  it("lets a member leave, and never puts them back automatically", async () => {
    const a = await user("Leaver", { intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [a.id]);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/leave`, { method: "POST" })).status, 200);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/messages`)).status, 404);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/leave`, { method: "POST" })).status, 404);
    await a.call("/me", { method: "PATCH", body: { intentions: ["friendship", "collaboration"], bio: "again" } });
    const spaces = (await a.call("/spaces")).json;
    assert.ok(spaces.every((s: any) => s.id !== S_FRIEND), "not re-added to the Space they left");
    assert.equal((await db.addMemberToSpace(S_FRIEND, a.id)).reason, "exited", "matching can't add them back either");
  });

  it("hides the lie until it is revealed and blocks voting on your own game", async () => {
    const host = await user("Host", { intentions: ["friendship"] });
    const guest = await user("Guest", { intentions: ["friendship"] });
    const S_FRIEND = await space("friendship", [host.id, guest.id]);
    const created = await host.call(`/spaces/${S_FRIEND}/games`, { method: "POST", body: { type: "two_truths", options: ["a", "b", "c"], lie_index: 2 } });
    assert.equal(created.status, 200);
    const asGuest = (await guest.call(`/spaces/${S_FRIEND}/games`)).json.items[0];
    assert.equal(asGuest.lie_index, null);
    assert.equal((await host.call(`/spaces/${S_FRIEND}/games`)).json.items[0].lie_index, 2);
    assert.equal((await host.call(`/games/${asGuest.id}/vote`, { method: "POST", body: { choice: 0 } })).status, 400);
    assert.equal((await guest.call(`/games/${asGuest.id}/vote`, { method: "POST", body: { choice: 5 } })).status, 400);
    assert.equal((await guest.call(`/games/${asGuest.id}/vote`, { method: "POST", body: { choice: 1 } })).status, 200);
    await host.call(`/games/${asGuest.id}/reveal`, { method: "POST" });
    assert.equal((await guest.call(`/spaces/${S_FRIEND}/games`)).json.items[0].lie_index, 2);
    assert.equal((await guest.call(`/games/${asGuest.id}/vote`, { method: "POST", body: { choice: 0 } })).status, 400, "no votes after reveal");
  });

  it("shows another member only their public profile", async () => {
    const viewer = await user("Viewer", { intentions: ["friendship"] });
    const target = await user("Nino", { intentions: ["collaboration"], bio: "Film photographer.", interests: ["film photography", "hiking"], city: "Tbilisi" });
    const r = await viewer.call(`/users/${target.id}`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ["avatar_url", "bio", "display_name", "id", "interests"]);
    assert.equal(r.json.display_name, "Nino");
    assert.equal(r.json.bio, "Film photographer.");
    assert.deepEqual(r.json.interests, ["film photography", "hiking"]);
    assert.equal((await viewer.call(`/users/${randomUUID()}`)).status, 404);
    assert.equal((await viewer.call("/users/not-an-id")).status, 404);
    const anon = await app.request(`/api/users/${target.id}`);
    assert.equal(anon.status, 401);
  });

  it("answers 404, not 500, for malformed ids", async () => {
    const a = await user("Prober");
    assert.equal((await a.call("/spaces/not-a-uuid/messages")).status, 404);
    assert.equal((await a.call("/posts/1%3BDROP%20TABLE%20users/like", { method: "POST" })).status, 404);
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
    const remoteCalls: { method: string; url: string; headers: Record<string, string>; body: any }[] = [];
    let lastSyncedUserId = "";
    let matchCount = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const parsedBody = init?.body ? JSON.parse(init.body.toString()) : null;
      remoteCalls.push({ method, url, headers, body: parsedBody });
      if (url.endsWith("/health")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (method === "POST" && url.endsWith("/api/v1/users")) {
        lastSyncedUserId = parsedBody.user_id;
        return new Response(JSON.stringify({ ...parsedBody, reliability_score: 0.75 }), { status: 200 });
      }
      if (method === "GET" && url.includes("/api/v1/users/")) {
        return new Response(
          JSON.stringify({
            user_id: lastSyncedUserId,
            name: "Nika",
            intention: "collaboration",
            status: "in_space",
            city: "Tbilisi",
            district: "Vera",
            languages: ["en", "ka"],
            segment: "entrepreneur_builder",
          }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/api/v1/spaces/match")) {
        matchCount += 1;
        const isFirst = matchCount === 1;
        return new Response(
          JSON.stringify({
            city: parsedBody.city,
            intention: parsedBody.intention,
            dry_run: false,
            matched_count: 1,
            unmatched_user_ids: [],
            spaces: [
              {
                space_id: isFirst ? "spc_test_makers" : "spc_find_match",
                intention: parsedBody.intention,
                city: parsedBody.city,
                member_ids: [lastSyncedUserId],
                shared_ground_pct: isFirst ? 91 : 88,
                why_together_cards: [{ key: "creative_energy", title: "Shared interests: AI, Design" }],
                seeguide_context: {
                  suggested_space_title: isFirst ? "Tbilisi Makers" : "Tbilisi Builders",
                  why_together_summary: isFirst ? "Matched by engine" : "Matched via Find Match",
                  starter_icebreakers: ["What are you building?"],
                },
                recommended_partners: [],
              },
            ],
            duration_ms: 5.0,
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && url.endsWith("/api/v1/spaces/spc_test_makers")) {
        return new Response(
          JSON.stringify({
            space_id: "spc_test_makers",
            intention: "collaboration",
            city: "Tbilisi",
            member_ids: [lastSyncedUserId],
            recommended_partners: [],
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
        birth_date: ADULT,
        intentions: ["collaboration"],
        interests: ["AI", "Design"],
        city: "Tbilisi",
        bio: "Building SEE!",
        onboarded: true,
      }),
    });
    assert.equal(patchRes.status, 200);
    assert.ok(remoteCalls.some((c) => c.method === "POST" && c.url === "http://matching.internal:8000/api/v1/users" && c.body.user_id === uid));
    assert.ok(remoteCalls.some((c) => c.method === "POST" && c.url === "http://matching.internal:8000/api/v1/spaces/match" && c.body.intention === "collaboration"));
    assert.ok(remoteCalls.some((c) => c.url === "http://chat.internal:8001/rooms/sync"));

    const mySpaces = (await (await wired.request("/api/spaces", { headers: { cookie: `see_session=${token}` } })).json()) as any[];
    const realSpace = mySpaces.find((s) => s.name === "Tbilisi Makers");
    assert.ok(realSpace, "matched Space was created in DB");
    assert.equal(realSpace.match_score, 91);
    assert.equal(realSpace.external_room_id, "spc_test_makers");

    // GET /api/spaces/:id uses external_room_id when calling Matching Engine
    const spaceDetailRes = await wired.request(`/api/spaces/${realSpace.id}`, {
      headers: { cookie: `see_session=${token}` },
    });
    assert.equal(spaceDetailRes.status, 200);
    assert.ok(remoteCalls.some((c) => c.method === "GET" && c.url === "http://matching.internal:8000/api/v1/spaces/spc_test_makers"));

    // POST /api/matching/request ("Find Match") for a fresh user in friendship mode syncs user, creates returned Spaces, and syncs to Chat
    const uid2 = randomUUID();
    await pool.query(
      `INSERT INTO users (id, google_sub, display_name, intentions, interests, city, onboarded, birth_date)
       VALUES ($1,$2,$3,$4,$5,$6,true,$7)`,
      [uid2, `sub-${uid2}`, "Sandro", ["friendship"], ["Hiking"], "Tbilisi", ADULT],
    );
    const tok2 = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(tok2), uid2]);

    const findMatchRes = await wired.request("/api/matching/request", {
      method: "POST",
      headers: { cookie: `see_session=${tok2}`, "content-type": "application/json" },
      body: JSON.stringify({ mode: "friendship", min_group_size: 4, max_group_size: 5 }),
    });
    assert.equal(findMatchRes.status, 200);
    const findMatchJson = (await findMatchRes.json()) as {
      ok: boolean;
      matchedSpaces: any[];
      queued: boolean;
      matchingConfigured: boolean;
    };
    assert.equal(findMatchJson.ok, true);
    assert.equal(findMatchJson.queued, false);
    assert.equal(findMatchJson.matchingConfigured, true);
    assert.equal(findMatchJson.matchedSpaces.length, 1);
    assert.equal(findMatchJson.matchedSpaces[0].name, "Tbilisi Builders");
    assert.equal(findMatchJson.matchedSpaces[0].external_room_id, "spc_find_match");
    assert.ok(
      remoteCalls.some(
        (c) =>
          c.method === "POST" &&
          c.url === "http://matching.internal:8000/api/v1/spaces/match" &&
          c.body.min_size === 4 &&
          c.body.max_size === 5,
      ),
    );
    assert.ok(
      remoteCalls.some(
        (c) => c.url === "http://chat.internal:8001/rooms/sync" && c.body.space_id === findMatchJson.matchedSpaces[0].id,
      ),
    );

    // POST /api/matching/request returns queued: true when Matching Engine forms 0 Spaces
    const uid3 = randomUUID();
    await pool.query(
      `INSERT INTO users (id, google_sub, display_name, intentions, interests, city, onboarded, birth_date)
       VALUES ($1,$2,$3,$4,$5,$6,true,$7)`,
      [uid3, `sub-${uid3}`, "Tako", ["friendship"], ["Pottery"], "Tbilisi", ADULT],
    );
    const tok3 = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(tok3), uid3]);
    const queuedApp = createApp({
      pool,
      appUrl: APP_URL,
      matching: { url: "http://matching.internal:8000", apiKey: "m-key", timeoutMs: 2000 },
      fetch: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/api/v1/users")) {
          const parsed = init?.body ? JSON.parse(String(init.body)) : {};
          return Response.json({ ...parsed, reliability_score: 0.75 });
        }
        if (url.endsWith("/api/v1/spaces/match")) {
          return Response.json({ city: "Tbilisi", intention: "friendship", dry_run: false, matched_count: 0, unmatched_user_ids: [uid3], spaces: [], duration_ms: 1.0 });
        }
        return Response.json({ ok: true });
      },
    });
    const queuedRes = await queuedApp.request("/api/matching/request", {
      method: "POST",
      headers: { cookie: `see_session=${tok3}`, "content-type": "application/json" },
      body: JSON.stringify({ mode: "friendship" }),
    });
    assert.equal(queuedRes.status, 200);
    const queuedJson = (await queuedRes.json()) as { ok: boolean; matchedSpaces: any[]; queued: boolean };
    assert.equal(queuedJson.ok, true);
    assert.deepEqual(queuedJson.matchedSpaces, []);
    assert.equal(queuedJson.queued, true);

    // Internal endpoints require key
    assert.equal((await wired.request("/api/internal/health")).status, 401);
    assert.equal((await wired.request("/api/internal/matching/sync-all", { method: "POST" })).status, 401);
    const intHealth = await wired.request("/api/internal/health", { headers: { "x-internal-key": "secret-key-123" } });
    assert.equal(intHealth.status, 200);
    const candidatesRes = await wired.request("/api/internal/matching/candidates?mode=collaboration&city=Tbilisi", {
      headers: { authorization: "Bearer secret-key-123" },
    });
    assert.equal(candidatesRes.status, 200);
    const candidatesJson = (await candidatesRes.json()) as { items: any[] };
    assert.ok(candidatesJson.items.some((u) => u.id === uid));

    // POST /api/internal/matching/sync-all pushes onboarded users and deduplicates already-matched groups
    const syncAllCalls: { url: string; body: any }[] = [];
    const syncAllApp = createApp({
      pool,
      appUrl: APP_URL,
      internalApiKey: "secret-key-123",
      matching: { url: "http://matching.internal:8000", apiKey: "m-key", timeoutMs: 2000 },
      chat: { url: "http://chat.internal:8001", wsUrl: "wss://chat.internal/ws", apiKey: "c-key", timeoutMs: 2000, proxyMessages: false },
      fetch: async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        syncAllCalls.push({ url, body });
        if (url.endsWith("/api/v1/users")) return Response.json({ ...body });
        if (url.endsWith("/api/v1/spaces/match")) {
          return Response.json({
            city: body.city,
            intention: body.intention,
            dry_run: false,
            matched_count: 1,
            unmatched_user_ids: [],
            spaces: body.intention === "collaboration"
              ? [
                  {
                    space_id: "spc_sync_all_collab",
                    intention: "collaboration",
                    city: body.city,
                    member_ids: [uid],
                    shared_ground_pct: 90,
                    why_together_cards: [],
                    seeguide_context: { suggested_space_title: "Sync All Collab", why_together_summary: "Synced!" },
                    recommended_partners: [],
                  },
                ]
              : [],
            duration_ms: 2.0,
          });
        }
        return Response.json({ ok: true });
      },
    });
    const syncAllRes = await syncAllApp.request("/api/internal/matching/sync-all", {
      method: "POST",
      headers: { "x-internal-key": "secret-key-123" },
    });
    assert.equal(syncAllRes.status, 200);
    const syncAllJson = (await syncAllRes.json()) as { syncedUsers: number; createdSpaces: any[] };
    assert.ok(syncAllJson.syncedUsers >= 1);
    assert.ok(syncAllJson.createdSpaces.some((s) => s.id === realSpace.id), "deduplicated against existing Space");
    assert.ok(syncAllCalls.some((c) => c.url.endsWith("/api/v1/users") && c.body.user_id === uid && c.body.status === "waiting"));

    // Chat VPS posts a SEE Guide message via internal API
    const guideMsg = await wired.request(`/api/internal/spaces/${realSpace.id}/messages`, {
      method: "POST",
      headers: { "x-internal-key": "secret-key-123", "content-type": "application/json" },
      body: JSON.stringify({ kind: "guide", body: "Time to pick a cafe!" }),
    });
    assert.equal(guideMsg.status, 201);

    // Meetups in the Space
    assert.equal(await db.isSpaceMember(realSpace.id, uid), true);
    const meetupRes = await wired.request(`/api/meetups`, {
      method: "POST",
      headers: { cookie: `see_session=${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        space_id: realSpace.id,
        title: "Kickoff Coffee",
        venue_name: "Stamba",
        venue_address: "14 Kostava St",
        district: "Vera",
        partner_id: "p-stamba",
        starts_at: "2026-12-10T17:00:00Z",
        max_seats: 4,
      }),
    });
    assert.equal(meetupRes.status, 201);
    const { meetup, message } = (await meetupRes.json()) as { meetup: { id: string; attendee_count: number; seats_left: number }; message: { kind: string; meetup_id: string } };
    assert.equal(meetup.attendee_count, 1);
    assert.equal(meetup.seats_left, 3);
    assert.equal(message.kind, "meetup");
    assert.equal(message.meetup_id, meetup.id);

    const rsvpRes = await wired.request(`/api/meetups/${meetup.id}/rsvp`, {
      method: "POST",
      headers: { cookie: `see_session=${token}`, "content-type": "application/json" },
      body: JSON.stringify({ status: "going" }),
    });
    assert.equal(rsvpRes.status, 200);

    const checkinRes = await wired.request(`/api/meetups/${meetup.id}/checkin`, {
      method: "POST",
      headers: { cookie: `see_session=${token}` },
    });
    assert.equal(checkinRes.status, 200);
    const checkedJson = (await checkinRes.json()) as { meetup: { my_rsvp: string } };
    assert.equal(checkedJson.meetup.my_rsvp, "checked_in");

    // Verify Matching Engine feedback calls received X-API-Key & linked external_room_id
    await new Promise((r) => setTimeout(r, 25));
    const fbCalls = remoteCalls.filter((c) => c.url === "http://matching.internal:8000/api/v1/feedback");
    assert.ok(fbCalls.some((c) => c.headers["x-api-key"] === "m-key" && c.body.event_type === "meetup_rsvp" && c.body.space_id === "spc_test_makers"));
    assert.ok(fbCalls.some((c) => c.headers["x-api-key"] === "m-key" && c.body.event_type === "partner_checkin" && c.body.space_id === "spc_test_makers"));

    // Leaving a Space resets user status to waiting via /api/v1/users instead of /events/space-left
    const leaveRes = await wired.request(`/api/spaces/${realSpace.id}/leave`, {
      method: "POST",
      headers: { cookie: `see_session=${token}` },
    });
    assert.equal(leaveRes.status, 200);
    assert.ok(!remoteCalls.some((c) => c.url.includes("/events/space-left")));
    assert.ok(remoteCalls.some((c) => c.method === "POST" && c.url === "http://matching.internal:8000/api/v1/users" && c.body.status === "waiting"));

    // /api/config exposes chatWsUrl without secrets
    const cfgRes = await wired.request("/api/config", { headers: { cookie: `see_session=${token}` } });
    assert.equal(cfgRes.status, 200);
    assert.deepEqual(await cfgRes.json(), {
      matchingConfigured: true,
      chatConfigured: true,
      chatWsUrl: "wss://chat.internal/ws",
    });
  });

  it("enforces 4-6 seat cap on open Feed meetups, filters by intention, and tolerates feedback failures", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/partners")) {
        return Response.json([
          {
            partner_id: "p1",
            name: "Fabrika Cafe",
            partner_type: "meeting",
            city: "Tbilisi",
            district: "Chugureti",
            tags: ["coffee"],
            supported_intentions: ["friendship"],
            min_group_size: 4,
            max_group_size: 6,
            price_tier: "moderate",
            is_pilot_partner: true,
            address: "8 Ninoshvili St",
          },
        ]);
      }
      // Simulate Matching Engine feedback endpoint failing/timing out
      return new Response(JSON.stringify({ error: "upstream error" }), { status: 500 });
    };

    const wired = createApp({
      pool,
      appUrl: APP_URL,
      matching: { url: "http://matching.internal:8000", apiKey: "k", timeoutMs: 200 },
      fetch: mockFetch,
    });

    const makeSessionUser = async (name: string) => {
      const id = randomUUID();
      await pool.query(`INSERT INTO users (id, google_sub, display_name) VALUES ($1,$2,$3)`, [id, `sub-${id}`, name]);
      const tok = randomBytes(32).toString("hex");
      await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(tok), id]);
      return {
        id,
        req: async (path: string, init: { method?: string; body?: unknown } = {}) => {
          const headers: Record<string, string> = { cookie: `see_session=${tok}` };
          if (init.body !== undefined) headers["content-type"] = "application/json";
          const res = await wired.request(`/api${path}`, {
            method: init.method ?? "GET",
            headers,
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
          });
          return { status: res.status, json: (await res.json()) as any };
        },
      };
    };

    const [u1, u2, u3, u4, u5] = await Promise.all([
      makeSessionUser("M1"),
      makeSessionUser("M2"),
      makeSessionUser("M3"),
      makeSessionUser("M4"),
      makeSessionUser("M5"),
    ]);

    const partnersRes = await u1.req("/partners?city=Tbilisi&intention=friendship");
    assert.equal(partnersRes.status, 200);
    assert.equal(partnersRes.json.items.length, 1);
    assert.equal(partnersRes.json.items[0].partner_id, "p1");

    // Seat limit validation (4..6)
    assert.equal(
      (await u1.req("/meetups", { method: "POST", body: { title: "Bad", venue_name: "V", starts_at: "2026-12-12T18:00:00Z", max_seats: 3 } })).status,
      400,
    );

    const created = await u1.req("/meetups", {
      method: "POST",
      body: {
        title: "Open Coffee Table",
        intention: "friendship",
        venue_name: "Fabrika Cafe",
        venue_address: "8 Ninoshvili St",
        district: "Chugureti",
        partner_id: "p1",
        starts_at: "2026-12-12T18:00:00Z",
        max_seats: 4,
      },
    });
    assert.equal(created.status, 201);
    const meetupId = created.json.meetup.id;

    // 3 more join -> full (4/4)
    assert.equal((await u2.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } })).status, 200);
    assert.equal((await u3.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } })).status, 200);
    assert.equal((await u4.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } })).status, 200);

    // 5th user blocked with 409
    assert.equal((await u5.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } })).status, 409);

    // u2 leaves -> u5 can join
    assert.equal((await u2.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "cancelled" } })).status, 200);
    assert.equal((await u5.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } })).status, 200);

    // The meetup has its own chat: people going can open it, the others can't.
    const chatId = created.json.meetup.chat_space_id;
    assert.ok(chatId, "an open feed meetup gets a chat");
    const chatSpace = await u5.req(`/spaces/${chatId}`);
    assert.equal(chatSpace.status, 200);
    assert.equal(chatSpace.json.space.kind, "meetup");
    assert.deepEqual([...chatSpace.json.memberIds].sort(), [u1.id, u3.id, u4.id, u5.id].sort());
    assert.equal((await u2.req(`/spaces/${chatId}`)).status, 404, "cancelling the seat removes you from the chat");
    assert.equal((await u5.req(`/spaces/${chatId}/messages`, { method: "POST", body: { body: "See you there" } })).status, 200);
    assert.ok((await u5.req("/spaces")).json.some((s: any) => s.id === chatId && s.kind === "meetup"));
    // Leaving the chat and then going again brings you back.
    await u5.req(`/spaces/${chatId}/leave`, { method: "POST" });
    await u5.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "cancelled" } });
    await u5.req(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } });
    assert.equal((await u5.req(`/spaces/${chatId}`)).status, 200);

    // Feed filtering
    const feedFriend = await u1.req("/meetups?scope=feed&intention=friendship&city=Tbilisi");
    assert.ok(feedFriend.json.items.some((m: any) => m.id === meetupId && m.attendee_count === 4 && m.seats_left === 0));
    const feedCollab = await u1.req("/meetups?scope=feed&intention=collaboration&city=Tbilisi");
    assert.ok(feedCollab.json.items.every((m: any) => m.id !== meetupId));

    // Space meetup check-in still succeeds even when external feedback fails (returns 500)
    const spaceId = await space("friendship", [u1.id, u2.id]);
    const sm = await u1.req("/meetups", {
      method: "POST",
      body: { space_id: spaceId, title: "Space Meet", venue_name: "Stamba", starts_at: "2026-12-15T18:00:00Z", max_seats: 4 },
    });
    assert.equal(sm.status, 201);
    assert.equal((await u2.req(`/meetups/${sm.json.meetup.id}/rsvp`, { method: "POST", body: { status: "going" } })).status, 200);
    assert.equal((await u2.req(`/meetups/${sm.json.meetup.id}/checkin`, { method: "POST" })).status, 200);
    assert.equal((await u3.req(`/meetups?scope=space&spaceId=${spaceId}`)).status, 404, "non-members cannot read Space meetups");
  });

  it("grounds AI meetup suggestions (rejecting hallucinations), supports mocked LLM + smart fallback, and schedules 1-click meetups", async () => {
    // 1. Unit test: overlapping slots + strict grounding filter
    const slots = computeOverlappingTimeSlots([
      { user_id: "u1", name: "A", intention: "collaboration", availability_slots: ["weekday_evening", "weekend_afternoon"] },
      { user_id: "u2", name: "B", intention: "collaboration", availability_slots: ["weekend_afternoon"] },
    ]);
    assert.equal(slots[0]?.slot, "weekend_afternoon");

    const partnerMap = new Map([
      [
        "p-terminal",
        {
          partner_id: "p-terminal",
          name: "Terminal Old Town Hub",
          partner_type: "meeting" as const,
          city: "Tbilisi",
          district: "Sololaki",
          tags: ["startups"],
          supported_intentions: ["collaboration" as const],
          min_group_size: 4,
          max_group_size: 6,
          price_tier: "moderate" as const,
          is_pilot_partner: true,
          address: "10 Lado Asatiani St, Tbilisi",
        },
      ],
    ]);
    const eventMap = new Map();
    const groundedOnly = validateGroundedSuggestions(
      {
        suggestions: [
          {
            suggestion_type: "venue",
            partner_id: "hallucinated-place",
            venue_name: "Fake Cafe",
            venue_address: "Nowhere",
            district: "Mars",
            why_it_fits: "Fake",
          },
          {
            suggestion_type: "venue",
            partner_id: "p-terminal",
            title: "Sololaki Builders Sprint",
            venue_name: "LLM tried to alter name",
            venue_address: "LLM tried to alter address",
            district: "Wrong",
            why_it_fits: "Great fit for your startup sprint in Sololaki.",
            suggested_activity: "45-min founder sprint + coffee",
          },
        ],
      },
      partnerMap,
      eventMap,
      "collaboration",
      slots,
    );
    assert.equal(groundedOnly.length, 1);
    assert.equal(groundedOnly[0]!.venue_name, "Terminal Old Town Hub", "verified venue name overwrites LLM text");
    assert.equal(groundedOnly[0]!.venue_address, "10 Lado Asatiani St, Tbilisi");
    assert.equal(groundedOnly[0]!.source, "ai");

    // 2. Integration test: mocked Matching Engine + mocked OpenAI LLM + 1-click POST /api/meetups
    const spaceId = randomUUID();
    const u1Id = randomUUID();
    const u2Id = randomUUID();
    await pool.query(`INSERT INTO users (id, google_sub, display_name, interests, intentions, onboarded, birth_date) VALUES ($1,$2,$3,$4,$5,true,$6)`, [
      u1Id,
      `sub-${u1Id}`,
      "Nino",
      ["startups", "ai"],
      ["collaboration"],
      ADULT,
    ]);
    await pool.query(`INSERT INTO users (id, google_sub, display_name, interests, intentions, onboarded, birth_date) VALUES ($1,$2,$3,$4,$5,true,$6)`, [
      u2Id,
      `sub-${u2Id}`,
      "Davit",
      ["coding", "startups"],
      ["collaboration"],
      ADULT,
    ]);
    await pool.query(`INSERT INTO spaces (id, name, mode, city) VALUES ($1,$2,$3,$4)`, [
      spaceId,
      "Tbilisi Founders",
      "collaboration",
      "Tbilisi",
    ]);
    await pool.query(`INSERT INTO space_members (space_id, user_id) VALUES ($1,$2), ($1,$3)`, [spaceId, u1Id, u2Id]);
    const tok1 = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(tok1), u1Id]);

    const aiFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes(`/api/v1/spaces/${spaceId}`)) {
        return Response.json({
          space_id: spaceId,
          intention: "collaboration",
          city: "Tbilisi",
          member_ids: [u1Id, u2Id],
          shared_ground_pct: 92,
          why_together_cards: [{ title: "Startup builders in Vera & Sololaki" }],
          seeguide_context: { shared_hooks: ["startups", "ai"] },
          recommended_partners: [
            {
              partner_id: "p-stamba-roastery",
              name: "Stamba Roastery",
              partner_type: "meeting",
              city: "Tbilisi",
              district: "Vera",
              tags: ["coffee", "startups"],
              supported_intentions: ["collaboration"],
              min_group_size: 4,
              max_group_size: 6,
              price_tier: "moderate",
              is_pilot_partner: true,
              address: "14 Merab Kostava St, Tbilisi",
            },
          ],
          member_profiles: [
            { user_id: u1Id, name: "Nino", intention: "collaboration", district: "Vera", availability_slots: ["weekday_evening"] },
            { user_id: u2Id, name: "Davit", intention: "collaboration", district: "Sololaki", availability_slots: ["weekday_evening"] },
          ],
        });
      }
      if (url.includes("/api/v1/partners")) return Response.json([]);
      if (url.includes("/chat/completions")) {
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  suggestions: [
                    {
                      suggestion_type: "venue",
                      partner_id: "p-stamba-roastery",
                      title: "Vera Founders Espresso Sprint",
                      why_it_fits: "Nino and Davit share startups & AI interests near Vera.",
                      suggested_activity: "45-min founder sprint + coffee",
                    },
                    {
                      suggestion_type: "event",
                      event_id: "evt-terminal-mvp-sprint",
                      title: "Startup Coffee & MVP Sprint",
                      why_it_fits: "Fits your shared AI MVP goals in Sololaki.",
                      suggested_activity: "45-min founder sprint + coffee",
                    },
                    {
                      suggestion_type: "venue",
                      partner_id: "non-existent-hallucination",
                      title: "Should Be Dropped",
                    },
                  ],
                }),
              },
            },
          ],
        });
      }
      return Response.json({});
    };

    const aiApp = createApp({
      pool,
      appUrl: APP_URL,
      matching: { url: "http://matching.internal:8000", apiKey: null, timeoutMs: 2000 },
      llm: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini", baseUrl: null, timeoutMs: 2000 },
      fetch: aiFetch,
    });

    const aiRes = await aiApp.request(`/api/spaces/${spaceId}/ai-meetup-suggestions`, {
      method: "POST",
      headers: { cookie: `see_session=${tok1}`, "content-type": "application/json" },
      body: JSON.stringify({ post_to_chat: true }),
    });
    assert.equal(aiRes.status, 200);
    const aiJson = (await aiRes.json()) as any;
    assert.equal(aiJson.suggestions.length, 2, "hallucinated 3rd item dropped");
    assert.equal(aiJson.suggestions[0].source, "ai");
    assert.equal(aiJson.suggestions[0].venue_name, "Stamba Roastery");
    assert.equal(aiJson.suggestions[1].event_id, "evt-terminal-mvp-sprint");
    assert.ok(aiJson.posted_message_id, "top suggestion posted as SEE Guide chat message");

    // 1-click schedule the AI suggestion via POST /api/meetups
    const pick = aiJson.suggestions[0];
    const schedRes = await aiApp.request("/api/meetups", {
      method: "POST",
      headers: { cookie: `see_session=${tok1}`, "content-type": "application/json" },
      body: JSON.stringify({
        space_id: spaceId,
        title: pick.title,
        description: pick.suggested_activity,
        intention: pick.intention,
        city: pick.city,
        district: pick.district,
        partner_id: pick.partner_id,
        venue_name: pick.venue_name,
        venue_address: pick.venue_address,
        starts_at: pick.suggested_starts_at,
        max_seats: pick.max_seats,
      }),
    });
    assert.equal(schedRes.status, 201);

    // 3. Deterministic smart_fallback when no LLM key OR when LLM errors
    const errFallbackApp = createApp({
      pool,
      appUrl: APP_URL,
      matching: { url: "http://matching.internal:8000", apiKey: null, timeoutMs: 2000 },
      llm: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini", baseUrl: null, timeoutMs: 2000 },
      fetch: async (input) => {
        if (String(input).includes("/chat/completions")) return new Response("error", { status: 500 });
        return aiFetch(input);
      },
    });
    const fbRes = await errFallbackApp.request(`/api/spaces/${spaceId}/ai-meetup-suggestions`, {
      method: "POST",
      headers: { cookie: `see_session=${tok1}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(fbRes.status, 200);
    const fbJson = (await fbRes.json()) as any;
    assert.ok(fbJson.suggestions.length >= 2);
    assert.ok(fbJson.suggestions.every((s: any) => s.source === "smart_fallback"));

    // 4. Feed AI recommendations endpoint
    const recRes = await errFallbackApp.request("/api/meetups/ai-recommendations?city=Tbilisi", {
      headers: { cookie: `see_session=${tok1}` },
    });
    assert.equal(recRes.status, 200);
    const recJson = (await recRes.json()) as { items: any[] };
    assert.equal(recJson.items.length, 2);
    assert.ok(recJson.items.every((r) => r.intention === "collaboration"));
  });

  it("translates chat messages with Postgres cache hit/miss, English pass-through, and 503 when LLM is unconfigured", async () => {
    const trUser = await user("Translator", { intentions: ["friendship"] });
    assert.equal((await app.request("/api/translate", { method: "POST", body: JSON.stringify({ text: "გამარჯობა" }) })).status, 401);

    let llmCalls = 0;
    const trApp = createApp({
      pool,
      appUrl: APP_URL,
      llm: { provider: "openai", apiKey: "test-key", model: "gpt-4o-mini", baseUrl: null, timeoutMs: 2000 },
      fetch: async (input) => {
        if (String(input).includes("/chat/completions")) {
          llmCalls += 1;
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({ sourceLang: "ka", translatedText: "Hey, coffee at Stamba at 7?" }),
                },
              },
            ],
          });
        }
        return Response.json({});
      },
    });

    const tokRows = await pool.query(`SELECT token FROM sessions WHERE user_id = $1`, [trUser.id]);
    assert.ok(tokRows.rows[0]);
    const rawTok = randomBytes(32).toString("hex");
    await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hashToken(rawTok), trUser.id]);
    const callTr = async (body: unknown, targetApp = trApp) => {
      const res = await targetApp.request("/api/translate", {
        method: "POST",
        headers: { cookie: `see_session=${rawTok}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as any };
    };

    // 1. Smart English pass-through (zero LLM calls)
    const enSkip = await callTr({ text: "Hey everyone, coffee at Stamba? 👋", targetLang: "en" });
    assert.equal(enSkip.status, 200);
    assert.equal(enSkip.json.alreadyInTargetLang, true);
    assert.equal(enSkip.json.translatedText, "Hey everyone, coffee at Stamba? 👋");
    assert.equal(llmCalls, 0);

    // 2. Cache miss -> calls LLM once and stores in translation_cache
    const miss = await callTr({ text: "გამარჯობა, სტამბაში ყავა 7-ზე?", targetLang: "en" });
    assert.equal(miss.status, 200);
    assert.equal(miss.json.translatedText, "Hey, coffee at Stamba at 7?");
    assert.equal(miss.json.sourceLang, "ka");
    assert.equal(miss.json.alreadyInTargetLang, false);
    assert.equal(miss.json.cached, false);
    assert.equal(llmCalls, 1);

    // 3. Cache hit -> returns cached translation without calling LLM again
    const hit = await callTr({ text: "გამარჯობა, სტამბაში ყავა 7-ზე?", targetLang: "en" });
    assert.equal(hit.status, 200);
    assert.equal(hit.json.translatedText, "Hey, coffee at Stamba at 7?");
    assert.equal(hit.json.cached, true);
    assert.equal(llmCalls, 1);

    // 4. Graceful 503 when LLM is unconfigured
    const noLlmRes = await callTr({ text: "Привет всем!", targetLang: "en" }, app);
    assert.equal(noLlmRes.status, 503);
    assert.equal(noLlmRes.json.error, "Translation service temporarily unavailable");
  });

  it("prevents duplicate Spaces for [A, B], joins compatible 3rd user C into [A, B, C], and blocks 7th user from full 6-member Space", async () => {
    const engineCalls: { url: string; body: any }[] = [];
    const chatSyncs: { space_id: string; member_ids: string[] }[] = [];

    const dedupApp = createApp({
      pool,
      appUrl: APP_URL,
      matching: { url: "http://matching.internal:8000", apiKey: "m-key", timeoutMs: 2000 },
      chat: { url: "http://chat.internal:8001", wsUrl: "wss://chat.internal/ws", apiKey: "c-key", timeoutMs: 2000, proxyMessages: false },
      fetch: async (input, init) => {
        const url = String(input);
        const parsed = init?.body ? JSON.parse(String(init.body)) : null;
        if (url.includes("matching.internal")) engineCalls.push({ url, body: parsed });
        if (url.endsWith("/rooms/sync") && parsed) {
          chatSyncs.push({ space_id: parsed.space_id, member_ids: parsed.member_ids });
          return Response.json({ ok: true });
        }
        if (url.endsWith("/api/v1/users")) return Response.json({ ...parsed });
        if (url.endsWith("/api/v1/spaces/match")) {
          return Response.json({ city: "Batumi", intention: "collaboration", dry_run: false, matched_count: 0, unmatched_user_ids: [], spaces: [], duration_ms: 1 });
        }
        return Response.json({ ok: true });
      },
    });

    const makeOnboardedUser = async (name: string, city: string, interests: string[]) => {
      const u = await user(name, { intentions: ["collaboration"], city, interests });
      return u;
    };

    const userA = await makeOnboardedUser("Alpha", "Batumi", ["AI", "Coffee"]);
    const userB = await makeOnboardedUser("Beta", "Batumi", ["AI", "Design"]);
    const createdPair = await db.createSpace({
      name: "Batumi Builders",
      mode: "collaboration",
      city: "Batumi",
      memberIds: [userA.id, userB.id],
    });
    const spaceId = createdPair.space.id;

    // 1. [A, B] already share a Space and nobody else is waiting -> no duplicate Space created
    const callsBeforeRepeat = engineCalls.length;
    const reqA = await dedupApp.request("/api/matching/request", {
      method: "POST",
      headers: {
        cookie: `see_session=${(() => {
          return "";
        })()}`,
      },
    });
    assert.equal(reqA.status, 401);

    const makeCookie = async (userId: string) => {
      const t = randomBytes(32).toString("hex");
      await pool.query(`INSERT INTO sessions (token, user_id, expires_at) VALUES ($1,$2, now() + interval '1 day')`, [hashToken(t), userId]);
      return `see_session=${t}`;
    };

    const cookieA = await makeCookie(userA.id);
    const repeatMatch = await dedupApp.request("/api/matching/request", {
      method: "POST",
      headers: { cookie: cookieA, "content-type": "application/json" },
      body: JSON.stringify({ mode: "collaboration" }),
    });
    assert.equal(repeatMatch.status, 200);
    const repeatJson = (await repeatMatch.json()) as { matchedSpaces: any[]; queued: boolean };
    assert.equal(repeatJson.matchedSpaces.length, 0);
    assert.equal(repeatJson.queued, true);
    assert.equal(engineCalls.length, callsBeforeRepeat, "did not even hit Matching Engine when nobody new is waiting");

    // 2. 3rd compatible user C (shares "Coffee" in Batumi) joins existing [A, B] -> [A, B, C]
    const userC = await makeOnboardedUser("Gamma", "Batumi", ["Coffee", "Startups"]);
    const cookieC = await makeCookie(userC.id);
    const joinRes = await dedupApp.request("/api/matching/request", {
      method: "POST",
      headers: { cookie: cookieC, "content-type": "application/json" },
      body: JSON.stringify({ mode: "collaboration" }),
    });
    assert.equal(joinRes.status, 200);
    const joinJson = (await joinRes.json()) as { matchedSpaces: any[]; queued: boolean };
    assert.equal(joinJson.queued, false);
    assert.equal(joinJson.matchedSpaces.length, 1);
    assert.equal(joinJson.matchedSpaces[0].id, spaceId);

    const afterJoin = await db.getSpaceWithMembers(spaceId);
    assert.deepEqual(afterJoin?.memberIds.sort(), [userA.id, userB.id, userC.id].sort());
    assert.ok(chatSyncs.some((s) => s.space_id === spaceId && s.member_ids.includes(userC.id)));
    assert.ok(
      engineCalls.some(
        (c) => c.url.endsWith("/api/v1/users") && c.body.user_id === userC.id && c.body.status === "in_space",
      ),
      "marks C as in_space in Matching Engine",
    );

    // 3. Fill Space to 6 members, then verify 7th user G is NOT added to the full Space
    const userD = await makeOnboardedUser("Delta", "Batumi", ["AI"]);
    const userE = await makeOnboardedUser("Epsilon", "Batumi", ["AI"]);
    const userF = await makeOnboardedUser("Zeta", "Batumi", ["AI"]);
    assert.equal((await db.addMemberToSpace(spaceId, userD.id)).added, true);
    assert.equal((await db.addMemberToSpace(spaceId, userE.id)).added, true);
    assert.equal((await db.addMemberToSpace(spaceId, userF.id)).added, true);

    const userG = await makeOnboardedUser("Eta", "Batumi", ["AI", "Coffee"]);
    assert.equal((await db.addMemberToSpace(spaceId, userG.id)).reason, "full");
    const cookieG = await makeCookie(userG.id);
    const seventhRes = await dedupApp.request("/api/matching/request", {
      method: "POST",
      headers: { cookie: cookieG, "content-type": "application/json" },
      body: JSON.stringify({ mode: "collaboration" }),
    });
    assert.equal(seventhRes.status, 200);
    const seventhJson = (await seventhRes.json()) as { matchedSpaces: any[]; queued: boolean };
    assert.equal(seventhJson.matchedSpaces.length, 0);
    assert.equal(seventhJson.queued, true);
    const fullCheck = await db.getSpaceWithMembers(spaceId);
    assert.equal(fullCheck?.memberIds.length, 6);
    assert.ok(!fullCheck?.memberIds.includes(userG.id));
  });
});
