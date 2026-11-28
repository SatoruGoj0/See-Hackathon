// Test account: lets people try the app without signing in with Google.
// It answers the same requests as the server (server/src/app.ts), with the same rules
// from shared/validation.ts, but keeps everything in this browser and forgets it on sign-out.
import {
  internationalOptIn,
  isFeedScope,
  isMode,
  makeCursor,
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
} from "../../shared/validation";

const FLAG = "see-demo";
const STORE = "see-demo-data";
const ME = "00000000-0000-0000-0000-00000000d3e0";

export const isDemo = () => typeof window !== "undefined" && window.localStorage.getItem(FLAG) === "1";
export function startDemo() {
  window.localStorage.setItem(FLAG, "1");
  window.localStorage.removeItem(STORE);
}
export function endDemo() {
  window.localStorage.removeItem(FLAG);
  window.localStorage.removeItem(STORE);
}

type Row = Record<string, any>;
type DB = {
  me: Row;
  members: string[];
  exits: string[];
  cleared: Record<string, string>;
  messages: Row[];
  posts: Row[];
  likes: { post_id: string; user_id: string }[];
  comments: Row[];
  games: Row[];
  votes: Row[];
};

const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const P = (n: number) => `10000000-0000-0000-0000-00000000000${n}`;
const S1 = "20000000-0000-0000-0000-000000000001";
const S2 = "20000000-0000-0000-0000-000000000002";
const PERSONAS = [
  { id: P(1), name: "Nino Beridze", initials: "NB", hue: 215 },
  { id: P(2), name: "Luka Kapanadze", initials: "LK", hue: 200 },
  { id: P(3), name: "Mariam Lomidze", initials: "ML", hue: 230 },
  { id: P(4), name: "Giorgi Tsiklauri", initials: "GT", hue: 160 },
  { id: P(5), name: "Ana Javakhishvili", initials: "AJ", hue: 150 },
  { id: P(6), name: "Davit Maisuradze", initials: "DM", hue: 140 },
  { id: P(7), name: "Elene Gordadze", initials: "EG", hue: 25 },
  { id: P(8), name: "Tornike Kvirikashvili", initials: "TK", hue: 45 },
];
const SPACES = [
  { id: S1, name: "Weekend Wanderers", mode: "friendship", description: "A demo Space for people who like coffee walks, photo trips and good conversation.", is_demo: true, persona_ids: [P(1), P(2), P(3)] },
  { id: S2, name: "Build Club", mode: "collaboration", description: "A demo Space for makers who want to ship a side project together.", is_demo: true, persona_ids: [P(4), P(5), P(6)] },
];

