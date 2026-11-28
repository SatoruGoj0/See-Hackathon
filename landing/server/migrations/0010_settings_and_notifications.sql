-- Notification settings, unread tracking and email notifications.

-- What each member wants to hear about. Browser notifications are also switched on per device
-- in the app; these choices apply everywhere.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_messages boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_meetups boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_spaces boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_new_space boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_digest boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_digest_at timestamptz;

-- Unread messages: everything after last_read_at that someone else wrote.
-- email_sent_at: when the "you're in a new Space" email went out (existing members: never needed).
ALTER TABLE space_members ADD COLUMN IF NOT EXISTS last_read_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE space_members ADD COLUMN IF NOT EXISTS joined_email_sent_at timestamptz;
UPDATE space_members SET joined_email_sent_at = now() WHERE joined_email_sent_at IS NULL;

