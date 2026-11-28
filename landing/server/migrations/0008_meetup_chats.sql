-- Each open feed meetup gets its own chat: a Space of kind 'meetup'. Everyone who is going
-- (RSVP 'going' or checked in) is a member, so they can open the chat; cancelling the RSVP
-- removes them. Meetups planned inside a group Space keep using that Space's chat.

ALTER TABLE spaces ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'group';
ALTER TABLE spaces DROP CONSTRAINT IF EXISTS spaces_kind_check;
ALTER TABLE spaces ADD CONSTRAINT spaces_kind_check CHECK (kind IN ('group', 'meetup'));

ALTER TABLE meetups ADD COLUMN IF NOT EXISTS chat_space_id uuid UNIQUE REFERENCES spaces(id) ON DELETE SET NULL;

-- Chats for feed meetups created before this migration.
DO $$
DECLARE
  mt record;
  chat_id uuid;
BEGIN
  FOR mt IN SELECT * FROM meetups WHERE space_id IS NULL AND chat_space_id IS NULL LOOP
    INSERT INTO spaces (name, mode, description, city, kind, max_members)
    VALUES (left(mt.title, 120), mt.intention, left(mt.description, 500), mt.city, 'meetup', mt.max_seats)
    RETURNING id INTO chat_id;
    UPDATE meetups SET chat_space_id = chat_id WHERE id = mt.id;
    INSERT INTO space_members (space_id, user_id)
    SELECT chat_id, a.user_id FROM meetup_attendees a
    WHERE a.meetup_id = mt.id AND a.rsvp_status IN ('going', 'checked_in')
    ON CONFLICT DO NOTHING;
  END LOOP;
END $$;
