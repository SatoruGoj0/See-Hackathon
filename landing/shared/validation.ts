// Rules for everything users type in: length limits, allowed values, and how each request body
// is checked. The server, the test account and the forms all use this file, so a rule changes
// in one place.

export const MODES = ["friendship", "collaboration"] as const;
export type Mode = (typeof MODES)[number];

export const LIMITS = {
  displayName: 80,
  bio: 500,
  university: 120,
  city: 120,
  interest: 40,
  interests: 12,
  postBody: 1500,
  postTag: 30,
  comment: 800,
  message: 2000,
  gameOption: 200,
  meetupTitle: 120,
  meetupDescription: 500,
  meetupLocation: 160,
  meetupAddress: 240,
  meetupDistrict: 120,
  meetupSeatsMin: 4,
  meetupSeatsMax: 6,
  ageMin: 16,
  ageMax: 120,
  email: 254,
  passwordMin: 10,
  passwordMax: 200,
  /** Uploaded profile photo: the app sends a 512×512 JPEG, the server accepts up to this size. */
  avatarBytes: 512 * 1024,
  avatarSide: 2048,
} as const;

export const PAGE = { posts: 20, postsMax: 50, messages: 50, messagesMax: 200 } as const;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const err = <T = never>(error: string): Result<T> => ({ ok: false, error });

type Input = Record<string, unknown>;
const asInput = (v: unknown): Input => (v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {});
const has = (b: Input, key: string) => Object.prototype.hasOwnProperty.call(b, key);

export const isMode = (v: unknown): v is Mode => typeof v === "string" && (MODES as readonly string[]).includes(v);

/** Trimmed string cut to `max` characters; anything that is not a string becomes "". */
export const cleanText = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function normalizeInterests(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const interest = item.trim().replace(/\s+/g, " ").slice(0, LIMITS.interest);
    const key = interest.toLocaleLowerCase();
    if (!interest || seen.has(key)) continue;
    seen.add(key);
    out.push(interest);
    if (out.length === LIMITS.interests) break;
  }
  return out;
}

// Saved for recommendations; the app doesn't sort anything by them yet.
export function normalizeCity(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim().replace(/\s+/g, " ").slice(0, LIMITS.city) || null;
}

export const internationalOptIn = (value: unknown): boolean => value === true;

export function normalizeIntentions(value: unknown): Mode[] {
  return Array.isArray(value) ? [...new Set(value.filter(isMode))] : [];
}

// ---------- Accounts ----------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercased, trimmed email, or null if it doesn't look like an email. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= LIMITS.email && EMAIL_RE.test(email) ? email : null;
}

export function parseCredentials(input: unknown): Result<{ email: string; password: string }> {
  const b = asInput(input);
  const email = normalizeEmail(b["email"]);
  const password = typeof b["password"] === "string" ? b["password"] : "";
  if (!email) return err("Enter a valid email");
  if (!password) return err("Enter your password");
  return ok({ email, password });
}

export function parseRegistration(input: unknown): Result<{ email: string; password: string; display_name: string }> {
  const b = asInput(input);
  const email = normalizeEmail(b["email"]);
  const password = typeof b["password"] === "string" ? b["password"] : "";
  if (!email) return err("Enter a valid email");
  const valid = parseNewPassword(password);
  if (!valid.ok) return valid;
  const display_name = cleanText(b["display_name"], LIMITS.displayName) || email.split("@")[0]!.slice(0, LIMITS.displayName);
  return ok({ email, password, display_name });
}

export function parseNewPassword(value: unknown): Result<string> {
  const password = typeof value === "string" ? value : "";
  if (password.length < LIMITS.passwordMin) return err(`Use at least ${LIMITS.passwordMin} characters for the password`);
  if (password.length > LIMITS.passwordMax) return err(`Use at most ${LIMITS.passwordMax} characters for the password`);
  return ok(password);
}

