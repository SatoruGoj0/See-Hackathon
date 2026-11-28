-- Keyset pagination: (created_at, id) ordering for the feed and the chat.
CREATE INDEX IF NOT EXISTS posts_mode_created_id_idx ON posts (mode, created_at DESC, id DESC);
DROP INDEX IF EXISTS posts_mode_created_idx;
CREATE INDEX IF NOT EXISTS messages_space_created_id_idx ON messages (space_id, created_at, id);
DROP INDEX IF EXISTS messages_space_created_idx;
CREATE INDEX IF NOT EXISTS comments_user_idx ON comments (user_id);
CREATE INDEX IF NOT EXISTS post_likes_user_idx ON post_likes (user_id);
CREATE INDEX IF NOT EXISTS game_votes_user_idx ON game_votes (user_id);

-- "Clear chat for me": messages up to this moment are hidden for this member only.
ALTER TABLE space_members ADD COLUMN IF NOT EXISTS cleared_at timestamptz;

-- Spaces a user left on their own. Automatic assignment never puts them back.
CREATE TABLE IF NOT EXISTS space_exits (
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  left_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);
