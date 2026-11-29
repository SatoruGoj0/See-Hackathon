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
  parseMeetupRsvp,
  parseMessage,
  parseNewGame,
  parseNewMeetup,
  parseNewPost,
  parseNotificationSettings,
  parseProfilePatch,
  parseTranslate,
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
  meetups: Row[];
  meetupAttendees: Row[];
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
const DEMO_EVENTS = [
  {
    event_id: "evt-terminal-mvp-sprint",
    title: "Startup Coffee & MVP Sprint",
    partner_id: "partner-terminal",
    venue_name: "Terminal Old Town Hub",
    venue_address: "10 Lado Asatiani St, Tbilisi",
    district: "Sololaki",
    city: "Tbilisi",
    intention: "collaboration",
    tags: ["startups", "mvp", "tech", "ai", "coding", "product"],
    activity_hint: "45-min founder sprint + coffee",
    starts_at: new Date(Date.now() + 26 * 60 * 60 * 1000).toISOString(),
    max_seats: 6,
  },
  {
    event_id: "evt-stamba-design-critique",
    title: "Design & Coffee Critique",
    partner_id: "partner-stamba",
    venue_name: "Stamba Roastery",
    venue_address: "14 Merab Kostava St, Tbilisi",
    district: "Vera",
    city: "Tbilisi",
    intention: "collaboration",
    tags: ["design", "ui", "product", "creative", "coffee"],
    activity_hint: "60-min portfolio & product feedback over espresso",
    starts_at: new Date(Date.now() + 50 * 60 * 60 * 1000).toISOString(),
    max_seats: 5,
  },
  {
    event_id: "evt-kera-pottery",
    title: "Beginner Wheel Pottery",
    partner_id: "partner-kera-clay-studio",
    venue_name: "Kera Clay Studio",
    venue_address: "22 Barnovi St, Tbilisi",
    district: "Vera",
    city: "Tbilisi",
    intention: "friendship",
    tags: ["pottery", "art", "crafts", "creative"],
    activity_hint: "90-min beginner wheel session + tea",
    starts_at: new Date(Date.now() + 30 * 60 * 60 * 1000).toISOString(),
    max_seats: 5,
  },
  {
    event_id: "evt-meeple-boardgames",
    title: "Board-Game Night",
    partner_id: "partner-meeple-dice",
    venue_name: "Meeple & Dice",
    venue_address: "42 Irakli Abashidze St, Tbilisi",
    district: "Vake",
    city: "Tbilisi",
    intention: "friendship",
    tags: ["board games", "games", "strategy", "social"],
    activity_hint: "2 rounds of Codenames / Catan with snacks",
    starts_at: new Date(Date.now() + 54 * 60 * 60 * 1000).toISOString(),
    max_seats: 6,
  },
];

const DEMO_PARTNERS = [
  {
    partner_id: "partner-fabrika",
    name: "Fabrika Courtyard Cafe",
    partner_type: "meeting",
    city: "Tbilisi",
    district: "Chugureti",
    tags: ["coffee", "casual", "courtyard"],
    supported_intentions: ["friendship", "collaboration"],
    min_group_size: 4,
    max_group_size: 6,
    price_tier: "moderate",
    is_pilot_partner: true,
    address: "8 Egnate Ninoshvili St, Tbilisi",
  },
  {
    partner_id: "partner-stamba",
    name: "Stamba Cafe",
    partner_type: "meeting",
    city: "Tbilisi",
    district: "Vera",
    tags: ["coffee", "coworking", "design"],
    supported_intentions: ["friendship", "collaboration"],
    min_group_size: 4,
    max_group_size: 6,
    price_tier: "moderate",
    is_pilot_partner: true,
    address: "14 Merab Kostava St, Tbilisi",
  },
  {
    partner_id: "partner-terminal",
    name: "Terminal Abashidze",
    partner_type: "meeting",
    city: "Tbilisi",
    district: "Vake",
    tags: ["coworking", "startups", "tech"],
    supported_intentions: ["collaboration"],
    min_group_size: 4,
    max_group_size: 6,
    price_tier: "moderate",
    is_pilot_partner: true,
    address: "34 Irakli Abashidze St, Tbilisi",
  },
];