/** Token from an email link: 64 hex characters. */
export const isEmailToken = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

/** Full years between a YYYY-MM-DD birth date and `today`. */
export function ageOn(birthDate: string, today: Date = new Date()): number {
  const [y, m, d] = birthDate.split("-").map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  const month = today.getUTCMonth() + 1;
  if (month < m || (month === m && today.getUTCDate() < d)) age--;
  return age;
}

/** A real calendar date in YYYY-MM-DD for someone between ageMin and ageMax years old. */
export function parseBirthDate(value: unknown, today: Date = new Date()): Result<string> {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return err("Enter your date of birth");
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return err("Enter your date of birth");
  const age = ageOn(value, today);
  if (age < LIMITS.ageMin) return err(`You need to be at least ${LIMITS.ageMin} to join SEE`);
  if (age > LIMITS.ageMax) return err("Enter your date of birth");
  return ok(value);
}

export type ProfileUpdate = {
  display_name?: string;
  bio?: string | null;
  birth_date?: string;
  is_student?: boolean;
  university?: string | null;
  interests?: string[];
  city?: string | null;
  connect_internationally?: boolean;
  intentions?: Mode[];
  onboarded?: true;
  space_tour_done?: true;
};

/** PATCH /me body → the fields to update. Unknown keys are ignored. */
export function parseProfilePatch(input: unknown): Result<ProfileUpdate> {
  const b = asInput(input);
  const u: ProfileUpdate = {};
  if (has(b, "display_name")) u.display_name = cleanText(b["display_name"], LIMITS.displayName) || "SEE member";
  if (has(b, "bio")) u.bio = cleanText(b["bio"], LIMITS.bio) || null;
  if (has(b, "birth_date")) {
    const birth = parseBirthDate(b["birth_date"]);
    if (!birth.ok) return birth;
    u.birth_date = birth.value;
  }
  if (has(b, "is_student")) u.is_student = Boolean(b["is_student"]);
  if (has(b, "university")) u.university = cleanText(b["university"], LIMITS.university) || null;
  if (has(b, "interests")) u.interests = normalizeInterests(b["interests"]);
  if (has(b, "city")) u.city = normalizeCity(b["city"]);
  if (has(b, "connect_internationally")) u.connect_internationally = internationalOptIn(b["connect_internationally"]);
  if (has(b, "intentions")) {
    const list = normalizeIntentions(b["intentions"]);
    if (!list.length) return err("Choose at least one intention");
    u.intentions = list;
  }
  if (b["onboarded"] === true) u.onboarded = true;
  if (b["space_tour_done"] === true) u.space_tour_done = true;
  return ok(u);
}

export function parseNewPost(input: unknown): Result<{ mode: Mode; body: string; tag: string }> {
  const b = asInput(input);
  const body = cleanText(b["body"], LIMITS.postBody);
  const mode = b["mode"];
  if (!isMode(mode)) return err("Choose a feed");
  if (!body) return err("Write something first");
  return ok({ mode, body, tag: cleanText(b["tag"], LIMITS.postTag) });
}

export function parseComment(input: unknown): Result<{ body: string }> {
  const body = cleanText(asInput(input)["body"], LIMITS.comment);
  return body ? ok({ body }) : err("Write a comment first");
}

export function parseMessage(input: unknown): Result<{ body: string; kind: "text" | "guide" }> {
  const b = asInput(input);
  const body = cleanText(b["body"], LIMITS.message);
  return body ? ok({ body, kind: b["kind"] === "guide" ? "guide" : "text" }) : err("Write a message first");
}

export const TRANSLATE_LANGS = ["en", "ka", "ru"] as const;
export type TranslateLang = (typeof TRANSLATE_LANGS)[number];
export const isTranslateLang = (v: unknown): v is TranslateLang =>
  typeof v === "string" && (TRANSLATE_LANGS as readonly string[]).includes(v);

