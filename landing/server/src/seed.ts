import type pg from "pg";
import { encrypt, messageAad, type KeyRing } from "./crypto.ts";

// Demo content: two sample Spaces with sample members, chat and posts, so new users don't land
// in an empty app. Runs on every start and only adds what is missing (fixed ids).
// Sample members are users with is_demo = true: they can't sign in.

const U = (n: number) => `10000000-0000-0000-0000-00000000000${n}`;
const FRIEND = "20000000-0000-0000-0000-000000000001";
const COLLAB = "20000000-0000-0000-0000-000000000002";
const ROOM_FRIEND = "21000000-0000-0000-0000-000000000001";
const ROOM_COLLAB = "21000000-0000-0000-0000-000000000002";

const PEOPLE: [number, string, string][] = [
  [1, "Nino Beridze", "friendship"],
  [2, "Luka Kapanadze", "friendship"],
  [3, "Mariam Lomidze", "friendship"],
  [4, "Giorgi Tsiklauri", "collaboration"],
  [5, "Ana Javakhishvili", "collaboration"],
  [6, "Davit Maisuradze", "collaboration"],
  [7, "Elene Gordadze", "friendship,collaboration"],
  [8, "Tornike Kvirikashvili", "friendship,collaboration"],
];

const SPACES = [
  { id: FRIEND, room: ROOM_FRIEND, mode: "friendship", name: "Weekend Wanderers", members: [1, 2, 3],
    description: "A demo Space for people who like coffee walks, photo trips and good conversation." },
  { id: COLLAB, room: ROOM_COLLAB, mode: "collaboration", name: "Build Club", members: [4, 5, 6],
    description: "A demo Space for makers who want to ship a side project together." },
];

// [message n, room, sender (null = SEEGuide), minutes ago, text]
const MESSAGES: [number, string, number | null, number, string][] = [
  [1, ROOM_FRIEND, null, 180, "Welcome to Weekend Wanderers. This is a demo Space while we prepare your real match. Start with a hello and one thing that made you smile this week."],
  [2, ROOM_FRIEND, 1, 160, "Hi all! I found a new bakery near Rustaveli, anyone up for a Saturday morning walk?"],
  [3, ROOM_FRIEND, 2, 140, "Count me in. I can bring a pocket board game for after."],
  [4, ROOM_FRIEND, 3, 120, "Yes please. Also, has anyone tried the Two Truths game here yet?"],
  [5, ROOM_COLLAB, null, 240, "Welcome to Build Club. This is a demo Space. Share what you are building or what skill you want to put to work."],
  [6, ROOM_COLLAB, 4, 210, "Hey! I am prototyping a carbon tracker for students. Need someone strong on data."],
  [7, ROOM_COLLAB, 5, 180, "That is right up my alley. I can help with the model side."],
  [8, ROOM_COLLAB, 6, 150, "I can wire up the backend. Should we aim for a demo by next Friday?"],
];

// [post n, mode, author, tag, minutes ago, text]
const POSTS: [number, string, number, string, number, string][] = [
  [1, "friendship", 1, "Hangout", 60, "Planning a sunrise photo walk up to Narikala this Sunday. Slow pace, coffee after. Who is in?"],
  [2, "friendship", 2, "Games night", 300, "Hosting a small board game night on Thursday. Catan, Codenames and snacks. Beginners welcome."],
  [3, "friendship", 3, "Language", 1440, "Looking for a language exchange partner: my Korean for your Spanish or Italian."],
  [4, "collaboration", 4, "Project call", 120, "Building a carbon tracker for university students. Looking for a data person and a marketer."],
  [5, "collaboration", 5, "Co-founder", 480, "Data science student exploring edtech ideas. Want to meet people who like to validate fast."],
  [6, "collaboration", 6, "Hackathon", 1440, "Team forming for the December hackathon. I do full-stack; need design and pitch skills."],
  [7, "friendship", 7, "Pottery", 90, "Open studio night this Wednesday evening. We throw clay, nobody has to be good at it. Come say hello."],
  [8, "friendship", 8, "Running", 1200, "New to the city. Looking for people who want a slow running loop along the river twice a week."],
  [9, "collaboration", 7, "Co-founder", 180, "Design student looking for a technical co-founder for a campus accessibility app. I bring research and UI."],
  [10, "collaboration", 8, "Skill swap", 1560, "Offering help with Postgres and API design in exchange for honest product feedback from students."],
];

const id = (prefix: string, n: number) => `${prefix}-0000-0000-0000-${String(n).padStart(12, "0")}`;

export async function seedDemo(pool: pg.Pool, keys: KeyRing) {
  const q = (text: string, params: unknown[]) => pool.query(text, params);

  for (const [n, name, modes] of PEOPLE) {
    const slug = name.split(" ")[0]!.toLowerCase();
    await q(
      `INSERT INTO users (id, email, display_name, is_demo, onboarded, intentions)
       VALUES ($1, $2, $3, TRUE, TRUE, $4) ON CONFLICT DO NOTHING`,
      [U(n), `${slug}@demo.getseeapp.invalid`, name, modes.split(",")],
    );
  }

  for (const s of SPACES) {
    await q(
      `INSERT INTO match_groups (id, goal_type, name, description, is_demo, status) VALUES ($1, $2, $3, $4, TRUE, 'active')
       ON CONFLICT (id) DO NOTHING`,
      [s.id, s.mode, s.name, s.description],
    );
    await q(`INSERT INTO chat_rooms (id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [s.room, s.id]);
    for (const m of s.members) {
      await q(
        `INSERT INTO group_members (group_id, user_id, consent_status, consented_at, member_status)
         VALUES ($1, $2, 'accepted', now(), 'active') ON CONFLICT DO NOTHING`,
        [s.id, U(m)],
      );
    }
  }

  for (const [n, room, sender, minutes, text] of MESSAGES) {
    const messageId = id("30000000", n);
    const e = encrypt(keys, text, messageAad(room, messageId));
    await q(
      `INSERT INTO messages (id, room_id, sender_id, sender_type, message_type, body_encrypted, encryption_iv, encryption_tag, encryption_key_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - make_interval(mins => $10)) ON CONFLICT (id) DO NOTHING`,
      [messageId, room, sender ? U(sender) : null, sender ? "user" : "ai_agent", sender ? "text" : "icebreaker", e.body, e.iv, e.tag, e.keyId, minutes],
    );
  }

  for (const [n, mode, author, tag, minutes, text] of POSTS) {
    await q(
      `INSERT INTO posts (id, mode, author_id, tag, body, created_at) VALUES ($1, $2, $3, $4, $5, now() - make_interval(mins => $6))
       ON CONFLICT (id) DO NOTHING`,
      [id("40000000", n), mode, U(author), tag, text, minutes],
    );
  }
  await q(
    `INSERT INTO post_comments (id, post_id, author_id, body, created_at) VALUES
       ($1, $2, $3, 'I am in, if it is not raining!', now() - interval '50 minutes'),
       ($4, $5, $6, 'Sent you a message in Build Club.', now() - interval '60 minutes')
     ON CONFLICT (id) DO NOTHING`,
    [id("41000000", 1), id("40000000", 1), U(3), id("41000000", 2), id("40000000", 4), U(5)],
  );
}
