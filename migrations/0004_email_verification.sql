-- 0004_email_verification.sql
-- Email confirmation and password reset for the SEE web app.
-- No BEGIN/COMMIT: scripts/migrate.sh runs each file in one transaction.

-- When the user proved they own the email. Google accounts count as confirmed.
ALTER TABLE users ADD COLUMN email_verified_at TIMESTAMPTZ;
UPDATE users SET email_verified_at = created_at WHERE google_sub IS NOT NULL;

-- One-time links sent by email. Only a SHA-256 hash of the token is stored.
-- A link works once, until expires_at, and only while the account still has the same email.
CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    purpose VARCHAR(20) NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
    email TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_email_tokens_user_open ON email_tokens (user_id, purpose) WHERE used_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON email_tokens TO see_app;
