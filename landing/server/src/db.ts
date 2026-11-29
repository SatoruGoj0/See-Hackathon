import type pg from "pg";
import {
  cleanText,
  internationalOptIn,
  LIMITS,
  normalizeCity,
  normalizeIntentions,
  normalizeInterests,
  type FeedScope,
  type Mode,
  type ProfileUpdate,
} from "../../shared/validation.ts";

/** SQL expression for a keyset pagination cursor (see parseCursor in shared/validation.ts). */
export const cursorSql = (alias: string) =>
  `to_char(${alias}.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '~' || ${alias}.id`;

export type AuthorRow = {
  id: string;
  name: string;
  initials: string | null;
  avatar_url: string | null;
  hue: number;
  is_persona: boolean;
};

export type PublicProfile = {
  id: string;
  display_name: string;
  avatar_url: string | null;
  bio: string | null;
  interests: string[];
};

export type UserRecord = {
  id: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  bio: string | null;
  age: number | null;
  is_student: boolean | null;
  university: string | null;
  intentions: Mode[];
  interests: string[];
  city: string | null;
  connect_internationally: boolean;
  onboarded: boolean;
  space_tour_done: boolean;
};

export type CreateSpaceInput = {
  name: string;
  mode: Mode;
  description?: string;
  city?: string | null;
  isDemo?: boolean;
  personaIds?: string[];
  memberIds?: string[];
  matchScore?: number | null;
  matchReasons?: unknown[];
  recommendedPartners?: unknown[];
  maxMembers?: number;
  externalRoomId?: string | null;
  welcomeMessage?: string | null;
  postIntros?: boolean;
  respectExits?: boolean;
};

export type Queryable = Pick<pg.Pool, "query">;

export type EmailTokenPurpose = "verify_email" | "reset_password";
export type NotificationSetting = "notify_messages" | "notify_meetups" | "notify_spaces" | "email_new_space" | "email_digest";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Main database access layer for SEE.
 * Encapsulates all PostgreSQL reads, writes, and multi-table transactions used by the API,
 * matching integration, and chat integration.
 */