const SPACES = [
  {
    id: S1,
    name: "Weekend Wanderers",
    mode: "friendship",
    description: "A demo Space for people who like coffee walks, photo trips and good conversation.",
    is_demo: true,
    city: "Tbilisi",
    recommended_partners: DEMO_PARTNERS.filter((p) => p.supported_intentions.includes("friendship")),
    persona_ids: [P(1), P(2), P(3)],
  },
  {
    id: S2,
    name: "Build Club",
    mode: "collaboration",
    description: "A demo Space for makers who want to ship a side project together.",
    is_demo: true,
    city: "Tbilisi",
    recommended_partners: DEMO_PARTNERS.filter((p) => p.supported_intentions.includes("collaboration")),
    persona_ids: [P(4), P(5), P(6)],
  },
];

function seed(): DB {
  const m = (id: number, space: string, author: string | null, kind: string, body: string, min: number) =>
    ({ id: `m${id}`, space_id: space, user_id: author, kind, body, created_at: ago(min) });
  const p = (id: number, mode: string, author: string, tag: string, body: string, min: number) =>
    ({ id: `p${id}`, mode, user_id: author, tag, body, created_at: ago(min) });
  return {
    me: { id: ME, email: "test@see.demo", display_name: "Test User", avatar_url: null, bio: null, birth_date: null, has_password: false, has_google: false, email_verified: true, is_student: null, university: null, intentions: [], interests: [], city: null, connect_internationally: false, onboarded: false, space_tour_done: false, notify_messages: true, notify_meetups: true, notify_spaces: true, email_new_space: true, email_digest: true },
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
      { id: "c1", post_id: "p1", user_id: P(3), body: "I am in, if it is not raining!", created_at: ago(50) },
      { id: "c2", post_id: "p2", user_id: P(1), body: "Codenames is my favourite. Saving a seat.", created_at: ago(240) },
      { id: "c3", post_id: "p5", user_id: P(5), body: "Sent you a message in Build Club.", created_at: ago(60) },
      { id: "c4", post_id: "p7", user_id: P(4), body: "I can do the design side.", created_at: ago(1200) },
    ],
    games: [],
    votes: [],
    meetups: [
      {
        id: "60000000-0000-0000-0000-000000000001",
        space_id: null,
        creator_user_id: P(1),
        title: "Sunday Specialty Coffee & Walk",
        description: "Casual 5-person table at Fabrika before a short walk toward Dry Bridge.",
        intention: "friendship",
        city: "Tbilisi",
        district: "Chugureti",
        partner_id: "partner-fabrika",
        venue_name: "Fabrika Courtyard Cafe",
        venue_address: "8 Egnate Ninoshvili St, Tbilisi",
        latitude: 41.7097,
        longitude: 44.8015,
        starts_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        max_seats: 5,
        status: "scheduled",
        created_at: ago(120),
      },
      {
        id: "60000000-0000-0000-0000-000000000002",
        space_id: null,
        creator_user_id: P(4),
        title: "MVP Builders Table: Demo & Feedback",
        description: "Bring a laptop or prototype and swap honest feedback over coffee.",
        intention: "collaboration",
        city: "Tbilisi",
        district: "Vake",
        partner_id: "partner-terminal",
        venue_name: "Terminal Abashidze",
        venue_address: "34 Irakli Abashidze St, Tbilisi",
        latitude: 41.7082,
        longitude: 44.7568,
        starts_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
        max_seats: 6,
        status: "scheduled",
        created_at: ago(90),
      },
    ],
    meetupAttendees: [
      { meetup_id: "60000000-0000-0000-0000-000000000001", user_id: P(1), rsvp_status: "going", checked_in_at: null },
      { meetup_id: "60000000-0000-0000-0000-000000000001", user_id: P(2), rsvp_status: "going", checked_in_at: null },
      { meetup_id: "60000000-0000-0000-0000-000000000002", user_id: P(4), rsvp_status: "going", checked_in_at: null },
      { meetup_id: "60000000-0000-0000-0000-000000000002", user_id: P(6), rsvp_status: "going", checked_in_at: null },
    ],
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

function authorsFor(userIds: (string | null)[], db: DB) {
  const ids = new Set(userIds.filter(Boolean));
  const out: Row[] = PERSONAS.filter((x) => ids.has(x.id)).map((x) => ({ ...x, avatar_url: null, is_persona: true }));
  if (ids.has(ME)) out.push({ id: ME, name: db.me["display_name"], initials: null, avatar_url: db.me["avatar_url"] ?? null, hue: 30, is_persona: false });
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
  if (parts[0] === "users" && parts[1] && !parts[2] && method === "GET") {
    if (parts[1] === ME) {
      const bio = typeof db.me["bio"] === "string" && db.me["bio"].trim() ? db.me["bio"].trim() : null;
      return { id: ME, display_name: db.me["display_name"], avatar_url: db.me["avatar_url"] ?? null, bio, interests: db.me["interests"] ?? [] };
    }
    const persona = PERSONAS.find((x) => x.id === parts[1]) ?? fail(404, "not found");
    return { id: persona.id, display_name: persona.name, avatar_url: null, bio: null, interests: [] };
  }
  if (p === "/notifications" && method === "GET") return { spaces: [], total: 0 };
  if (p === "/me/notifications" && method === "PATCH") {
    Object.assign(db.me, must(parseNotificationSettings(body)));
    return done({ ok: true });
  }
  if (p === "/me/password" && method === "POST") fail(400, "The test account has no password. Create a real account to set one.");
  if (p === "/me/sessions/revoke-others" && method === "POST") return { ended: 0 };
  if (p === "/me/avatar" && method === "POST") {
    const dataUrl = (body as { data_url?: unknown } | undefined)?.data_url;
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/jpeg;base64,")) fail(400, "This photo can't be used. Try another one.");
    db.me["avatar_url"] = dataUrl;
    return done({ avatar_url: dataUrl });
  }
  if (p === "/me/avatar" && method === "DELETE") { db.me["avatar_url"] = null; return done({ ok: true }); }
  if (p === "/me" && method === "PATCH") {
    const update = must(parseProfilePatch(body));
    if (update.onboarded && !update.birth_date && !db.me["birth_date"]) fail(400, "Enter your date of birth");
    Object.assign(db.me, update);
    if (db.me["onboarded"]) {
      for (const s of SPACES) {
        if (!db.me["intentions"].includes(s.mode) || db.members.includes(s.id) || db.exits.includes(s.id)) continue;
        db.members.push(s.id);
        const intro = (db.me["bio"] as string | null)?.trim();
        if (intro) db.messages.push({ id: uuid(), space_id: s.id, user_id: ME, kind: "intro", body: intro, created_at: now() });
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
      const inNetwork = (x: Row) => x["user_id"] === ME || network.has(x["user_id"]);
      const rows = db.posts
        .filter((x) => x["mode"] === mode && inNetwork(x) === (scope === "in") && (!before || olderThan(x, before)))
        .sort(byNewest);
      const items = rows.slice(0, limit).map((x) => withCursor({
        ...x,
        like_count: db.likes.filter((l) => l.post_id === x["id"]).length,
        liked: db.likes.some((l) => l.post_id === x["id"] && l.user_id === ME),
        comments: db.comments.filter((c) => c["post_id"] === x["id"]).sort(byOldest),
      }));
      const authors = authorsFor(items.flatMap((x) => [x["user_id"], ...x["comments"].map((c: Row) => c["user_id"])]), db);
      return { items, authors, next: rows.length > limit ? items[items.length - 1]!["cursor"] : null };
    }
    if (!id && method === "POST") {
      const post = must(parseNewPost(body));
      if (!db.me["intentions"].includes(post.mode)) fail(403, "Choose this intention in your profile first");
      const nid = uuid();
      db.posts.push({ id: nid, mode: post.mode, user_id: ME, tag: post.tag, body: post.body, created_at: now() });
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
      db.comments.push({ id: uuid(), post_id: id, user_id: ME, body: text, created_at: now() });
      return done({ ok: true });
    }
  }

  if (parts[0] === "translate" && method === "POST") {
    const parsed = must(parseTranslate(body));
    const hasGeorgian = /[\u10A0-\u10FF\u1C90-\u1CBF]/.test(parsed.text);
    const hasCyrillic = /[\u0400-\u04FF]/.test(parsed.text);
    const sourceLang = hasGeorgian ? "ka" : hasCyrillic ? "ru" : "en";
    if (sourceLang === parsed.targetLang) {
      return done({
        translatedText: parsed.text,
        sourceLang,
        alreadyInTargetLang: true,
        cached: false,
      });
    }
    return done({
      translatedText: `[${parsed.targetLang.toUpperCase()} preview] ${parsed.text}`,
      sourceLang,
      alreadyInTargetLang: false,
      cached: false,
    });
  }

  if (parts[0] === "matching" && parts[1] === "request" && method === "POST") {
    const mode = body && typeof body === "object" && isMode((body as Row)["mode"]) ? (body as Row)["mode"] : "friendship";
    const match = SPACES.find((s) => s.mode === mode && !db.members.includes(s.id) && !db.exits.includes(s.id));
    if (match) {
      db.members.push(match.id);
      const { persona_ids, ...spaceInfo } = match;
      return done({
        ok: true,
        request: { mode, status: "matched", matched_space_id: match.id },
        matchedSpaces: [{ ...spaceInfo, member_count: persona_ids.length + 1 }],
        queued: false,
        matchingConfigured: false,
      });
    }
    return done({
      ok: true,
      request: { mode, status: "pending" },
      matchedSpaces: [],
      queued: true,
      matchingConfigured: false,
    });
  }

  if (parts[0] === "spaces") {
    const id = parts[1];
    if (!id) return SPACES.filter((s) => db.members.includes(s.id)).map(({ persona_ids, ...s }) => ({ ...s, member_count: persona_ids.length + 1 }));
    member(id);
    const space = SPACES.find((s) => s.id === id)!;
    const { persona_ids, ...spaceInfo } = space;
    if (!parts[2]) return { space: spaceInfo, memberIds: [...persona_ids, ME], authors: authorsFor([...persona_ids, ME], db) };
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
      return { items, authors: authorsFor(items.map((m) => m["user_id"]), db), hasMore };
    }
    if (parts[2] === "messages") {
      const msg = must(parseMessage(body));
      const nid = uuid();
      db.messages.push({ id: nid, space_id: id, user_id: ME, kind: msg.kind, body: msg.body, created_at: now() });
      return done({ id: nid });
    }
    if (parts[2] === "games" && method === "GET") {
      const items: Row[] = db.games.filter((g) => g["space_id"] === id).sort(byNewest).slice(0, 30)
        .map((g) => ({ ...g, votes: db.votes.filter((v) => v["game_id"] === g["id"]).map((v) => ({ user_id: v["user_id"], choice: v["choice"] })) }));
      return { items, authors: authorsFor(items.map((g) => g["user_id"]), db) };
    }
    if (parts[2] === "games") {
      const game = must(parseNewGame(body));
      const g: Row = { id: uuid(), space_id: id, user_id: ME, type: game.type, options: game.options, revealed: false, lie_index: game.type === "two_truths" ? game.lie_index : null, created_at: now() };
      db.games.push(g);
      // Sample members vote right away, so a new game has some answers.
      space.persona_ids.forEach((pid, i) => db.votes.push({ game_id: g["id"], user_id: pid, choice: (i + game.options.length - 1) % game.options.length }));
      return done({ ok: true });
    }
    if (parts[2] === "ai-meetup-suggestions" && method === "POST") {
      const ev = DEMO_EVENTS.find((e) => e.intention === space.mode) ?? DEMO_EVENTS[0]!;
      const partner = (space.recommended_partners ?? DEMO_PARTNERS)[0] ?? DEMO_PARTNERS[0]!;
      const hooks = (db.me["interests"] as string[]).length ? (db.me["interests"] as string[]).slice(0, 2) : ["coffee", space.mode];
      const suggestions = [
        {
          suggestion_type: "event",
          partner_id: ev.partner_id,
          event_id: ev.event_id,
          title: ev.title,
          intention: ev.intention,
          city: ev.city,
          venue_name: ev.venue_name,
          venue_address: ev.venue_address,
          district: ev.district,
          suggested_starts_at: ev.starts_at,
          max_seats: ev.max_seats,
          why_it_fits: `Matches your Space's shared focus on ${hooks.join(" & ")} at ${ev.venue_name} in ${ev.district}.`,
          suggested_activity: ev.activity_hint,
          source: "smart_fallback",
        },
        {
          suggestion_type: "venue",
          partner_id: partner.partner_id,
          event_id: null,
          title: space.mode === "collaboration" ? `${partner.name} Builders Table` : `${partner.name} Coffee Circle`,
          intention: space.mode,
          city: partner.city,
          venue_name: partner.name,
          venue_address: partner.address,
          district: partner.district,
          suggested_starts_at: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString(),
          max_seats: 6,
          why_it_fits: `Curated ${partner.district} partner venue ideal for a 4–6 person ${space.mode} meetup.`,
          suggested_activity: space.mode === "collaboration" ? "45-min founder sprint + coffee" : "Casual coffee & icebreaker table",
          source: "smart_fallback",
        },
      ];
      let postedId: string | null = null;
      if (body && typeof body === "object" && (body as Row)["post_to_chat"] === true && suggestions[0]) {
        postedId = uuid();
        db.messages.push({
          id: postedId,
          space_id: id,
          user_id: null,
          kind: "guide",
          body: `SEE Guide idea: ${suggestions[0].title} at ${suggestions[0].venue_name} (${suggestions[0].district}). ${suggestions[0].why_it_fits}`,
          created_at: now(),
        });
      }
      return done({
        suggestions,
        context: {
          intention: space.mode,
          shared_ground_pct: 89,
          shared_hooks: hooks,
          suggested_slots: [{ slot: "weekday_evening", starts_at: suggestions[1]!.suggested_starts_at }],
        },
        posted_message_id: postedId,
      });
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
  if (parts[0] === "partners" && method === "GET") {
    const city = (query.get("city") ?? "Tbilisi").toLowerCase();
    const intention = query.get("intention");
    const items = DEMO_PARTNERS.filter(
      (x) => x.city.toLowerCase() === city && (!intention || x.supported_intentions.includes(intention)),
    );
    return { items };
  }

  const formatMeetup = (m: Row): Row => {
    const attendees = db.meetupAttendees.filter(
      (a) => a["meetup_id"] === m["id"] && (a["rsvp_status"] === "going" || a["rsvp_status"] === "checked_in"),
    );
    const mine = db.meetupAttendees.find((a) => a["meetup_id"] === m["id"] && a["user_id"] === ME);
    return {
      ...m,
      attendees: attendees.map((a) => ({
        user_id: a["user_id"],
        rsvp_status: a["rsvp_status"],
        checked_in_at: a["checked_in_at"] ?? null,
      })),
      attendee_count: attendees.length,
      seats_left: Math.max(0, Number(m["max_seats"]) - attendees.length),
      my_rsvp: mine ? mine["rsvp_status"] : null,
    };
  };

  if (parts[0] === "meetups") {
    const id = parts[1];
    if (id === "ai-recommendations" && method === "GET") {
      const intention = query.get("intention");
      const allowed = intention ? [intention] : (db.me["intentions"] as string[]).length ? (db.me["intentions"] as string[]) : ["friendship", "collaboration"];
      const open = db.meetups
        .filter((m) => m["space_id"] === null && m["status"] === "scheduled" && allowed.includes(m["intention"]))
        .map(formatMeetup)
        .find((m) => m.seats_left > 0 && m.my_rsvp !== "going");
      const recs: Row[] = [];
      if (open) {
        recs.push({
          id: `join:${open.id}`,
          kind: "join_table",
          meetup_id: open.id,
          event_id: null,
          partner_id: open.partner_id ?? null,
          title: open.title,
          intention: open.intention,
          city: open.city,
          district: open.district ?? null,
          venue_name: open.venue_name,
          venue_address: open.venue_address ?? null,
          starts_at: open.starts_at,
          max_seats: open.max_seats,
          attendee_count: open.attendee_count,
          seats_left: open.seats_left,
          why_it_fits: `Open ${open.max_seats}-seat table in ${open.district ?? open.city} with ${open.seats_left} seats left.`,
          suggested_activity: open.description || `Join ${open.attendee_count} others at ${open.venue_name}`,
        });
      }
      for (const ev of DEMO_EVENTS.filter((e) => allowed.includes(e.intention))) {
        if (recs.length >= 2) break;
        recs.push({
          id: `event:${ev.event_id}`,
          kind: "host_event",
          meetup_id: null,
          event_id: ev.event_id,
          partner_id: ev.partner_id,
          title: ev.title,
          intention: ev.intention,
          city: ev.city,
          district: ev.district,
          venue_name: ev.venue_name,
          venue_address: ev.venue_address,
          starts_at: ev.starts_at,
          max_seats: ev.max_seats,
          why_it_fits: `Curated Tbilisi spot in ${ev.district} for a 4–${ev.max_seats} person table.`,
          suggested_activity: ev.activity_hint,
        });
      }
      return { items: recs };
    }
    if (!id && method === "GET") {
      const spaceId = query.get("spaceId");
      const scope = query.get("scope") ?? (spaceId ? "space" : "feed");
      const intention = query.get("intention");
      const city = query.get("city");
      if (scope === "space") {
        const sid = spaceId ?? fail(404, "not found");
        member(sid);
      }
      const items = db.meetups
        .filter((m) =>
          scope === "space"
            ? m["space_id"] === spaceId
            : m["space_id"] === null &&
              m["status"] === "scheduled" &&
              (!intention || m["intention"] === intention) &&
              (!city || String(m["city"]).toLowerCase() === city.toLowerCase()),
        )
        .sort((a, b) => String(a["starts_at"]).localeCompare(String(b["starts_at"])))
        .map(formatMeetup);
      const authors = authorsFor(
        items.flatMap((m) => [m.creator_user_id, ...m.attendees.map((a: Row) => a["user_id"])]),
        db,
      );
      return { items, authors };
    }

    if (!id && method === "POST") {
      const parsed = must(parseNewMeetup(body));
      let intention = parsed.intention;
      if (parsed.space_id) {
        member(parsed.space_id);
        const space = SPACES.find((s) => s.id === parsed.space_id);
        const rawObj = body && typeof body === "object" ? (body as Row) : {};
        if (space && rawObj["intention"] === undefined) intention = space.mode as typeof intention;
      }
      const nid = uuid();
      const meetup: Row = {
        id: nid,
        space_id: parsed.space_id,
        creator_user_id: ME,
        title: parsed.title,
        description: parsed.description,
        intention,
        city: parsed.city,
        district: parsed.district,
        partner_id: parsed.partner_id,
        venue_name: parsed.venue_name,
        venue_address: parsed.venue_address,
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        starts_at: parsed.starts_at,
        max_seats: parsed.max_seats,
        status: "scheduled",
        created_at: now(),
      };
      db.meetups.push(meetup);
      db.meetupAttendees.push({ meetup_id: nid, user_id: ME, rsvp_status: "going", checked_in_at: null });
      let chatMessage: Row | null = null;
      if (parsed.space_id) {
        chatMessage = {
          id: uuid(),
          space_id: parsed.space_id,
          user_id: ME,
          kind: "meetup",
          meetup_id: nid,
          body: `Planned an IRL meetup: ${parsed.title} at ${parsed.venue_name}`,
          created_at: now(),
        };
        db.messages.push(chatMessage);
      }
      return done({ meetup: formatMeetup(meetup), message: chatMessage });
    }

    if (id && parts[2] === "rsvp" && method === "POST") {
      const m = db.meetups.find((x) => x["id"] === id) ?? fail(404, "not found");
      if (m["space_id"]) member(m["space_id"]);
      const status = must(parseMeetupRsvp(body));
      const othersGoing = db.meetupAttendees.filter(
        (a) => a["meetup_id"] === id && a["user_id"] !== ME && (a["rsvp_status"] === "going" || a["rsvp_status"] === "checked_in"),
      ).length;
      if (status === "going" && othersGoing >= Number(m["max_seats"])) fail(409, "This meetup is full");
      const existing = db.meetupAttendees.find((a) => a["meetup_id"] === id && a["user_id"] === ME);
      if (existing) {
        existing["rsvp_status"] = status;
        if (status === "cancelled") existing["checked_in_at"] = null;
      } else {
        db.meetupAttendees.push({ meetup_id: id, user_id: ME, rsvp_status: status, checked_in_at: null });
      }
      return done({ ok: true, meetup: formatMeetup(m) });
    }

    if (id && parts[2] === "checkin" && method === "POST") {
      const m = db.meetups.find((x) => x["id"] === id) ?? fail(404, "not found");
      if (m["space_id"]) member(m["space_id"]);
      const othersGoing = db.meetupAttendees.filter(
        (a) => a["meetup_id"] === id && a["user_id"] !== ME && (a["rsvp_status"] === "going" || a["rsvp_status"] === "checked_in"),
      ).length;
      if (othersGoing >= Number(m["max_seats"])) fail(409, "This meetup is full");
      const existing = db.meetupAttendees.find((a) => a["meetup_id"] === id && a["user_id"] === ME);
      if (existing) {
        existing["rsvp_status"] = "checked_in";
        existing["checked_in_at"] = existing["checked_in_at"] ?? now();
      } else {
        db.meetupAttendees.push({ meetup_id: id, user_id: ME, rsvp_status: "checked_in", checked_in_at: now() });
      }
      return done({ ok: true, meetup: formatMeetup(m) });
    }
  }

  return fail(404, "not found");
}
