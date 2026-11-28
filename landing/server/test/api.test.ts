// API tests against a real Postgres. Each run creates its own schema and drops it afterwards,
// so a development database is fine:
//   TEST_DATABASE_URL=postgres://see:see@localhost:5432/see npm test
// Without TEST_DATABASE_URL these tests are skipped.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createApp, hashToken } from "../src/app.ts";
import { migrate } from "../src/migrate.ts";

const DB = process.env["TEST_DATABASE_URL"];
const APP_URL = "http://localhost:8080";
const S_FRIEND = "20000000-0000-0000-0000-000000000001";

describe("SEE API", { skip: !DB && "set TEST_DATABASE_URL to run API tests" }, () => {
  const schema = `test_${randomBytes(4).toString("hex")}`;
  let pool: pg.Pool;
  let app: ReturnType<typeof createApp>;

  before(async () => {
    const admin = new pg.Pool({ connectionString: DB });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = new pg.Pool({ connectionString: DB, options: `-c search_path=${schema},public` });
    await migrate(pool, undefined, () => {});
    app = createApp({ pool, appUrl: APP_URL });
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
      const r = await call("/me", { method: "PATCH", body: { age: 25, onboarded: true, ...profile } });
      assert.equal(r.status, 200);
    }
    return { id, call };
  }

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

  it("validates the profile with the shared rules and joins Spaces on onboarding", async () => {
    const a = await user("Young");
    assert.equal((await a.call("/me", { method: "PATCH", body: { age: 12 } })).status, 400);
    assert.equal((await a.call("/me", { method: "PATCH", body: { intentions: [] } })).status, 400);
    await a.call("/me", { method: "PATCH", body: { age: 30, intentions: ["friendship"], bio: "Hello!", onboarded: true } });
    const spaces = (await a.call("/spaces")).json;
    assert.deepEqual(spaces.map((s: any) => s.id), [S_FRIEND]);
    const chat = (await a.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.ok(chat.items.some((m: any) => m.user_id === a.id && m.kind === "intro"), "intro posted as first message");
  });

  it("posts the intro in Collaboration Spaces too, and remembers the finished tour", async () => {
    const a = await user("Builder");
    await a.call("/me", { method: "PATCH", body: { age: 30, intentions: ["collaboration"], bio: "I build things", onboarded: true } });
    const [space] = (await a.call("/spaces")).json;
    const chat = (await a.call(`/spaces/${space.id}/messages`)).json;
    assert.ok(chat.items.some((m: any) => m.user_id === a.id && m.kind === "intro" && m.body === "I build things"));
    assert.equal((await a.call("/me")).json.space_tour_done, false);
    await a.call("/me", { method: "PATCH", body: { space_tour_done: true } });
    assert.equal((await a.call("/me")).json.space_tour_done, true);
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
    const mate = await user("Mate", { intentions: ["friendship"] }); // same demo Space as reader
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
    assert.ok(inNet.items.some((p: any) => p.user_id === mate.id));
    assert.ok(inNet.items.every((p: any) => p.user_id !== stranger.id));
    assert.equal((await reader.call("/posts?mode=friendship&before=garbage")).status, 400);
  });

  it("pages the chat backwards and returns only new messages after a cursor", async () => {
    const a = await user("Talker", { intentions: ["friendship"] });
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
    await a.call(`/spaces/${S_FRIEND}/messages`, { method: "POST", body: { body: "before clear" } });
    assert.equal((await a.call(`/spaces/${S_FRIEND}/clear`, { method: "POST" })).status, 200);
    const mine = (await a.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.equal(mine.items.length, 0);
    const theirs = (await b.call(`/spaces/${S_FRIEND}/messages`)).json;
    assert.ok(theirs.items.some((m: any) => m.body === "before clear"));
  });

  it("lets a member leave, and never puts them back automatically", async () => {
    const a = await user("Leaver", { intentions: ["friendship"] });
    assert.equal((await a.call(`/spaces/${S_FRIEND}/leave`, { method: "POST" })).status, 200);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/messages`)).status, 404);
    assert.equal((await a.call(`/spaces/${S_FRIEND}/leave`, { method: "POST" })).status, 404);
    await a.call("/me", { method: "PATCH", body: { intentions: ["friendship", "collaboration"], bio: "again" } });
    const spaces = (await a.call("/spaces")).json;
    assert.ok(spaces.every((s: any) => s.id !== S_FRIEND), "not re-added to the Space they left");
    assert.ok(spaces.some((s: any) => s.mode === "collaboration"), "still joins Spaces for a new intention");
  });

  it("hides the lie until it is revealed and blocks voting on your own game", async () => {
    const host = await user("Host", { intentions: ["friendship"] });
    const guest = await user("Guest", { intentions: ["friendship"] });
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

  it("answers 404, not 500, for malformed ids", async () => {
    const a = await user("Prober");
    assert.equal((await a.call("/spaces/not-a-uuid/messages")).status, 404);
    assert.equal((await a.call("/posts/1%3BDROP%20TABLE%20users/like", { method: "POST" })).status, 404);
  });
});
