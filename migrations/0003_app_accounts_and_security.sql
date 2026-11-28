-- 0003_app_accounts_and_security.sql
-- What this adds:
--   * sign-in with email + password or with Google (users.google_sub), minimum age 16;
--   * email is unique regardless of letter case;
--   * the SEE app's own tables: sessions, posts, likes, comments, games;
--   * Spaces use match_groups / group_members / chat_rooms / messages;
--   * an encryption key id next to every encrypted value, so keys can be rotated;
--   * each service role gets only the tables and columns it uses.
-- Needs the see_app role (server/roles.sql) to exist before it runs.
-- No BEGIN/COMMIT: scripts/migrate.sh runs each file in one transaction.

-- ---------- Accounts ----------

-- Email is unique without regard to case: Pavel@x.com and pavel@x.com are one account.
ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

-- Google accounts have no password; birth date is asked during onboarding.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE users ALTER COLUMN birth_date DROP NOT NULL;

ALTER TABLE users
    ADD COLUMN google_sub TEXT UNIQUE,
    ADD COLUMN is_demo BOOLEAN NOT NULL DEFAULT FALSE,          -- sample members in demo Spaces
    ADD COLUMN avatar_url TEXT,
    ADD COLUMN bio_key_id SMALLINT,                             -- key used for bio_encrypted
    ADD COLUMN is_student BOOLEAN,
    ADD COLUMN university TEXT,
    ADD COLUMN intentions TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN connect_internationally BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN onboarded BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN space_tour_done BOOLEAN NOT NULL DEFAULT FALSE;

-- Every real account can sign in somehow.
ALTER TABLE users ADD CONSTRAINT users_sign_in_method
    CHECK (is_demo OR password_hash IS NOT NULL OR google_sub IS NOT NULL);
ALTER TABLE users ADD CONSTRAINT users_intentions_known
    CHECK (intentions <@ ARRAY['friendship', 'collaboration']::TEXT[]);
ALTER TABLE users ADD CONSTRAINT users_birth_date_sane
    CHECK (birth_date IS NULL OR birth_date >= DATE '1900-01-01');

-- Members must be at least 16. A trigger, because a CHECK can't use today's date.
CREATE FUNCTION users_check_min_age() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.birth_date IS NOT NULL AND NOT NEW.is_demo
       AND NEW.birth_date > (current_date - INTERVAL '16 years')::date THEN
        RAISE EXCEPTION 'SEE members must be at least 16 years old' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER users_min_age
    BEFORE INSERT OR UPDATE OF birth_date ON users
    FOR EACH ROW EXECUTE FUNCTION users_check_min_age();

-- Group preferences can't ask for anyone under 16 either.
UPDATE match_requests SET preferred_min_age = 16 WHERE preferred_min_age < 16;
ALTER TABLE match_requests DROP CONSTRAINT match_requests_preferred_min_age_check;
ALTER TABLE match_requests ADD CONSTRAINT match_requests_preferred_min_age_check CHECK (preferred_min_age >= 16);

-- Sign-in sessions. Only a SHA-256 hash of the cookie token is stored.
-- Signing out sets revoked_at (app roles can't DELETE).
CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX idx_sessions_user_active ON sessions (user_id) WHERE revoked_at IS NULL;

-- ---------- Spaces (match_groups) ----------

ALTER TABLE match_groups
    ADD COLUMN name TEXT,
    ADD COLUMN description TEXT NOT NULL DEFAULT '',
    ADD COLUMN is_demo BOOLEAN NOT NULL DEFAULT FALSE;

-- "Clear chat for me": messages up to this moment are hidden for this member only.
ALTER TABLE group_members ADD COLUMN cleared_at TIMESTAMPTZ;

-- ---------- Encryption key ids ----------
-- Encrypted values are AES-256-GCM. The key id says which key encrypted the row.
-- Associated data (AAD), so a ciphertext can't be moved to another row:
--   messages:  'see:message:<room_id>:<message id>'
--   users.bio: 'see:bio:<user id>'   (bio_encrypted = 12-byte IV || ciphertext || 16-byte tag)
ALTER TABLE messages ADD COLUMN encryption_key_id SMALLINT;

-- ---------- Feeds ----------

CREATE TABLE posts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    mode VARCHAR(20) NOT NULL CHECK (mode IN ('friendship', 'collaboration')),
    tag TEXT NOT NULL DEFAULT '' CHECK (char_length(tag) <= 30),
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1500),
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_posts_mode_created_id ON posts (mode, created_at DESC, id DESC) WHERE is_deleted = FALSE;
CREATE INDEX idx_posts_author ON posts (author_id) WHERE is_deleted = FALSE;

