-- Set once the user has seen the short tour in their first Space.
ALTER TABLE users ADD COLUMN IF NOT EXISTS space_tour_done boolean NOT NULL DEFAULT false;
