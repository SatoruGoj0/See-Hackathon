-- Support real compatibility-based Spaces, matching queue requests, and in-person meetups.
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active_at timestamptz;

ALTER TABLE spaces ADD COLUMN IF NOT EXISTS match_score smallint CHECK (match_score BETWEEN 0 AND 100);
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS match_reasons jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS max_members smallint NOT NULL DEFAULT 6 CHECK (max_members BETWEEN 2 AND 12);
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'));
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS external_room_id text;
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS match_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('friendship', 'collaboration')),
  interests text[] NOT NULL DEFAULT '{}',
  city text,
  connect_internationally boolean NOT NULL DEFAULT false,
  min_group_size smallint NOT NULL DEFAULT 4 CHECK (min_group_size BETWEEN 2 AND 6),
  max_group_size smallint NOT NULL DEFAULT 6 CHECK (max_group_size BETWEEN 2 AND 6 AND max_group_size >= min_group_size),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'matched', 'cancelled', 'expired')),
  matched_space_id uuid REFERENCES spaces(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS match_requests_user_mode_pending_idx
  ON match_requests (user_id, mode)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS match_requests_pending_mode_idx
  ON match_requests (mode, created_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS meetups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  location_name text NOT NULL CHECK (char_length(location_name) BETWEEN 1 AND 160),
  address text,
  scheduled_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'cancelled', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meetups_space_scheduled_idx ON meetups (space_id, scheduled_at);

CREATE TABLE IF NOT EXISTS meetup_rsvps (
  meetup_id uuid NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('going', 'maybe', 'declined')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meetup_id, user_id)
);