function seed(): DB {
  const m = (id: number, space: string, persona: string | null, kind: string, body: string, min: number) =>
    ({ id: `m${id}`, space_id: space, user_id: null, persona_id: persona, kind, body, created_at: ago(min) });
  const p = (id: number, mode: string, persona: string, tag: string, body: string, min: number) =>
    ({ id: `p${id}`, mode, user_id: null, persona_id: persona, tag, body, created_at: ago(min) });
  return {
    me: { id: ME, email: "test@see.demo", display_name: "Test User", avatar_url: null, bio: null, age: null, is_student: null, university: null, intentions: [], interests: [], city: null, connect_internationally: false, onboarded: false, space_tour_done: false },
    members: [],
    exits: [],
    cleared: {},
    messages: [
      m(1, S1, null, "guide", "Welcome to Weekend Wanderers. This is a demo Space while we prepare your real match. Start with a hello and one thing that made you smile this week.", 180),
      m(2, S1, P(1), "text", "Hi all! I found a new bakery near Rustaveli, anyone up for a Saturday morning walk?", 160),
      m(3, S1, P(2), "text", "Count me in. I can bring a pocket board game for after.", 140),
      m(4, S1, P(3), "text", "Yes please. Also, has anyone tried the Two Truths game here yet?", 120),
      m(5, S2, null, "guide", "Welcome to Build Club. This is a demo Space. Share what you are building or what skill you want to put to work.", 240),
      m(6, S2, P(4), "text", "Hey! I am prototyping a carbon tracker for students. Need someone strong on data.", 210),
      m(7, S2, P(5), "text", "That is right up my alley. I can help with the model side.", 180),
      m(8, S2, P(6), "text", "I can wire up the backend. Should we aim for a demo by next Friday?", 150),
    ],
    posts: [
      p(1, "friendship", P(1), "Hangout", "Planning a sunrise photo walk up to Narikala this Sunday. Slow pace, coffee after. Who is in?", 60),
      p(2, "friendship", P(2), "Games night", "Hosting a small board game night on Thursday. Catan, Codenames and snacks. Beginners welcome.", 300),
      p(3, "friendship", P(3), "Language", "Looking for a language exchange partner: my Korean for your Spanish or Italian.", 1440),
      p(4, "friendship", P(1), "Interests", "Anyone else into film cameras? Thinking of starting a small monthly darkroom meetup.", 2880),
      p(5, "collaboration", P(4), "Project call", "Building a carbon tracker for university students. Looking for a data person and a marketer.", 120),
      p(6, "collaboration", P(5), "Co-founder", "Data science student exploring edtech ideas. Want to meet people who like to validate fast.", 480),
      p(7, "collaboration", P(6), "Hackathon", "Team forming for the December hackathon. I do full-stack; need design and pitch skills.", 1440),
      p(8, "collaboration", P(4), "Skill swap", "Offering Figma mentoring in exchange for help with Python basics.", 4320),
      p(9, "friendship", P(7), "Pottery", "Open studio night this Wednesday evening. We throw clay, nobody has to be good at it. Come say hello.", 90),
      p(10, "friendship", P(8), "Running", "New to the city. Looking for people who want a slow running loop along the river twice a week.", 1200),
      p(11, "collaboration", P(7), "Co-founder", "Design student looking for a technical co-founder for a campus accessibility app. I bring research and UI.", 180),
      p(12, "collaboration", P(8), "Skill swap", "Offering help with Postgres and API design in exchange for honest product feedback from students.", 1560),
    ],
    likes: [],
    comments: [
      { id: "c1", post_id: "p1", user_id: null, persona_id: P(3), body: "I am in, if it is not raining!", created_at: ago(50) },
      { id: "c2", post_id: "p2", user_id: null, persona_id: P(1), body: "Codenames is my favourite. Saving a seat.", created_at: ago(240) },
      { id: "c3", post_id: "p5", user_id: null, persona_id: P(5), body: "Sent you a message in Build Club.", created_at: ago(60) },
      { id: "c4", post_id: "p7", user_id: null, persona_id: P(4), body: "I can do the design side.", created_at: ago(1200) },
    ],
    games: [],
    votes: [],
  };
}

/** Reads the saved test data. Any missing field gets its starting value. */
function load(): DB {
  const base = seed();
  try {
    const raw = window.localStorage.getItem(STORE);
    if (raw) {
      const stored = JSON.parse(raw) as Partial<DB>;
      const db: DB = { ...base, ...stored, me: { ...base.me, ...(stored.me ?? {}) } };
      db.me["intentions"] = normalizeIntentions(db.me["intentions"]);
      db.me["interests"] = normalizeInterests(db.me["interests"]);
      db.me["city"] = normalizeCity(db.me["city"]);
      db.me["connect_internationally"] = internationalOptIn(db.me["connect_internationally"]);
      return db;
    }
  } catch {}
  return base;
}
const save = (db: DB) => window.localStorage.setItem(STORE, JSON.stringify(db));
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const byNewest = (a: Row, b: Row) => b["created_at"].localeCompare(a["created_at"]) || b["id"].localeCompare(a["id"]);
const byOldest = (a: Row, b: Row) => -byNewest(a, b);
const olderThan = (r: Row, c: { ts: string; id: string }) => r["created_at"] < c.ts || (r["created_at"] === c.ts && r["id"] < c.id);
const withCursor = (r: Row): Row => ({ ...r, cursor: makeCursor(r["created_at"], r["id"]) });