export function parseTranslate(input: unknown): Result<{ text: string; targetLang: TranslateLang }> {
  const b = asInput(input);
  const text = cleanText(b["text"], LIMITS.message);
  if (!text) return err("Write something to translate");
  const rawLang = b["targetLang"] ?? b["target_lang"] ?? "en";
  const targetLang = typeof rawLang === "string" ? rawLang.trim().toLowerCase() : rawLang;
  if (!isTranslateLang(targetLang)) return err("Choose English, Georgian, or Russian");
  return ok({ text, targetLang });
}

export type NewGame =
  | { type: "two_truths"; options: string[]; lie_index: number }
  | { type: "would_you_rather"; options: string[] };

export function parseNewGame(input: unknown): Result<NewGame> {
  const b = asInput(input);
  const options = Array.isArray(b["options"]) ? b["options"].map((o) => cleanText(o, LIMITS.gameOption)) : [];
  if (b["type"] === "two_truths") {
    const lie = Number(b["lie_index"]);
    if (options.length !== 3 || options.some((o) => !o) || ![0, 1, 2].includes(lie)) return err("Write three statements and mark the lie");
    return ok({ type: "two_truths", options, lie_index: lie });
  }
  if (b["type"] === "would_you_rather") {
    if (options.length !== 2 || options.some((o) => !o)) return err("Two options needed");
    return ok({ type: "would_you_rather", options });
  }
  return err("Unknown game type");
}

export function parseVoteChoice(input: unknown, optionCount: number): Result<number> {
  const choice = Number(asInput(input)["choice"]);
  return Number.isInteger(choice) && choice >= 0 && choice < optionCount ? ok(choice) : err("Pick one of the options");
}

export const RSVP_STATUSES = ["going", "checked_in", "cancelled"] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export type NewMeetupInput = {
  space_id: string | null;
  title: string;
  description: string;
  intention: Mode;
  city: string;
  district: string | null;
  partner_id: string | null;
  venue_name: string;
  venue_address: string | null;
  latitude: number | null;
  longitude: number | null;
  starts_at: string;
  max_seats: number;
};

const UUID_STRING_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const optionalCoord = (v: unknown, min: number, max: number): number | null | "invalid" => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : "invalid";
};

export function parseNewMeetup(input: unknown): Result<NewMeetupInput> {
  const b = asInput(input);
  const rawSpaceId = typeof b["space_id"] === "string" ? b["space_id"].trim() : "";
  if (rawSpaceId && !UUID_STRING_RE.test(rawSpaceId)) return err("Invalid Space");
  const space_id = rawSpaceId || null;

  const title = cleanText(b["title"], LIMITS.meetupTitle);
  const description = cleanText(b["description"], LIMITS.meetupDescription);
  const intention = b["intention"] === undefined ? "friendship" : b["intention"];
  if (!isMode(intention)) return err("Choose friendship or collaboration");

  const city = cleanText(b["city"], LIMITS.city) || "Tbilisi";
  const district = cleanText(b["district"], LIMITS.meetupDistrict) || null;
  const partner_id = cleanText(b["partner_id"], 120) || null;

  const venue_name = cleanText(b["venue_name"] ?? b["location_name"], LIMITS.meetupLocation);
  const venue_address = cleanText(b["venue_address"] ?? b["address"], LIMITS.meetupAddress) || null;
  const latitude = optionalCoord(b["latitude"], -90, 90);
  const longitude = optionalCoord(b["longitude"], -180, 180);
  if (latitude === "invalid" || longitude === "invalid") return err("Invalid venue coordinates");

  const rawDate =
    typeof b["starts_at"] === "string"
      ? b["starts_at"].trim()
      : typeof b["scheduled_at"] === "string"
        ? b["scheduled_at"].trim()
        : "";
  const ms = Date.parse(rawDate);

  const seatsRaw = b["max_seats"] === undefined ? LIMITS.meetupSeatsMax : Number(b["max_seats"]);
  if (!Number.isInteger(seatsRaw) || seatsRaw < LIMITS.meetupSeatsMin || seatsRaw > LIMITS.meetupSeatsMax) {
    return err(`Seats must be between ${LIMITS.meetupSeatsMin} and ${LIMITS.meetupSeatsMax}`);
  }

  if (!title) return err("Give the meetup a title");
  if (!venue_name) return err("Add a venue or place");
  if (!rawDate || Number.isNaN(ms)) return err("Choose a valid date and time");

  return ok({
    space_id,
    title,
    description,
    intention,
    city,
    district,
    partner_id,
    venue_name,
    venue_address,
    latitude,
    longitude,
    starts_at: new Date(ms).toISOString(),
    max_seats: seatsRaw,
  });
}

