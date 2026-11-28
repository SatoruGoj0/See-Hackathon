CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  google_sub text UNIQUE NOT NULL,
  email text,
  display_name text NOT NULL DEFAULT '',
  avatar_url text,
  bio text,
  age integer,
  is_student boolean,
  university text,
  intentions text[] NOT NULL DEFAULT '{}',
  onboarded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS demo_personas (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  initials text NOT NULL,
  tagline text NOT NULL DEFAULT '',
  hue integer NOT NULL DEFAULT 200
);

CREATE TABLE IF NOT EXISTS spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('friendship','collaboration')),
  description text NOT NULL DEFAULT '',
  is_demo boolean NOT NULL DEFAULT false,
  persona_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS space_members (
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS space_members_user_idx ON space_members (user_id, space_id);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  persona_id uuid REFERENCES demo_personas(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text','guide','intro')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_space_created_idx ON messages (space_id, created_at);

CREATE TABLE IF NOT EXISTS posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode text NOT NULL CHECK (mode IN ('friendship','collaboration')),
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  persona_id uuid REFERENCES demo_personas(id) ON DELETE SET NULL,
  tag text NOT NULL DEFAULT '',
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posts_mode_created_idx ON posts (mode, created_at DESC);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  persona_id uuid REFERENCES demo_personas(id) ON DELETE SET NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 800),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_post_idx ON comments (post_id, created_at);

CREATE TABLE IF NOT EXISTS games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('two_truths','would_you_rather')),
  options text[] NOT NULL,
  lie_index integer,
  revealed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS games_space_created_idx ON games (space_id, created_at DESC);

CREATE TABLE IF NOT EXISTS game_votes (
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  choice integer NOT NULL CHECK (choice BETWEEN 0 AND 5),
  PRIMARY KEY (game_id, user_id)
);

-- Demo seed (safe to re-run)
INSERT INTO demo_personas (id, name, initials, tagline, hue) VALUES
 ('10000000-0000-0000-0000-000000000001','Nino Beridze','NB','Film photography, slow mornings, hiking Mtatsminda',215),
 ('10000000-0000-0000-0000-000000000002','Luka Kapanadze','LK','Board games and late-night khachapuri debates',200),
 ('10000000-0000-0000-0000-000000000003','Mariam Lomidze','ML','Learning Korean, collecting vinyl',230),
 ('10000000-0000-0000-0000-000000000004','Giorgi Tsiklauri','GT','Product designer, building a climate app',160),
 ('10000000-0000-0000-0000-000000000005','Ana Javakhishvili','AJ','Data science student, looking for a co-founder',150),
 ('10000000-0000-0000-0000-000000000006','Davit Maisuradze','DM','Full-stack dev, hackathon regular',140)
ON CONFLICT (id) DO NOTHING;

INSERT INTO spaces (id, name, mode, description, is_demo, persona_ids) VALUES
 ('20000000-0000-0000-0000-000000000001','Weekend Wanderers','friendship','A demo Space for people who like coffee walks, photo trips and good conversation.',true,
   ARRAY['10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003']::uuid[]),
 ('20000000-0000-0000-0000-000000000002','Build Club','collaboration','A demo Space for makers who want to ship a side project together.',true,
   ARRAY['10000000-0000-0000-0000-000000000004','10000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000006']::uuid[])
ON CONFLICT (id) DO NOTHING;

INSERT INTO messages (id, space_id, persona_id, kind, body, created_at) VALUES
 ('40000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',NULL,'guide','Welcome to Weekend Wanderers. This is a demo Space while we prepare your real match. Start with a hello and one thing that made you smile this week.', now() - interval '3 hours'),
 ('40000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','text','Hi all! I found a new bakery near Rustaveli, anyone up for a Saturday morning walk?', now() - interval '160 minutes'),
 ('40000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','text','Count me in. I can bring a pocket board game for after.', now() - interval '140 minutes'),
 ('40000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','text','Yes please. Also, has anyone tried the Two Truths game here yet?', now() - interval '2 hours'),
 ('40000000-0000-0000-0000-000000000005','20000000-0000-0000-0000-000000000002',NULL,'guide','Welcome to Build Club. This is a demo Space. Share what you are building or what skill you want to put to work.', now() - interval '4 hours'),
 ('40000000-0000-0000-0000-000000000006','20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000004','text','Hey! I am prototyping a carbon tracker for students. Need someone strong on data.', now() - interval '210 minutes'),
 ('40000000-0000-0000-0000-000000000007','20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000005','text','That is right up my alley. I can help with the model side.', now() - interval '3 hours'),
 ('40000000-0000-0000-0000-000000000008','20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000006','text','I can wire up the backend. Should we aim for a demo by next Friday?', now() - interval '150 minutes')
ON CONFLICT (id) DO NOTHING;

INSERT INTO posts (id, mode, persona_id, tag, body, created_at) VALUES
 ('30000000-0000-0000-0000-000000000001','friendship','10000000-0000-0000-0000-000000000001','Hangout','Planning a sunrise photo walk up to Narikala this Sunday. Slow pace, coffee after. Who is in?', now() - interval '1 hour'),
 ('30000000-0000-0000-0000-000000000002','friendship','10000000-0000-0000-0000-000000000002','Games night','Hosting a small board game night on Thursday. Catan, Codenames and snacks. Beginners welcome.', now() - interval '5 hours'),
 ('30000000-0000-0000-0000-000000000003','friendship','10000000-0000-0000-0000-000000000003','Language','Looking for a language exchange partner: my Korean for your Spanish or Italian.', now() - interval '1 day'),
 ('30000000-0000-0000-0000-000000000004','friendship','10000000-0000-0000-0000-000000000001','Interests','Anyone else into film cameras? Thinking of starting a small monthly darkroom meetup.', now() - interval '2 days'),
 ('30000000-0000-0000-0000-000000000005','collaboration','10000000-0000-0000-0000-000000000004','Project call','Building a carbon tracker for university students. Looking for a data person and a marketer.', now() - interval '2 hours'),
 ('30000000-0000-0000-0000-000000000006','collaboration','10000000-0000-0000-0000-000000000005','Co-founder','Data science student exploring edtech ideas. Want to meet people who like to validate fast.', now() - interval '8 hours'),
 ('30000000-0000-0000-0000-000000000007','collaboration','10000000-0000-0000-0000-000000000006','Hackathon','Team forming for the December hackathon. I do full-stack; need design and pitch skills.', now() - interval '1 day'),
 ('30000000-0000-0000-0000-000000000008','collaboration','10000000-0000-0000-0000-000000000004','Skill swap','Offering Figma mentoring in exchange for help with Python basics.', now() - interval '3 days')
ON CONFLICT (id) DO NOTHING;

INSERT INTO comments (id, post_id, persona_id, body, created_at) VALUES
 ('50000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000003','I am in, if it is not raining!', now() - interval '50 minutes'),
 ('50000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Codenames is my favourite. Saving a seat.', now() - interval '4 hours'),
 ('50000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000005','10000000-0000-0000-0000-000000000005','Sent you a message in Build Club.', now() - interval '1 hour'),
 ('50000000-0000-0000-0000-000000000004','30000000-0000-0000-0000-000000000007','10000000-0000-0000-0000-000000000004','I can do the design side.', now() - interval '20 hours')
ON CONFLICT (id) DO NOTHING;

-- Profile fields added after the first export (idempotent)
ALTER TABLE users ADD COLUMN IF NOT EXISTS interests text[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS connect_internationally boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS posts_user_idx ON posts (user_id);
