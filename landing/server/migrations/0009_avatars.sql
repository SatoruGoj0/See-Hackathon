-- Profile photos uploaded by members. The image is stored here (small JPEG, metadata removed);
-- users.avatar_url points at /api/avatars/<user id>?v=<version> while one is set.
CREATE TABLE IF NOT EXISTS avatars (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  image bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