export function parseMeetupRsvp(input: unknown): Result<"going" | "cancelled"> {
  const b = asInput(input);
  const raw = b["status"] ?? b["rsvp_status"];
  if (raw === "going") return ok("going");
  if (raw === "cancelled" || raw === "declined" || raw === "leave") return ok("cancelled");
  return err("Choose going or cancelled");
}

export function parseMatchRequest(
  input: unknown,
): Result<{ mode: Mode; min_group_size: number; max_group_size: number }> {
  const b = asInput(input);
  const mode = b["mode"];
  if (!isMode(mode)) return err("Choose friendship or collaboration");
  const minRaw = b["min_group_size"] === undefined ? 2 : Number(b["min_group_size"]);
  const maxRaw = b["max_group_size"] === undefined ? 6 : Number(b["max_group_size"]);
  if (!Number.isInteger(minRaw) || minRaw < 2 || minRaw > 6) return err("Minimum group size must be 2 to 6");
  if (!Number.isInteger(maxRaw) || maxRaw < minRaw || maxRaw > 6) return err("Maximum group size must be between minimum and 6");
  return ok({ mode, min_group_size: minRaw, max_group_size: maxRaw });
}

/** Page size from a query string value, clamped to [1, max]. */
export function parseLimit(value: unknown, fallback: number, max: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

export type FeedScope = "in" | "out";
export const isFeedScope = (v: unknown): v is FeedScope => v === "in" || v === "out";

// ---------- Cursors ----------
// A cursor marks where the previous page ended: "<time with microseconds>~<id>".
// The server creates it and the app sends it back as is.
const CURSOR_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const CURSOR_ID = /^[A-Za-z0-9-]{1,64}$/;

export const makeCursor = (ts: string, id: string) => `${ts}~${id}`;

export function parseCursor(value: unknown): { ts: string; id: string } | null {
  if (typeof value !== "string") return null;
  const i = value.lastIndexOf("~");
  if (i <= 0) return null;
  const ts = value.slice(0, i);
  const id = value.slice(i + 1);
  return CURSOR_TS.test(ts) && CURSOR_ID.test(id) ? { ts, id } : null;
}

// ---------- Settings ----------
export const NOTIFICATION_SETTINGS = ["notify_messages", "notify_meetups", "notify_spaces", "email_new_space", "email_digest"] as const;
export type NotificationSettings = Record<(typeof NOTIFICATION_SETTINGS)[number], boolean>;

/** Notification choices: only the known switches, only true or false. */
export function parseNotificationSettings(input: unknown): Result<Partial<NotificationSettings>> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Nothing to save" };
  const out: Partial<NotificationSettings> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!(NOTIFICATION_SETTINGS as readonly string[]).includes(key)) return { ok: false, error: `Unknown setting: ${key}` };
    if (typeof value !== "boolean") return { ok: false, error: `${key} must be on or off` };
    out[key as keyof NotificationSettings] = value;
  }
  if (!Object.keys(out).length) return { ok: false, error: "Nothing to save" };
  return { ok: true, value: out };
}