CREATE TABLE post_likes (
    post_id UUID NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
);

CREATE TABLE post_comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id UUID NOT NULL REFERENCES posts(id) ON DELETE RESTRICT,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 800),
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_post_comments_post ON post_comments (post_id, created_at) WHERE is_deleted = FALSE;

-- ---------- Games in Spaces ----------

CREATE TABLE games (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL REFERENCES match_groups(id) ON DELETE RESTRICT,
    author_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    type VARCHAR(20) NOT NULL CHECK (type IN ('two_truths', 'would_you_rather')),
    options TEXT[] NOT NULL,
    lie_index SMALLINT,
    revealed BOOLEAN NOT NULL DEFAULT FALSE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_games_group_created ON games (group_id, created_at DESC) WHERE is_deleted = FALSE;

CREATE TABLE game_votes (
    game_id UUID NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    choice SMALLINT NOT NULL CHECK (choice BETWEEN 0 AND 5),
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (game_id, user_id)
);

-- ---------- Who can do what ----------
-- roles.sql used to give see_chat and see_matching read/write on every table.
-- From here on each role gets only what it uses. A service that needs more asks for a new migration.

ALTER DEFAULT PRIVILEGES FOR ROLE see_owner IN SCHEMA public
    REVOKE SELECT, INSERT, UPDATE ON TABLES FROM see_chat, see_matching;
ALTER DEFAULT PRIVILEGES FOR ROLE see_owner IN SCHEMA public
    REVOKE USAGE, SELECT ON SEQUENCES FROM see_chat, see_matching;

REVOKE ALL ON users, user_languages, interests, user_interests, match_requests, match_groups,
              group_members, chat_rooms, messages, room_ai_states, message_reactions,
              message_read_receipts, schema_migrations
    FROM see_chat, see_matching;
REVOKE ALL ON SEQUENCE interests_id_seq FROM see_chat, see_matching;

-- Chat service: rooms, messages and who is in them. No emails, password hashes or birth dates.
GRANT SELECT (id, display_name, avatar_url, is_demo, is_active, is_deleted) ON users TO see_chat;
GRANT SELECT ON match_groups, group_members, chat_rooms TO see_chat;
GRANT UPDATE (last_read_message_id, last_read_at) ON group_members TO see_chat;
GRANT SELECT, INSERT ON messages TO see_chat;
GRANT UPDATE (body_encrypted, encryption_iv, encryption_tag, encryption_key_id, edited_at, is_deleted, deleted_at)
    ON messages TO see_chat;
GRANT SELECT, INSERT, UPDATE ON room_ai_states, message_reactions, message_read_receipts TO see_chat;

-- Matching service: profiles for matching and the groups it creates. No emails, passwords or messages.
GRANT SELECT (id, display_name, birth_date, city, country, latitude, longitude, location_updated_at,
              intentions, connect_internationally, is_student, university, is_demo, is_active,
              is_deleted, onboarded, last_seen_at, created_at)
    ON users TO see_matching;
GRANT SELECT ON user_languages, interests, user_interests TO see_matching;
GRANT SELECT, INSERT, UPDATE ON match_requests, match_groups, group_members, chat_rooms TO see_matching;

-- SEE app (web API): accounts, profiles, feeds, Spaces and games. Still no DELETE anywhere.
GRANT SELECT, INSERT, UPDATE ON users, sessions, interests, user_interests, match_groups, group_members,
                                chat_rooms, messages, posts, post_likes, post_comments, games, game_votes
    TO see_app;
GRANT USAGE, SELECT ON SEQUENCE interests_id_seq TO see_app;