export function createDb(pool: pg.Pool) {
  const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], client: Queryable = pool) =>
    client.query<T>(text, params);

  /** Runs `fn` inside a database transaction, rolling back automatically on error. */
  async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  function formatUser(row: any): UserRecord {
    return {
      ...row,
      intentions: normalizeIntentions(row.intentions),
      interests: normalizeInterests(row.interests),
      city: normalizeCity(row.city),
      connect_internationally: internationalOptIn(row.connect_internationally),
    };
  }

  // ---------- Health ----------
  async function ping() {
    await q("SELECT 1");
  }

  // ---------- Auth & Sessions ----------
  /**
   * Finds or creates the account for a Google sign-in. Google has confirmed who owns the email.
   * If the email was registered with a password but never confirmed, whoever registered it may not
   * own it: the account is linked to Google, the password is removed and its sessions end.
   * A confirmed account just gets Google added and keeps its password.
   * Returns null when the email belongs to an account already linked to another Google account.
   */
  async function upsertGoogleUser(input: {
    googleSub: string;
    email: string;
    name?: string | null;
    picture?: string | null;
  }): Promise<{ id: string; onboarded: boolean } | null> {
    const email = input.email.trim().toLowerCase();
    const displayName = cleanText(input.name, LIMITS.displayName) || email.split("@")[0] || "SEE member";
    return withTx(async (client) => {
      const bySub = await q<{ id: string; onboarded: boolean }>(
        `UPDATE users SET avatar_url = CASE WHEN EXISTS (SELECT 1 FROM avatars a WHERE a.user_id = users.id) THEN avatar_url ELSE COALESCE($2, avatar_url) END,
           last_active_at = now() WHERE google_sub = $1 RETURNING id, onboarded`,
        [input.googleSub, input.picture ?? null],
        client,
      );
      if (bySub.rows[0]) return bySub.rows[0];

      const byEmail = await q<{ id: string; google_sub: string | null; had_password: boolean; verified: boolean }>(
        `SELECT id, google_sub, password_hash IS NOT NULL AS had_password, email_verified_at IS NOT NULL AS verified
         FROM users WHERE lower(email) = $1 FOR UPDATE`,
        [email],
        client,
      );
      const existing = byEmail.rows[0];
      if (existing) {
        if (existing.google_sub) return null;
        const dropPassword = existing.had_password && !existing.verified;
        const { rows } = await q<{ id: string; onboarded: boolean }>(
          `UPDATE users SET google_sub = $2, avatar_url = COALESCE(avatar_url, $3),
             email_verified_at = COALESCE(email_verified_at, now()),
             password_hash = CASE WHEN $4 THEN NULL ELSE password_hash END, last_active_at = now()
           WHERE id = $1 RETURNING id, onboarded`,
          [existing.id, input.googleSub, input.picture ?? null, dropPassword],
          client,
        );
        if (dropPassword) await q(`DELETE FROM sessions WHERE user_id = $1`, [existing.id], client);
        return rows[0]!;
      }

      const { rows } = await q<{ id: string; onboarded: boolean }>(
        `INSERT INTO users (google_sub, email, display_name, avatar_url, email_verified_at, last_active_at)
         VALUES ($1, $2, $3, $4, now(), now())
         RETURNING id, onboarded`,
        [input.googleSub, email, displayName, input.picture ?? null],
        client,
      );
      return rows[0]!;
    });
  }

  /** A new account with email and password. Returns null if the email is taken. */
  async function createPasswordUser(email: string, passwordHash: string, displayName: string): Promise<string | null> {
    const { rows } = await q<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name, last_active_at) VALUES ($1, $2, $3, now())
       ON CONFLICT DO NOTHING RETURNING id`,
      [email, passwordHash, displayName],
    );
    return rows[0]?.id ?? null;
  }

  async function findUserByEmail(email: string) {
    const { rows } = await q<{ id: string; email: string; password_hash: string | null; google_sub: string | null; onboarded: boolean }>(
      `SELECT id, email, password_hash, google_sub, onboarded FROM users WHERE lower(email) = $1`,
      [email],
    );
    return rows[0] ?? null;
  }

  /** Sign-in details for the profile screen; never sent to other services. */
  async function getAccountInfo(userId: string) {
    const { rows } = await q<{
      birth_date: string | null; has_password: boolean; has_google: boolean; email_verified: boolean;
      notify_messages: boolean; notify_meetups: boolean; notify_spaces: boolean; email_new_space: boolean; email_digest: boolean;
    }>(
      `SELECT to_char(birth_date, 'YYYY-MM-DD') AS birth_date, password_hash IS NOT NULL AS has_password,
              google_sub IS NOT NULL AS has_google, email_verified_at IS NOT NULL AS email_verified,
              notify_messages, notify_meetups, notify_spaces, email_new_space, email_digest
       FROM users WHERE id = $1`,
      [userId],
    );
    return rows[0] ?? null;
  }

  /** Notification choices. Column names come from parseNotificationSettings' fixed list. */
  async function updateNotificationSettings(userId: string, patch: Partial<Record<NotificationSetting, boolean>>) {
    const entries = Object.entries(patch);
    if (!entries.length) return;
    const sets = entries.map(([col], i) => `${col} = $${i + 2}`);
    await q(`UPDATE users SET ${sets.join(", ")} WHERE id = $1`, [userId, ...entries.map(([, v]) => v)]);
  }

  /** New password chosen in settings. Other sessions end; the current one stays. */
  async function changePassword(userId: string, passwordHash: string, keepSessionHash: string) {
    await withTx(async (client) => {
      await q(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, passwordHash], client);
      await q(`DELETE FROM sessions WHERE user_id = $1 AND token <> $2`, [userId, keepSessionHash], client);
    });
  }

  async function getPasswordHash(userId: string) {
    const { rows } = await q<{ password_hash: string | null }>(`SELECT password_hash FROM users WHERE id = $1`, [userId]);
    return rows[0]?.password_hash ?? null;
  }

  async function signOutOtherSessions(userId: string, keepSessionHash: string) {
    const res = await q(`DELETE FROM sessions WHERE user_id = $1 AND token <> $2`, [userId, keepSessionHash]);
    return res.rowCount ?? 0;
  }

  // ---------- Unread messages ----------
  async function markSpaceRead(spaceId: string, userId: string) {
    await q(`UPDATE space_members SET last_read_at = now() WHERE space_id = $1 AND user_id = $2`, [spaceId, userId]);
  }

  /**
   * For each of the member's Spaces: how many messages others wrote since they last read it,
   * and the latest one (for a notification). Messages before "clear chat" don't count.
   */
  async function getUnreadSummary(userId: string) {
    const { rows } = await q<{
      space_id: string; name: string; mode: Mode; kind: "group" | "meetup"; unread: number;
      last_id: string | null; last_kind: string | null; last_body: string | null; last_author: string | null; last_at: string | null;
    }>(
      `SELECT s.id AS space_id, s.name, s.mode, s.kind,
              (SELECT count(*)::int FROM messages x
               WHERE x.space_id = s.id AND x.user_id IS DISTINCT FROM $1
                 AND x.created_at > GREATEST(m.last_read_at, COALESCE(m.cleared_at, '-infinity'))) AS unread,
              last.id AS last_id, last.kind AS last_kind, left(last.body, 140) AS last_body,
              u.display_name AS last_author, last.created_at AS last_at
       FROM space_members m
       JOIN spaces s ON s.id = m.space_id AND COALESCE(s.status, 'active') = 'active'
       LEFT JOIN LATERAL (
         SELECT x.id, x.kind, x.body, x.user_id, x.created_at FROM messages x
         WHERE x.space_id = s.id AND x.user_id IS DISTINCT FROM $1
           AND x.created_at > GREATEST(m.last_read_at, COALESCE(m.cleared_at, '-infinity'))
         ORDER BY x.created_at DESC, x.id DESC LIMIT 1
       ) last ON true
       LEFT JOIN users u ON u.id = last.user_id
       WHERE m.user_id = $1
       ORDER BY s.created_at`,
      [userId],
    );
    return rows;
  }

  // ---------- Notification emails ----------
  /** Claims "you're in a new Space" emails to send (group Spaces joined in the last 3 days). */
  async function claimNewSpaceEmails(limit = 100) {
    const { rows } = await q<{ user_id: string; email: string; space_id: string; space_name: string }>(
      `UPDATE space_members m SET joined_email_sent_at = now()
       FROM spaces s, users u
       WHERE s.id = m.space_id AND u.id = m.user_id
         AND (m.space_id, m.user_id) IN (
           SELECT m2.space_id, m2.user_id FROM space_members m2
           JOIN spaces s2 ON s2.id = m2.space_id
           JOIN users u2 ON u2.id = m2.user_id
           WHERE m2.joined_email_sent_at IS NULL AND m2.joined_at > now() - interval '3 days'
             AND s2.kind = 'group' AND NOT s2.is_demo
             AND u2.email_new_space AND u2.email IS NOT NULL AND u2.email_verified_at IS NOT NULL
           LIMIT $1 FOR UPDATE OF m2 SKIP LOCKED)
       RETURNING m.user_id, u.email, m.space_id, s.name AS space_name`,
      [limit],
    );
    return rows;
  }

  /**
   * Claims daily digests: people with messages unread for over 2 hours, at most one email a day.
   * Claiming sets last_digest_at first, so two API instances never send the same digest.
   */
  async function claimDigests(limit = 100) {
    const { rows } = await q<{ id: string; email: string }>(
      `UPDATE users u SET last_digest_at = now()
       WHERE u.id IN (
         SELECT u2.id FROM users u2
         WHERE u2.email_digest AND u2.email IS NOT NULL AND u2.email_verified_at IS NOT NULL
           AND (u2.last_digest_at IS NULL OR u2.last_digest_at < now() - interval '20 hours')
           AND EXISTS (
             SELECT 1 FROM space_members m JOIN messages x ON x.space_id = m.space_id
             WHERE m.user_id = u2.id AND x.user_id IS DISTINCT FROM u2.id
               AND x.created_at > GREATEST(m.last_read_at, COALESCE(m.cleared_at, '-infinity'), COALESCE(u2.last_digest_at, '-infinity'))
               AND x.created_at < now() - interval '2 hours')
         LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING u.id, u.email`,
      [limit],
    );
    return rows;
  }

  async function markEmailVerified(userId: string) {
    await q(`UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1`, [userId]);
  }

  /** New password from a reset link: the inbox is proven, so the email counts as confirmed. Every session ends. */
  async function resetPassword(userId: string, passwordHash: string) {
    await withTx(async (client) => {
      await q(
        `UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1`,
        [userId, passwordHash],
        client,
      );
      await q(`DELETE FROM sessions WHERE user_id = $1`, [userId], client);
    });
  }

  // ---------- Profile photos ----------
  /** Saves an uploaded photo and points avatar_url at it; the version in the URL busts caches. */
  async function setAvatar(userId: string, image: Uint8Array): Promise<string> {
    return withTx(async (client) => {
      const { rows } = await q<{ updated_at: string }>(
        `INSERT INTO avatars (user_id, image) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, updated_at = now()
         RETURNING floor(extract(epoch FROM updated_at) * 1000)::text AS updated_at`,
        [userId, Buffer.from(image)],
        client,
      );
      const url = `/api/avatars/${userId}?v=${rows[0]!.updated_at}`;
      await q(`UPDATE users SET avatar_url = $2 WHERE id = $1`, [userId, url], client);
      return url;
    });
  }

  async function removeAvatar(userId: string) {
    await withTx(async (client) => {
      await q(`DELETE FROM avatars WHERE user_id = $1`, [userId], client);
      await q(`UPDATE users SET avatar_url = NULL WHERE id = $1`, [userId], client);
    });
  }

  async function getAvatar(userId: string) {
    const { rows } = await q<{ image: Buffer }>(`SELECT image FROM avatars WHERE user_id = $1`, [userId]);
    return rows[0]?.image ?? null;
  }

  // ---------- Email links ----------
  /** True if this confirmation link belongs to an account whose email is already confirmed. */
  async function isConfirmedByLink(tokenHash: string): Promise<boolean> {
    const { rowCount } = await q(
      `SELECT 1 FROM email_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1 AND t.purpose = 'verify_email' AND u.email_verified_at IS NOT NULL
         AND lower(u.email) = lower(t.email)`,
      [tokenHash],
    );
    return (rowCount ?? 0) > 0;
  }

  /**
   * Stores a one-time link token (its hash). A new reset link cancels older ones; confirmation
   * links all keep working until they expire, so an earlier email still works after "Send it again".
   */
  async function issueEmailToken(input: { tokenHash: string; userId: string; email: string; purpose: EmailTokenPurpose; minutes: number }) {
    await withTx(async (client) => {
      if (input.purpose === "reset_password") {
        await q(
          `UPDATE email_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
          [input.userId, input.purpose],
          client,
        );
      }
      await q(
        `INSERT INTO email_tokens (token_hash, user_id, purpose, email, expires_at)
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
        [input.tokenHash, input.userId, input.purpose, input.email, input.minutes],
        client,
      );
    });
  }

  /** Marks a link as used and returns its user, or null if it's unknown, used, expired or the email changed. */
  async function useEmailToken(tokenHash: string, purpose: EmailTokenPurpose): Promise<string | null> {
    const { rows } = await q<{ user_id: string }>(
      `UPDATE email_tokens t SET used_at = now()
       FROM users u
       WHERE t.token_hash = $1 AND t.purpose = $2 AND t.used_at IS NULL AND t.expires_at > now()
         AND u.id = t.user_id AND lower(u.email) = lower(t.email)
       RETURNING t.user_id`,
      [tokenHash, purpose],
    );
    return rows[0]?.user_id ?? null;
  }

  async function createSession(tokenHash: string, userId: string, sessionDays: number) {
    await q(`DELETE FROM sessions WHERE expires_at < now()`);
    await q(
      `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
      [tokenHash, userId, sessionDays],
    );
  }

  async function getSessionUserId(tokenHash: string): Promise<string | null> {
    const { rows } = await q<{ user_id: string }>(
      `SELECT user_id FROM sessions WHERE token = $1 AND expires_at > now()`,
      [tokenHash],
    );
    return rows[0]?.user_id ?? null;
  }

  async function deleteSession(tokenHash: string) {
    await q(`DELETE FROM sessions WHERE token = $1`, [tokenHash]);
  }

  async function createNativeAuthCode(tokenHash: string, userId: string) {
    await q(`DELETE FROM sessions WHERE expires_at < now()`);
    await q(
      `INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, now() + interval '5 minutes')`,
      [tokenHash, userId],
    );
  }

  async function consumeNativeAuthCode(tokenHash: string): Promise<string | null> {
    const { rows } = await q<{ user_id: string }>(
      `DELETE FROM sessions WHERE token = $1 AND expires_at > now() RETURNING user_id`,
      [tokenHash],
    );
    return rows[0]?.user_id ?? null;
  }

  // ---------- Users & Profiles ----------
  /**
   * What other members may see about someone: name, photo, introduction and interests.
   * Nothing else (no email, age, city, university or intentions).
   */
  async function getPublicProfile(userId: string): Promise<PublicProfile | null> {
    const { rows } = await q(`SELECT id, display_name, avatar_url, bio, interests FROM users WHERE id = $1`, [userId]);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      display_name: row.display_name,
      avatar_url: row.avatar_url ?? null,
      bio: row.bio?.trim() || null,
      interests: normalizeInterests(row.interests),
    };
  }

  async function getUserById(userId: string): Promise<UserRecord | null> {
    const { rows } = await q(
      `SELECT id, email, display_name, avatar_url, bio, age, is_student, university,
              intentions, interests, city, connect_internationally, onboarded, space_tour_done
       FROM users WHERE id = $1`,
      [userId],
    );
    return rows[0] ? formatUser(rows[0]) : null;
  }

  async function getUsersByIds(userIds: string[]): Promise<UserRecord[]> {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (!unique.length) return [];
    const { rows } = await q(
      `SELECT id, email, display_name, avatar_url, bio, age, is_student, university,
              intentions, interests, city, connect_internationally, onboarded, space_tour_done
       FROM users WHERE id = ANY($1::uuid[])`,
      [unique],
    );
    return rows.map(formatUser);
  }

  async function updateUserProfile(userId: string, patch: ProfileUpdate): Promise<{ onboarded: boolean }> {
    const entries = Object.entries(patch);
    if (entries.length) {
      // Column names come from parseProfilePatch's fixed allowlist, never straight from the request.
      const sets = entries.map(([col], i) => `${col} = $${i + 1}`);
      sets.push("last_active_at = now()");
      await q(`UPDATE users SET ${sets.join(", ")} WHERE id = $${entries.length + 1}`, [
        ...entries.map(([, v]) => v),
        userId,
      ]);
    }
    const { rows } = await q<{ onboarded: boolean }>(`SELECT onboarded FROM users WHERE id = $1`, [userId]);
    return { onboarded: Boolean(rows[0]?.onboarded) };
  }

  async function listOnboardedUsers(): Promise<UserRecord[]> {
    const { rows } = await q(
      `SELECT id, email, display_name, avatar_url, bio, age, is_student, university,
              intentions, interests, city, connect_internationally, onboarded, space_tour_done
       FROM users
       WHERE onboarded = true
       ORDER BY last_active_at DESC NULLS LAST, created_at ASC`,
    );
    return rows.map(formatUser);
  }

  /**
   * Returns onboarded users eligible for matching in a given mode, along with their
   * active non-demo Space count so the Matching Engine can form 4-6 person micro-groups.
   */
  async function getMatchableCandidates(opts: {
    mode: Mode;
    excludeUserId?: string;
    city?: string | null;
    connectInternationally?: boolean;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const { rows } = await q(
      `SELECT u.id, u.display_name, u.avatar_url, u.bio, u.age, u.is_student, u.university,
              u.intentions, u.interests, u.city, u.connect_internationally, u.last_active_at,
              (SELECT count(*)::int
               FROM space_members sm
               JOIN spaces s ON s.id = sm.space_id
               WHERE sm.user_id = u.id AND s.mode = $1 AND NOT s.is_demo AND s.kind = 'group' AND s.status = 'active') AS active_spaces
       FROM users u
       WHERE u.onboarded = true
         AND $1 = ANY(u.intentions)
         AND ($2::uuid IS NULL OR u.id <> $2::uuid)
         AND (
           $3::text IS NULL
           OR $4::boolean = true
           OR u.connect_internationally = true
           OR lower(COALESCE(u.city, '')) = lower($3)
         )
       ORDER BY u.last_active_at DESC NULLS LAST, u.created_at DESC
       LIMIT $5`,
      [opts.mode, opts.excludeUserId ?? null, opts.city ?? null, opts.connectInternationally ?? false, limit],
    );
    return rows;
  }

  // ---------- Authors ----------
  async function getAuthors(
    userIds: Iterable<string | null>,
    personaIds: Iterable<string | null>,
    client: Queryable = pool,
  ): Promise<AuthorRow[]> {
    const users = [...new Set([...userIds].filter((x): x is string => !!x))];
    const personas = [...new Set([...personaIds].filter((x): x is string => !!x))];
    const [u, p] = await Promise.all([
      users.length ? q(`SELECT id, display_name, avatar_url FROM users WHERE id = ANY($1::uuid[])`, [users], client) : { rows: [] },
      personas.length
        ? q(`SELECT id, name, initials, hue FROM demo_personas WHERE id = ANY($1::uuid[])`, [personas], client)
        : { rows: [] },
    ]);
    return [
      ...p.rows.map((r: any) => ({
        id: r.id,
        name: r.name,
        initials: r.initials,
        avatar_url: null,
        hue: r.hue,
        is_persona: true,
      })),
      ...u.rows.map((r: any) => ({
        id: r.id,
        name: r.display_name || "SEE member",
        initials: null,
        avatar_url: r.avatar_url,
        hue: 30,
        is_persona: false,
      })),
    ];
  }

  // ---------- Spaces & Matching ----------
  async function isSpaceMember(spaceId: string, userId: string, client: Queryable = pool): Promise<boolean> {
    const { rowCount } = await q(
      `SELECT 1 FROM space_members WHERE space_id = $1 AND user_id = $2`,
      [spaceId, userId],
      client,
    );
    return (rowCount ?? 0) > 0;
  }

  async function listUserSpaces(userId: string) {
    const { rows } = await q(
      `SELECT s.*, (SELECT count(*)::int FROM space_members m WHERE m.space_id = s.id) AS member_count
       FROM spaces s
       JOIN space_members m ON m.space_id = s.id AND m.user_id = $1
       WHERE COALESCE(s.status, 'active') = 'active'
       ORDER BY s.mode, s.created_at DESC`,
      [userId],
    );
    return rows;
  }

  async function getSpaceWithMembers(spaceId: string) {
    const [space, members] = await Promise.all([
      q(`SELECT * FROM spaces WHERE id = $1`, [spaceId]),
      q<{ user_id: string }>(`SELECT user_id FROM space_members WHERE space_id = $1 ORDER BY joined_at`, [spaceId]),
    ]);
    const s = space.rows[0] ?? null;
    if (!s) return null;
    const memberIds = members.rows.map((r) => r.user_id);
    return { space: s, memberIds, authors: await getAuthors(memberIds, s.persona_ids ?? []) };
  }

  async function getSpaceByExternalRoomId(externalRoomId: string) {
    const { rows } = await q(`SELECT * FROM spaces WHERE external_room_id = $1 LIMIT 1`, [externalRoomId]);
    return rows[0] ?? null;
  }

  /**
   * Lists active non-demo group Spaces in `(city, mode)` that currently have `< 6` members,
   * along with their member IDs, aggregated member interests, and exited user IDs.
   */
  async function listOpenSpacesForMatching(opts: { city: string; mode: Mode }) {
    const { rows } = await q<{
      space: any;
      member_ids: string[];
      member_interests: string[];
      exited_user_ids: string[];
    }>(
      `SELECT to_jsonb(s.*) AS space,
              COALESCE(
                (SELECT array_agg(sm.user_id ORDER BY sm.joined_at)
                 FROM space_members sm
                 WHERE sm.space_id = s.id),
                ARRAY[]::uuid[]
              ) AS member_ids,
              COALESCE(
                (SELECT array_agg(DISTINCT lower(trim(i)))
                 FROM space_members sm
                 JOIN users u ON u.id = sm.user_id
                 CROSS JOIN LATERAL unnest(u.interests) AS i
                 WHERE sm.space_id = s.id AND trim(i) <> ''),
                ARRAY[]::text[]
              ) AS member_interests,
              COALESCE(
                (SELECT array_agg(se.user_id)
                 FROM space_exits se
                 WHERE se.space_id = s.id),
                ARRAY[]::uuid[]
              ) AS exited_user_ids
       FROM spaces s
       WHERE NOT s.is_demo
         AND COALESCE(s.kind, 'group') = 'group'
         AND COALESCE(s.status, 'active') = 'active'
         AND s.mode = $1
         AND lower(COALESCE(s.city, 'Tbilisi')) = lower($2)
         AND (SELECT count(*) FROM space_members sm WHERE sm.space_id = s.id) < LEAST(COALESCE(s.max_members, 6), 6)
       ORDER BY (SELECT count(*) FROM space_members sm WHERE sm.space_id = s.id) DESC, s.created_at ASC`,
      [opts.mode, opts.city || "Tbilisi"],
    );
    return rows.map((r) => ({
      space: r.space,
      memberIds: (r.member_ids ?? []).map(String),
      memberInterests: r.member_interests ?? [],
      exitedUserIds: (r.exited_user_ids ?? []).map(String),
    }));
  }

  /**
   * Checks whether an active non-demo group Space already contains all of `memberIds`
   * (exact set match or superset across either mode when no new member is present).
   */
  async function findSpaceByMemberSet(memberIds: string[], mode?: Mode) {
    const uniqueIds = [...new Set(memberIds.filter((id) => UUID_RE.test(id)))].sort();
    if (uniqueIds.length === 0) return null;

    const { rows } = await q(
      `SELECT s.*,
              (SELECT count(*)::int FROM space_members sm WHERE sm.space_id = s.id) AS member_count
       FROM spaces s
       WHERE NOT s.is_demo
         AND COALESCE(s.kind, 'group') = 'group'
         AND COALESCE(s.status, 'active') = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM unnest($1::uuid[]) AS req_uid
           WHERE NOT EXISTS (
             SELECT 1 FROM space_members sm
             WHERE sm.space_id = s.id AND sm.user_id = req_uid
           )
         )
       ORDER BY
         ((SELECT count(*) FROM space_members sm WHERE sm.space_id = s.id) = cardinality($1::uuid[])) DESC,
         (CASE WHEN $2::text IS NOT NULL AND s.mode = $2 THEN 0 ELSE 1 END) ASC,
         s.created_at ASC
       LIMIT 1`,
      [uniqueIds, mode ?? null],
    );
    return rows[0] ?? null;
  }

  /** Lists active non-demo group Spaces for `userId` in `(city, mode)` along with their member IDs. */
  async function listUserSpacesInCityMode(userId: string, city: string, mode: Mode) {
    const { rows } = await q<{ space: any; member_ids: string[] }>(
      `SELECT to_jsonb(s.*) AS space,
              COALESCE(
                (SELECT array_agg(sm2.user_id ORDER BY sm2.joined_at)
                 FROM space_members sm2
                 WHERE sm2.space_id = s.id),
                ARRAY[]::uuid[]
              ) AS member_ids
       FROM spaces s
       JOIN space_members sm ON sm.space_id = s.id AND sm.user_id = $1
       WHERE NOT s.is_demo
         AND COALESCE(s.kind, 'group') = 'group'
         AND COALESCE(s.status, 'active') = 'active'
         AND s.mode = $2
         AND lower(COALESCE(s.city, 'Tbilisi')) = lower($3)
       ORDER BY s.created_at ASC`,
      [userId, mode, city || "Tbilisi"],
    );
    return rows.map((r) => ({
      space: r.space,
      memberIds: (r.member_ids ?? []).map(String),
    }));
  }

  /**
   * Returns true if there is at least one onboarded user in `(city, mode)` outside `excludeUserIds`
   * who is not yet in any active group Space for `mode`.
   */
  async function hasUnmatchedUsersInCityMode(opts: {
    city: string;
    mode: Mode;
    excludeUserIds: string[];
    connectInternationally?: boolean;
  }): Promise<boolean> {
    const excluded = [...new Set(opts.excludeUserIds.filter((id) => UUID_RE.test(id)))];
    const { rows } = await q<{ found: boolean }>(
      `SELECT EXISTS (
         SELECT 1
         FROM users u
         WHERE u.onboarded = true
           AND NOT (u.id = ANY($1::uuid[]))
           AND (
             $2 = ANY(u.intentions)
             OR (cardinality(u.intentions) = 0 AND $2 = 'friendship')
           )
           AND (
             $4::boolean = true
             OR u.connect_internationally = true
             OR lower(COALESCE(u.city, 'Tbilisi')) = lower($3)
           )
           AND NOT EXISTS (
             SELECT 1
             FROM space_members sm
             JOIN spaces s ON s.id = sm.space_id
             WHERE sm.user_id = u.id
               AND NOT s.is_demo
               AND COALESCE(s.kind, 'group') = 'group'
               AND COALESCE(s.status, 'active') = 'active'
               AND s.mode = $2
           )
       ) AS found`,
      [excluded, opts.mode, opts.city || "Tbilisi", opts.connectInternationally ?? false],
    );
    return Boolean(rows[0]?.found);
  }

  /**
   * Creates a real (or demo) Space with matched members, compatibility metadata, optional
   * SEE Guide welcome message, and member intros, all in one atomic transaction.
   */
  async function createSpace(input: CreateSpaceInput) {
    return withTx(async (client) => {
      const { rows } = await q(
        `INSERT INTO spaces (name, mode, description, city, is_demo, persona_ids, match_score, match_reasons, recommended_partners, max_members, external_room_id)
         VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8::jsonb, $9::jsonb, $10, $11)
         RETURNING *`,
        [
          input.name,
          input.mode,
          input.description ?? "",
          input.city ?? null,
          input.isDemo ?? false,
          input.personaIds ?? [],
          input.matchScore ?? null,
          JSON.stringify(input.matchReasons ?? []),
          JSON.stringify(input.recommendedPartners ?? []),
          input.maxMembers ?? 6,
          input.externalRoomId ?? null,
        ],
        client,
      );
      const space = rows[0]!;
      const addedMemberIds: string[] = [];

      const uuidMembers = [...new Set((input.memberIds ?? []).filter((id) => UUID_RE.test(id)))];
      const existingUsers = uuidMembers.length
        ? await q<{ id: string }>(`SELECT id FROM users WHERE id = ANY($1::uuid[])`, [uuidMembers], client)
        : { rows: [] };
      const members = existingUsers.rows.map((r) => r.id);
      for (const memberId of members) {
        if (input.respectExits !== false) {
          const exited = await q(
            `SELECT 1 FROM space_exits WHERE space_id = $1 AND user_id = $2`,
            [space.id, memberId],
            client,
          );
          if (exited.rowCount) continue;
        }
        const ins = await q<{ user_id: string }>(
          `INSERT INTO space_members (space_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`,
          [space.id, memberId],
          client,
        );
        if (ins.rowCount) addedMemberIds.push(memberId);
      }

      if (input.welcomeMessage?.trim()) {
        await q(
          `INSERT INTO messages (space_id, user_id, persona_id, kind, body) VALUES ($1, NULL, NULL, 'guide', $2)`,
          [space.id, input.welcomeMessage.trim().slice(0, LIMITS.message)],
          client,
        );
      }

      if (input.postIntros !== false && addedMemberIds.length) {
        const { rows: bios } = await q<{ id: string; bio: string | null }>(
          `SELECT id, bio FROM users WHERE id = ANY($1::uuid[])`,
          [addedMemberIds],
          client,
        );
        for (const row of bios) {
          const intro = row.bio?.trim();
          if (intro) {
            await q(
              `INSERT INTO messages (space_id, user_id, kind, body) VALUES ($1, $2, 'intro', $3)`,
              [space.id, row.id, intro.slice(0, LIMITS.message)],
              client,
            );
          }
        }
      }

      if (addedMemberIds.length) {
        await q(
          `UPDATE match_requests
           SET status = 'matched', matched_space_id = $1, updated_at = now()
           WHERE user_id = ANY($2::uuid[]) AND mode = $3 AND status = 'pending'`,
          [space.id, addedMemberIds, space.mode],
          client,
        );
      }

      return { space, addedMemberIds };
    });
  }

  /** Adds a single user to an existing Space, respecting `space_exits` and posting their intro. */
  async function addMemberToSpace(
    spaceId: string,
    userId: string,
    options: { postIntro?: boolean; respectExit?: boolean } = {},
  ): Promise<{ added: boolean; reason?: "not_found" | "exited" | "already_member" | "full" }> {
    return withTx(async (client) => {
      const { rows: spaces } = await q<{ id: string; mode: Mode; kind: "group" | "meetup"; max_members: number }>(
        `SELECT id, mode, COALESCE(kind, 'group') AS kind, COALESCE(max_members, 6) AS max_members FROM spaces WHERE id = $1`,
        [spaceId],
        client,
      );
      const space = spaces[0];
      if (!space) return { added: false, reason: "not_found" };

      if (options.respectExit !== false) {
        const exited = await q(
          `SELECT 1 FROM space_exits WHERE space_id = $1 AND user_id = $2`,
          [spaceId, userId],
          client,
        );
        if (exited.rowCount) return { added: false, reason: "exited" };
      }

      const { rows: countRows } = await q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM space_members WHERE space_id = $1`,
        [spaceId],
        client,
      );
      const already = await isSpaceMember(spaceId, userId, client);
      if (already) return { added: false, reason: "already_member" };
      const capacity = space.kind === "meetup" ? space.max_members : Math.min(space.max_members, 6);
      if ((countRows[0]?.cnt ?? 0) >= capacity) return { added: false, reason: "full" };

      await q(`INSERT INTO space_members (space_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [spaceId, userId], client);

      if (options.postIntro !== false) {
        const { rows: userRows } = await q<{ bio: string | null }>(`SELECT bio FROM users WHERE id = $1`, [userId], client);
        const intro = userRows[0]?.bio?.trim();
        if (intro) {
          await q(
            `INSERT INTO messages (space_id, user_id, kind, body) VALUES ($1, $2, 'intro', $3)`,
            [spaceId, userId, intro.slice(0, LIMITS.message)],
            client,
          );
        }
      }

      await q(
        `UPDATE match_requests
         SET status = 'matched', matched_space_id = $1, updated_at = now()
         WHERE user_id = $2 AND mode = $3 AND status = 'pending'`,
        [spaceId, userId, space.mode],
        client,
      );

      return { added: true };
    });
  }

  async function getSpaceKind(spaceId: string): Promise<"group" | "meetup" | null> {
    const { rows } = await q<{ kind: "group" | "meetup" }>(`SELECT kind FROM spaces WHERE id = $1`, [spaceId]);
    return rows[0]?.kind ?? null;
  }

  /**
   * Keeps a meetup's chat in step with its RSVPs: people going are members, others aren't.
   * Going again after leaving the chat brings the person back.
   */
  async function syncMeetupChatMember(meetupId: string, userId: string, going: boolean, client: Queryable) {
    const { rows } = await q<{ chat_space_id: string | null }>(`SELECT chat_space_id FROM meetups WHERE id = $1`, [meetupId], client);
    const chatId = rows[0]?.chat_space_id;
    if (!chatId) return null;
    if (going) {
      await q(`DELETE FROM space_exits WHERE space_id = $1 AND user_id = $2`, [chatId, userId], client);
      await q(`INSERT INTO space_members (space_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [chatId, userId], client);
    } else {
      await q(`DELETE FROM space_members WHERE space_id = $1 AND user_id = $2`, [chatId, userId], client);
    }
    return chatId;
  }

  /** Leave a Space voluntarily; records the exit so automatic assignment never re-adds the user. */
  async function removeMemberFromSpace(spaceId: string, userId: string): Promise<boolean> {
    return withTx(async (client) => {
      const del = await q(`DELETE FROM space_members WHERE space_id = $1 AND user_id = $2`, [spaceId, userId], client);
      if (!del.rowCount) return false;
      await q(
        `INSERT INTO space_exits (space_id, user_id) VALUES ($1, $2)
         ON CONFLICT (space_id, user_id) DO UPDATE SET left_at = now()`,
        [spaceId, userId],
        client,
      );
      return true;
    });
  }

  async function clearSpaceChatForUser(spaceId: string, userId: string): Promise<boolean> {
    const res = await q(
      `UPDATE space_members SET cleared_at = now() WHERE space_id = $1 AND user_id = $2`,
      [spaceId, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async function upsertMatchRequest(
    userId: string,
    mode: Mode,
    opts: { minGroupSize?: number; maxGroupSize?: number } = {},
  ) {
    const user = await getUserById(userId);
    if (!user) return null;
    const envMin = Number(process.env["MATCHING_MIN_GROUP_SIZE"] || 2);
    const minSize = opts.minGroupSize ?? (Number.isInteger(envMin) && envMin >= 2 && envMin <= 6 ? envMin : 2);
    const maxSize = opts.maxGroupSize ?? 6;
    const { rows } = await q(
      `INSERT INTO match_requests (user_id, mode, interests, city, connect_internationally, min_group_size, max_group_size, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
       ON CONFLICT (user_id, mode) WHERE status = 'pending' DO UPDATE
         SET interests = EXCLUDED.interests,
             city = EXCLUDED.city,
             connect_internationally = EXCLUDED.connect_internationally,
             min_group_size = EXCLUDED.min_group_size,
             max_group_size = EXCLUDED.max_group_size,
             updated_at = now()
       RETURNING *`,
      [userId, mode, user.interests, user.city, user.connect_internationally, minSize, maxSize],
    );
    return rows[0]!;
  }

  async function listPendingMatchRequests(mode?: Mode, limit = 100) {
    const capped = Math.min(Math.max(limit, 1), 500);
    const { rows } = await q(
      `SELECT r.*, u.display_name, u.age, u.is_student, u.university, u.bio
       FROM match_requests r
       JOIN users u ON u.id = r.user_id
       WHERE r.status = 'pending'
         AND ($1::text IS NULL OR r.mode = $1)
       ORDER BY r.created_at ASC
       LIMIT $2`,
      [mode ?? null, capped],
    );
    return rows;
  }

  // ---------- Feeds (Posts, Likes, Comments) ----------
  async function canSeePost(postId: string, userId: string): Promise<boolean> {
    const { rowCount } = await q(
      `SELECT 1 FROM posts p JOIN users u ON u.id = $2
       WHERE p.id = $1 AND (p.mode = ANY(u.intentions) OR p.user_id = u.id)`,
      [postId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  async function listPosts(opts: {
    userId: string;
    mode: Mode;
    scope: FeedScope;
    before: { ts: string; id: string } | null;
    limit: number;
  }) {
    const { rows } = await q(
      `WITH me AS (SELECT id, intentions FROM users WHERE id = $1),
       my_spaces AS (SELECT space_id FROM space_members WHERE user_id = $1),
       net_users AS (SELECT user_id FROM space_members WHERE space_id IN (SELECT space_id FROM my_spaces) UNION SELECT $1::uuid),
       net_personas AS (SELECT DISTINCT unnest(persona_ids) AS pid FROM spaces WHERE id IN (SELECT space_id FROM my_spaces))
       SELECT p.id, p.mode, p.user_id, p.persona_id, p.tag, p.body, p.created_at, ${cursorSql("p")} AS cursor,
         (SELECT count(*)::int FROM post_likes l WHERE l.post_id = p.id) AS like_count,
         EXISTS (SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = $1) AS liked,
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
      [opts.userId, opts.mode, opts.scope === "in", opts.before?.ts ?? null, opts.before?.id ?? null, opts.limit + 1],
    );
    const items = rows.slice(0, opts.limit);
    const authors = await getAuthors(
      items.flatMap((p) => [p.user_id, ...p.comments.map((cm: any) => cm.user_id)]),
      items.flatMap((p) => [p.persona_id, ...p.comments.map((cm: any) => cm.persona_id)]),
    );
    return {
      items,
      authors,
      next: rows.length > opts.limit ? items[items.length - 1]!.cursor : null,
    };
  }

  async function createPost(userId: string, input: { mode: Mode; tag: string; body: string }) {
    const { rows: me } = await q<{ intentions: string[] }>(`SELECT intentions FROM users WHERE id = $1`, [userId]);
    if (!normalizeIntentions(me[0]?.intentions).includes(input.mode)) {
      return { ok: false as const, error: "Choose this intention in your profile first" };
    }
    const { rows } = await q<{ id: string }>(
      `INSERT INTO posts (mode, user_id, tag, body) VALUES ($1, $2, $3, $4) RETURNING id`,
      [input.mode, userId, input.tag, input.body],
    );
    return { ok: true as const, id: rows[0]!.id };
  }

  async function deletePost(postId: string, userId: string) {
    await q(`DELETE FROM posts WHERE id = $1 AND user_id = $2`, [postId, userId]);
  }

  async function togglePostLike(postId: string, userId: string) {
    const del = await q(`DELETE FROM post_likes WHERE post_id = $1 AND user_id = $2`, [postId, userId]);
    if (!del.rowCount) {
      await q(`INSERT INTO post_likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [postId, userId]);
    }
  }

  async function createComment(postId: string, userId: string, body: string) {
    await q(`INSERT INTO comments (post_id, user_id, body) VALUES ($1, $2, $3)`, [postId, userId, body]);
  }

  // ---------- Messages ----------
  async function getSpaceMessages(opts: {
    spaceId: string;
    userId: string;
    before: { ts: string; id: string } | null;
    after: { ts: string; id: string } | null;
    limit: number;
  }) {
    const { rows: member } = await q<{ cleared_at: string | null }>(
      `SELECT cleared_at FROM space_members WHERE space_id = $1 AND user_id = $2`,
      [opts.spaceId, opts.userId],
    );
    if (!member[0]) return null;
    const cleared = member[0].cleared_at;

    let rows: any[];
    if (opts.after) {
      ({ rows } = await q(
        `SELECT m.*, ${cursorSql("m")} AS cursor FROM messages m
         WHERE m.space_id = $1 AND ($2::timestamptz IS NULL OR m.created_at > $2)
           AND m.created_at >= $3::timestamptz - interval '5 seconds'
         ORDER BY m.created_at ASC, m.id ASC LIMIT $4`,
        [opts.spaceId, cleared, opts.after.ts, opts.limit + 1],
      ));
    } else {
      ({ rows } = await q(
        `SELECT m.*, ${cursorSql("m")} AS cursor FROM messages m
         WHERE m.space_id = $1 AND ($2::timestamptz IS NULL OR m.created_at > $2)
           AND ($3::timestamptz IS NULL OR (m.created_at, m.id) < ($3::timestamptz, $4::uuid))
         ORDER BY m.created_at DESC, m.id DESC LIMIT $5`,
        [opts.spaceId, cleared, opts.before?.ts ?? null, opts.before?.id ?? null, opts.limit + 1],
      ));
    }
    const hasMore = rows.length > opts.limit;
    const items = rows.slice(0, opts.limit);
    if (!opts.after) items.reverse();
    const authors = await getAuthors(
      items.map((m) => m.user_id),
      items.map((m) => m.persona_id),
    );
    return { items, authors, hasMore };
  }

  async function createMessage(input: {
    spaceId: string;
    userId?: string | null;
    personaId?: string | null;
    kind: "text" | "guide" | "intro" | "meetup";
    body: string;
    meetupId?: string | null;
  }) {
    const { rows } = await q<{
      id: string;
      space_id: string;
      user_id: string | null;
      kind: string;
      body: string;
      meetup_id: string | null;
      created_at: string;
      cursor: string;
    }>(
      `INSERT INTO messages (space_id, user_id, persona_id, kind, body, meetup_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, space_id, user_id, kind, body, meetup_id, created_at, ${cursorSql("messages")} AS cursor`,
      [input.spaceId, input.userId ?? null, input.personaId ?? null, input.kind, input.body, input.meetupId ?? null],
    );
    return rows[0]!;
  }

  // ---------- Games ----------
  async function listSpaceGames(spaceId: string, userId: string) {
    const { rows } = await q(
      `SELECT g.id, g.user_id, g.type, g.options, g.revealed, g.created_at,
         CASE WHEN g.revealed OR g.user_id = $2 THEN g.lie_index END AS lie_index,
         COALESCE((SELECT json_agg(json_build_object('user_id', v.user_id, 'choice', v.choice)) FROM game_votes v WHERE v.game_id = g.id), '[]') AS votes
       FROM games g WHERE g.space_id = $1 ORDER BY g.created_at DESC LIMIT 30`,
      [spaceId, userId],
    );
    return { items: rows, authors: await getAuthors(rows.map((g) => g.user_id), []) };
  }

  async function createGame(input: {
    spaceId: string;
    userId: string;
    type: "two_truths" | "would_you_rather";
    options: string[];
    lieIndex: number | null;
  }) {
    const { rows } = await q<{ id: string }>(
      `INSERT INTO games (space_id, user_id, type, options, lie_index) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.spaceId, input.userId, input.type, input.options, input.lieIndex],
    );
    return rows[0]!;
  }

  async function getGameById(gameId: string) {
    const { rows } = await q<{ space_id: string; user_id: string; options: string[]; type: string; revealed: boolean }>(
      `SELECT space_id, user_id, options, type, revealed FROM games WHERE id = $1`,
      [gameId],
    );
    return rows[0] ?? null;
  }

  async function castGameVote(gameId: string, userId: string, choice: number) {
    await q(
      `INSERT INTO game_votes (game_id, user_id, choice) VALUES ($1, $2, $3)
       ON CONFLICT (game_id, user_id) DO UPDATE SET choice = EXCLUDED.choice`,
      [gameId, userId, choice],
    );
  }

  async function revealGame(gameId: string, userId: string) {
    await q(`UPDATE games SET revealed = true WHERE id = $1 AND user_id = $2`, [gameId, userId]);
  }

  // ---------- Translation Cache ----------
  async function getCachedTranslation(textHash: string, targetLang: string) {
    const { rows } = await q<{ source_lang: string | null; translated_text: string }>(
      `SELECT source_lang, translated_text FROM translation_cache WHERE text_hash = $1 AND target_lang = $2`,
      [textHash, targetLang],
    );
    return rows[0] ?? null;
  }

  async function saveCachedTranslation(input: {
    textHash: string;
    targetLang: string;
    sourceLang: string | null;
    translatedText: string;
  }) {
    await q(
      `INSERT INTO translation_cache (text_hash, target_lang, source_lang, translated_text)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (text_hash, target_lang) DO UPDATE
         SET source_lang = COALESCE(EXCLUDED.source_lang, translation_cache.source_lang),
             translated_text = EXCLUDED.translated_text`,
      [input.textHash, input.targetLang, input.sourceLang, input.translatedText],
    );
  }

  // ---------- Grounded Tbilisi Events ----------
  async function listTbilisiEvents(opts: { intention?: Mode | null; city?: string | null } = {}) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (opts.intention) {
      params.push(opts.intention);
      where.push(`intention = $${params.length}`);
    }
    if (opts.city) {
      params.push(opts.city);
      where.push(`lower(city) = lower($${params.length})`);
    }
    const { rows } = await q<{
      event_id: string;
      title: string;
      partner_id: string;
      venue_name: string;
      venue_address: string;
      district: string;
      city: string;
      intention: Mode;
      tags: string[];
      activity_hint: string;
      starts_at: string;
      max_seats: number;
    }>(
      `SELECT event_id, title, partner_id, venue_name, venue_address, district, city,
              intention, tags, activity_hint, starts_at, max_seats
       FROM tbilisi_events
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY starts_at ASC`,
      params,
    );
    return rows;
  }

  // ---------- Meetups ----------
  const MEETUP_SELECT = (userParamIndex: number) => `
    SELECT mt.*,
      COALESCE(
        (SELECT json_agg(
           json_build_object('user_id', a.user_id, 'rsvp_status', a.rsvp_status, 'checked_in_at', a.checked_in_at)
           ORDER BY a.created_at ASC
         )
         FROM meetup_attendees a
         WHERE a.meetup_id = mt.id AND a.rsvp_status IN ('going', 'checked_in')),
        '[]'::json
      ) AS attendees,
      (SELECT count(*)::int FROM meetup_attendees a WHERE a.meetup_id = mt.id AND a.rsvp_status IN ('going', 'checked_in')) AS attendee_count,
      GREATEST(0, mt.max_seats - (SELECT count(*)::int FROM meetup_attendees a WHERE a.meetup_id = mt.id AND a.rsvp_status IN ('going', 'checked_in')))::int AS seats_left,
      (SELECT a.rsvp_status FROM meetup_attendees a WHERE a.meetup_id = mt.id AND a.user_id = $${userParamIndex}) AS my_rsvp
    FROM meetups mt
  `;

  async function listMeetups(opts: {
    userId: string;
    scope: "feed" | "space";
    spaceId?: string | null;
    intention?: Mode | null;
    city?: string | null;
  }) {
    const params: unknown[] = [opts.userId];
    const where: string[] = [];

    if (opts.scope === "space") {
      params.push(opts.spaceId);
      where.push(`mt.space_id = $${params.length}`);
    } else {
      where.push(`mt.space_id IS NULL`);
      where.push(`mt.status = 'scheduled'`);
    }

    if (opts.intention) {
      params.push(opts.intention);
      where.push(`mt.intention = $${params.length}`);
    }

    if (opts.city) {
      params.push(opts.city);
      where.push(`lower(mt.city) = lower($${params.length})`);
    }

    const { rows } = await q(
      `${MEETUP_SELECT(1)}
       WHERE ${where.join(" AND ")}
       ORDER BY mt.starts_at ASC, mt.created_at DESC`,
      params,
    );

    return {
      items: rows,
      authors: await getAuthors(
        rows.flatMap((m) => [m.creator_user_id, ...(m.attendees ?? []).map((a: any) => a.user_id)]),
        [],
      ),
    };
  }

  async function getMeetupDetail(meetupId: string, userId: string, client: Queryable = pool) {
    const { rows } = await q(`${MEETUP_SELECT(2)} WHERE mt.id = $1`, [meetupId, userId], client);
    return rows[0] ?? null;
  }

  async function createMeetup(input: {
    spaceId: string | null;
    creatorId: string;
    title: string;
    description: string;
    intention: Mode;
    city: string;
    district: string | null;
    partnerId: string | null;
    venueName: string;
    venueAddress: string | null;
    latitude: number | null;
    longitude: number | null;
    startsAt: string;
    maxSeats: number;
  }) {
    return withTx(async (client) => {
      const { rows } = await q(
        `INSERT INTO meetups (
           space_id, creator_user_id, title, description, intention,
           city, district, partner_id, venue_name, venue_address,
           latitude, longitude, starts_at, max_seats
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          input.spaceId,
          input.creatorId,
          input.title,
          input.description,
          input.intention,
          input.city,
          input.district,
          input.partnerId,
          input.venueName,
          input.venueAddress,
          input.latitude,
          input.longitude,
          input.startsAt,
          input.maxSeats,
        ],
        client,
      );
      const created = rows[0]!;
      await q(
        `INSERT INTO meetup_attendees (meetup_id, user_id, rsvp_status) VALUES ($1, $2, 'going') ON CONFLICT DO NOTHING`,
        [created.id, input.creatorId],
        client,
      );

      // An open feed meetup gets its own chat for the people going.
      let chatSpace: { id: string; name: string; mode: Mode } | null = null;
      if (!input.spaceId) {
        const when = new Date(input.startsAt).toLocaleString("en-GB", {
          timeZone: "Asia/Tbilisi", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
        });
        const { rows: spaceRows } = await q<{ id: string; name: string; mode: Mode }>(
          `INSERT INTO spaces (name, mode, description, city, kind, max_members)
           VALUES ($1, $2, $3, $4, 'meetup', $5) RETURNING id, name, mode`,
          [input.title.slice(0, 120), input.intention, `${input.venueName} · ${when}`.slice(0, 500), input.city, input.maxSeats],
          client,
        );
        const chatRow = spaceRows[0]!;
        chatSpace = chatRow;
        await q(`UPDATE meetups SET chat_space_id = $1 WHERE id = $2`, [chatRow.id, created.id], client);
        await q(`INSERT INTO space_members (space_id, user_id) VALUES ($1, $2)`, [chatRow.id, input.creatorId], client);
        await q(
          `INSERT INTO messages (space_id, user_id, kind, body) VALUES ($1, NULL, 'guide', $2)`,
          [chatRow.id, `Chat for everyone going to ${input.title} at ${input.venueName}, ${when}.`.slice(0, LIMITS.message)],
          client,
        );
      }

      let chatMessage: {
        id: string;
        space_id: string;
        user_id: string | null;
        kind: string;
        body: string;
        meetup_id: string | null;
        created_at: string;
        cursor: string;
      } | null = null;

      if (input.spaceId) {
        const msgBody = `Planned an IRL meetup: ${input.title} at ${input.venueName}`.slice(0, LIMITS.message);
        const msgRes = await q<{
          id: string;
          space_id: string;
          user_id: string | null;
          kind: string;
          body: string;
          meetup_id: string | null;
          created_at: string;
          cursor: string;
        }>(
          `INSERT INTO messages (space_id, user_id, kind, body, meetup_id)
           VALUES ($1, $2, 'meetup', $3, $4)
           RETURNING id, space_id, user_id, kind, body, meetup_id, created_at, ${cursorSql("messages")} AS cursor`,
          [input.spaceId, input.creatorId, msgBody, created.id],
          client,
        );
        chatMessage = msgRes.rows[0] ?? null;
      }

      const meetup = await getMeetupDetail(created.id, input.creatorId, client);
      return { meetup, chatMessage, chatSpace };
    });
  }

  async function getMeetupById(meetupId: string) {
    const { rows } = await q<{
      id: string;
      space_id: string | null;
      matching_space_id: string | null;
      creator_user_id: string;
      partner_id: string | null;
      max_seats: number;
      status: string;
    }>(
      `SELECT mt.id, mt.space_id, s.external_room_id AS matching_space_id,
              mt.creator_user_id, mt.partner_id, mt.max_seats, mt.status
       FROM meetups mt
       LEFT JOIN spaces s ON s.id = mt.space_id
       WHERE mt.id = $1`,
      [meetupId],
    );
    return rows[0] ?? null;
  }

  async function rsvpMeetup(
    meetupId: string,
    userId: string,
    status: "going" | "cancelled",
  ): Promise<
    | { ok: true; meetup: any }
    | { ok: false; reason: "not_found" | "inactive" | "full" }
  > {
    return withTx(async (client) => {
      const { rows } = await q<{ id: string; max_seats: number; status: string }>(
        `SELECT id, max_seats, status FROM meetups WHERE id = $1 FOR UPDATE`,
        [meetupId],
        client,
      );
      const mt = rows[0];
      if (!mt) return { ok: false, reason: "not_found" };
      if (mt.status !== "scheduled") return { ok: false, reason: "inactive" };

      if (status === "going") {
        const { rows: countRows } = await q<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM meetup_attendees
           WHERE meetup_id = $1 AND user_id <> $2 AND rsvp_status IN ('going', 'checked_in')`,
          [meetupId, userId],
          client,
        );
        if ((countRows[0]?.cnt ?? 0) >= mt.max_seats) {
          return { ok: false, reason: "full" };
        }
      }

      await q(
        `INSERT INTO meetup_attendees (meetup_id, user_id, rsvp_status)
         VALUES ($1, $2, $3)
         ON CONFLICT (meetup_id, user_id) DO UPDATE
           SET rsvp_status = EXCLUDED.rsvp_status,
               checked_in_at = CASE WHEN EXCLUDED.rsvp_status = 'cancelled' THEN NULL ELSE meetup_attendees.checked_in_at END`,
        [meetupId, userId, status],
        client,
      );
      await syncMeetupChatMember(meetupId, userId, status === "going", client);

      return { ok: true, meetup: await getMeetupDetail(meetupId, userId, client) };
    });
  }

  async function checkinMeetup(
    meetupId: string,
    userId: string,
  ): Promise<
    | { ok: true; meetup: any }
    | { ok: false; reason: "not_found" | "inactive" | "full" }
  > {
    return withTx(async (client) => {
      const { rows } = await q<{ id: string; max_seats: number; status: string }>(
        `SELECT id, max_seats, status FROM meetups WHERE id = $1 FOR UPDATE`,
        [meetupId],
        client,
      );
      const mt = rows[0];
      if (!mt) return { ok: false, reason: "not_found" };
      if (mt.status !== "scheduled") return { ok: false, reason: "inactive" };

      const { rows: countRows } = await q<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM meetup_attendees
         WHERE meetup_id = $1 AND user_id <> $2 AND rsvp_status IN ('going', 'checked_in')`,
        [meetupId, userId],
        client,
      );
      if ((countRows[0]?.cnt ?? 0) >= mt.max_seats) {
        return { ok: false, reason: "full" };
      }

      await q(
        `INSERT INTO meetup_attendees (meetup_id, user_id, rsvp_status, checked_in_at)
         VALUES ($1, $2, 'checked_in', now())
         ON CONFLICT (meetup_id, user_id) DO UPDATE
           SET rsvp_status = 'checked_in',
               checked_in_at = COALESCE(meetup_attendees.checked_in_at, now())`,
        [meetupId, userId],
        client,
      );
      await syncMeetupChatMember(meetupId, userId, true, client);

      return { ok: true, meetup: await getMeetupDetail(meetupId, userId, client) };
    });
  }

  return {
    withTx,
    ping,
    getPublicProfile,
    upsertGoogleUser,
    createPasswordUser,
    findUserByEmail,
    getAccountInfo,
    markEmailVerified,
    updateNotificationSettings,
    changePassword,
    getPasswordHash,
    signOutOtherSessions,
    markSpaceRead,
    getUnreadSummary,
    claimNewSpaceEmails,
    claimDigests,
    resetPassword,
    issueEmailToken,
    useEmailToken,
    setAvatar,
    removeAvatar,
    getAvatar,
    isConfirmedByLink,
    createSession,
    getSessionUserId,
    deleteSession,
    createNativeAuthCode,
    consumeNativeAuthCode,
    getUserById,
    getUsersByIds,
    updateUserProfile,
    listOnboardedUsers,
    getMatchableCandidates,
    getAuthors,
    isSpaceMember,
    listUserSpaces,
    getSpaceWithMembers,
    getSpaceByExternalRoomId,
    listOpenSpacesForMatching,
    findSpaceByMemberSet,
    listUserSpacesInCityMode,
    hasUnmatchedUsersInCityMode,
    createSpace,
    addMemberToSpace,
    removeMemberFromSpace,
    getSpaceKind,
    clearSpaceChatForUser,
    upsertMatchRequest,
    listPendingMatchRequests,
    canSeePost,
    listPosts,
    createPost,
    deletePost,
    togglePostLike,
    createComment,
    getSpaceMessages,
    createMessage,
    listSpaceGames,
    createGame,
    getGameById,
    castGameVote,
    revealGame,
    listTbilisiEvents,
    getCachedTranslation,
    saveCachedTranslation,
    listMeetups,
    getMeetupDetail,
    createMeetup,
    getMeetupById,
    rsvpMeetup,
    checkinMeetup,
  };
}

export type Db = ReturnType<typeof createDb>;