function authorsFor(userIds: (string | null)[], personaIds: (string | null)[], db: DB) {
  const personas = new Set(personaIds.filter(Boolean));
  const out: Row[] = PERSONAS.filter((x) => personas.has(x.id)).map((x) => ({ ...x, avatar_url: null, is_persona: true }));
  if (userIds.includes(ME)) out.push({ id: ME, name: db.me["display_name"], initials: null, avatar_url: null, hue: 30, is_persona: false });
  return out;
}

export class DemoError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function demoApi(path: string, method: string, body: unknown): unknown {
  const db = load();
  const [p, qs] = path.split("?");
  const query = new URLSearchParams(qs ?? "");
  const parts = (p ?? "").split("/").filter(Boolean);
  const fail = (s: number, m: string): never => { throw new DemoError(s, m); };
  const must = <T,>(r: Result<T>): T => (r.ok ? r.value : fail(400, r.error));
  const done = <T,>(v: T) => { save(db); return v; };
  const member = (id: string) => db.members.includes(id) || fail(404, "not found");

  if (path === "/auth/logout") { endDemo(); return { ok: true }; }
  if (p === "/me" && method === "GET") return db.me;
  if (p === "/me" && method === "PATCH") {
    Object.assign(db.me, must(parseProfilePatch(body)));
    if (db.me["onboarded"]) {
      for (const s of SPACES) {
        if (!db.me["intentions"].includes(s.mode) || db.members.includes(s.id) || db.exits.includes(s.id)) continue;
        db.members.push(s.id);
        const intro = (db.me["bio"] as string | null)?.trim();
        if (intro) db.messages.push({ id: uuid(), space_id: s.id, user_id: ME, persona_id: null, kind: "intro", body: intro, created_at: now() });
      }
    }
    return done({ ok: true });
  }

  if (parts[0] === "posts") {
    const id = parts[1];
    if (!id && method === "GET") {
      const mode = query.get("mode");
      const scope = query.get("scope") ?? "in";
      if (!isMode(mode) || !isFeedScope(scope)) fail(400, "bad mode or scope");
      const limit = parseLimit(query.get("limit"), PAGE.posts, PAGE.postsMax);
      const before = query.get("before") ? parseCursor(query.get("before")) ?? fail(400, "bad cursor") : null;
      const network = new Set(db.members.flatMap((sid) => SPACES.find((s) => s.id === sid)?.persona_ids ?? []));
      const inNetwork = (x: Row) => x["user_id"] === ME || network.has(x["persona_id"]);
      const rows = db.posts
        .filter((x) => x["mode"] === mode && inNetwork(x) === (scope === "in") && (!before || olderThan(x, before)))
        .sort(byNewest);
      const items = rows.slice(0, limit).map((x) => withCursor({
        ...x,
        likes: db.likes.filter((l) => l.post_id === x["id"]).map((l) => l.user_id),
        comments: db.comments.filter((c) => c["post_id"] === x["id"]).sort(byOldest),
      }));
      const authors = authorsFor(
        items.flatMap((x) => [x["user_id"], ...x["comments"].map((c: Row) => c["user_id"])]),
        items.flatMap((x) => [x["persona_id"], ...x["comments"].map((c: Row) => c["persona_id"])]),
        db,
      );
      return { items, authors, next: rows.length > limit ? items[items.length - 1]!["cursor"] : null };
    }
    if (!id && method === "POST") {
      const post = must(parseNewPost(body));
      if (!db.me["intentions"].includes(post.mode)) fail(403, "Choose this intention in your profile first");
      const nid = uuid();
      db.posts.push({ id: nid, mode: post.mode, user_id: ME, persona_id: null, tag: post.tag, body: post.body, created_at: now() });
      return done({ id: nid });
    }
    if (id && method === "DELETE") { db.posts = db.posts.filter((x) => !(x["id"] === id && x["user_id"] === ME)); return done({ ok: true }); }
    if (id && parts[2] === "like") {
      const had = db.likes.some((l) => l.post_id === id && l.user_id === ME);
      db.likes = had ? db.likes.filter((l) => !(l.post_id === id && l.user_id === ME)) : [...db.likes, { post_id: id, user_id: ME }];
      return done({ ok: true });
    }
    if (id && parts[2] === "comments") {
      const { body: text } = must(parseComment(body));
      db.comments.push({ id: uuid(), post_id: id, user_id: ME, persona_id: null, body: text, created_at: now() });
      return done({ ok: true });
    }
  }

