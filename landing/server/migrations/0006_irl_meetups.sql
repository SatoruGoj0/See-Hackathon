-- IRL Meetups (Private Space Meetups + Open 4-6 seat Feed Meetups), partner venues on Spaces, and inline meetup messages.

ALTER TABLE spaces ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE spaces ADD COLUMN IF NOT EXISTS recommended_partners jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Allow inline Meetup Card messages in Space Chat
ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_kind_check;
ALTER TABLE messages ADD CONSTRAINT messages_kind_check CHECK (kind IN ('text', 'guide', 'intro', 'meetup'));

-- Upgrade meetups table from 0004 to support both Space Chat meetups (space_id set) and open Feed meetups (space_id NULL)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'meetups' AND column_name = 'creator_id'
  ) THEN
    ALTER TABLE meetups RENAME COLUMN creator_id TO creator_user_id;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'meetups' AND column_name = 'location_name'
  ) THEN
    ALTER TABLE meetups RENAME COLUMN location_name TO venue_name;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'meetups' AND column_name = 'address'
  ) THEN
    ALTER TABLE meetups RENAME COLUMN address TO venue_address;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'meetups' AND column_name = 'scheduled_at'
  ) THEN
    ALTER TABLE meetups RENAME COLUMN scheduled_at TO starts_at;
  END IF;
END $$;

ALTER TABLE meetups ALTER COLUMN space_id DROP NOT NULL;
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS intention text NOT NULL DEFAULT 'friendship' CHECK (intention IN ('friendship', 'collaboration'));
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS city text NOT NULL DEFAULT 'Tbilisi';
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS district text;
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS partner_id text;
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS longitude double precision;
ALTER TABLE meetups ADD COLUMN IF NOT EXISTS max_seats smallint NOT NULL DEFAULT 6;

ALTER TABLE meetups DROP CONSTRAINT IF EXISTS meetups_max_seats_check;
ALTER TABLE meetups ADD CONSTRAINT meetups_max_seats_check CHECK (max_seats BETWEEN 4 AND 6);

ALTER TABLE meetups DROP CONSTRAINT IF EXISTS meetups_status_check;
UPDATE meetups SET status = 'scheduled' WHERE status IN ('proposed', 'confirmed');
ALTER TABLE meetups ALTER COLUMN status SET DEFAULT 'scheduled';
ALTER TABLE meetups ADD CONSTRAINT meetups_status_check CHECK (status IN ('scheduled', 'completed', 'cancelled'));

CREATE INDEX IF NOT EXISTS meetups_feed_starts_idx
  ON meetups (intention, city, starts_at)
  WHERE space_id IS NULL AND status = 'scheduled';

CREATE INDEX IF NOT EXISTS meetups_space_starts_idx
  ON meetups (space_id, starts_at)
  WHERE space_id IS NOT NULL;

ALTER TABLE messages ADD COLUMN IF NOT EXISTS meetup_id uuid REFERENCES meetups(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS meetup_attendees (
  meetup_id uuid NOT NULL REFERENCES meetups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rsvp_status text NOT NULL CHECK (rsvp_status IN ('going', 'checked_in', 'cancelled')),
  checked_in_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meetup_id, user_id)
);

CREATE INDEX IF NOT EXISTS meetup_attendees_user_idx ON meetup_attendees (user_id, rsvp_status);

-- Preserve any RSVPs created under 0004's meetup_rsvps table
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'meetup_rsvps'
  ) THEN
    INSERT INTO meetup_attendees (meetup_id, user_id, rsvp_status, created_at)
    SELECT meetup_id,
           user_id,
           CASE WHEN status = 'declined' THEN 'cancelled' ELSE 'going' END,
           updated_at
    FROM meetup_rsvps
    ON CONFLICT (meetup_id, user_id) DO NOTHING;
  END IF;
END $$;
