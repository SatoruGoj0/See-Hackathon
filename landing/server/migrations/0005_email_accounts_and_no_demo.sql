-- Sign-in with email and password next to Google, confirmation and reset links, minimum age 16,
-- and removal of the demo Spaces, sample members and their posts now that matching creates Spaces.

-- ---------- Accounts ----------
ALTER TABLE users ALTER COLUMN google_sub DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS birth_date date;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

-- One account per email, compared without case. Older duplicates (possible before this migration,
-- when Google changed an address) keep their Google sign-in but lose the email.
UPDATE users SET email = lower(trim(email)) WHERE email IS NOT NULL;
UPDATE users u SET email = NULL
WHERE u.email IS NOT NULL
  AND EXISTS (SELECT 1 FROM users o WHERE o.email = u.email AND (o.created_at, o.id) > (u.created_at, u.id));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email)) WHERE email IS NOT NULL;

ALTER TABLE users ADD CONSTRAINT users_sign_in_method CHECK (google_sub IS NOT NULL OR password_hash IS NOT NULL);
ALTER TABLE users ADD CONSTRAINT users_password_needs_email CHECK (password_hash IS NULL OR email IS NOT NULL);

-- Google has confirmed the address of every Google account.
UPDATE users SET email_verified_at = created_at WHERE google_sub IS NOT NULL AND email IS NOT NULL AND email_verified_at IS NULL;

-- Minimum age 16. `age` is kept for the matching engine and follows birth_date.
CREATE OR REPLACE FUNCTION users_birth_date_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.birth_date IS NOT NULL THEN
    IF NEW.birth_date > current_date - interval '16 years' THEN
      RAISE EXCEPTION 'SEE members must be at least 16 years old' USING ERRCODE = '23514';
    END IF;
    NEW.age := date_part('year', age(current_date, NEW.birth_date))::int;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_birth_date_rules ON users;
CREATE TRIGGER users_birth_date_rules BEFORE INSERT OR UPDATE OF birth_date ON users
  FOR EACH ROW EXECUTE FUNCTION users_birth_date_rules();

-- One-time links sent by email. Only a hash of the token is stored; a link is tied to the
-- address it was sent to, so it stops working if the account's email changes.
CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_tokens_user_idx ON email_tokens (user_id, purpose);

-- ---------- Demo content ----------
DELETE FROM spaces WHERE is_demo;
DELETE FROM comments WHERE persona_id IS NOT NULL;
DELETE FROM messages WHERE persona_id IS NOT NULL;
DELETE FROM posts WHERE persona_id IS NOT NULL;
DELETE FROM demo_personas;