  if (parts[0] === "spaces") {
    const id = parts[1];
    if (!id) return SPACES.filter((s) => db.members.includes(s.id)).map((s) => ({ ...s, member_count: 1 }));
    member(id);
    const space = SPACES.find((s) => s.id === id)!;
    if (!parts[2]) return { space, memberIds: [ME], authors: authorsFor([ME], space.persona_ids, db) };
    if (parts[2] === "leave" && method === "POST") {
      db.members = db.members.filter((x) => x !== id);
      if (!db.exits.includes(id)) db.exits.push(id);
      delete db.cleared[id];
      return done({ ok: true });
    }
    if (parts[2] === "clear" && method === "POST") {
      db.cleared[id] = now();
      return done({ ok: true });
    }
    if (parts[2] === "messages" && method === "GET") {
      const cleared = db.cleared[id];
      const limit = parseLimit(query.get("limit"), PAGE.messages, PAGE.messagesMax);
      const visible = db.messages.filter((m) => m["space_id"] === id && (!cleared || m["created_at"] > cleared));
      const after = query.get("after") ? parseCursor(query.get("after")) ?? fail(400, "bad cursor") : null;
      const before = query.get("before") ? parseCursor(query.get("before")) ?? fail(400, "bad cursor") : null;
      let rows: Row[];
      let hasMore: boolean;
      if (after) {
        const from = new Date(new Date(after.ts).getTime() - 5000).toISOString();
        const all = visible.filter((m) => m["created_at"] >= from).sort(byOldest);
        rows = all.slice(0, limit);
        hasMore = all.length > limit;
      } else {
        const all = visible.filter((m) => !before || olderThan(m, before)).sort(byNewest);
        rows = all.slice(0, limit).reverse();
        hasMore = all.length > limit;
      }
      const items = rows.map(withCursor);
      return { items, authors: authorsFor(items.map((m) => m["user_id"]), items.map((m) => m["persona_id"]), db), hasMore };
    }
    if (parts[2] === "messages") {
      const msg = must(parseMessage(body));
      const nid = uuid();
      db.messages.push({ id: nid, space_id: id, user_id: ME, persona_id: null, kind: msg.kind, body: msg.body, created_at: now() });
      return done({ id: nid });
    }
    if (parts[2] === "games" && method === "GET") {
      const items: Row[] = db.games.filter((g) => g["space_id"] === id).sort(byNewest).slice(0, 30)
        .map((g) => ({ ...g, votes: db.votes.filter((v) => v["game_id"] === g["id"]).map((v) => ({ user_id: v["user_id"], choice: v["choice"] })) }));
      return { items, authors: authorsFor(items.map((g) => g["user_id"]), [], db) };
    }
    if (parts[2] === "games") {
      const game = must(parseNewGame(body));
      const g: Row = { id: uuid(), space_id: id, user_id: ME, type: game.type, options: game.options, revealed: false, lie_index: game.type === "two_truths" ? game.lie_index : null, created_at: now() };
      db.games.push(g);
      // Sample members vote right away, so a new game has some answers.
      space.persona_ids.forEach((pid, i) => db.votes.push({ game_id: g["id"], user_id: pid, choice: (i + game.options.length - 1) % game.options.length }));
      return done({ ok: true });
    }
  }

  if (parts[0] === "games") {
    const g = db.games.find((x) => x["id"] === parts[1]) ?? fail(404, "not found");
    member(g["space_id"]);
    if (parts[2] === "reveal") { if (g["user_id"] === ME) g["revealed"] = true; return done({ ok: true }); }
    if (parts[2] === "vote") {
      if (g["user_id"] === ME) fail(400, "You can't vote on your own game");
      must(parseVoteChoice(body, g["options"].length));
    }
  }
  return fail(404, "not found");
}
