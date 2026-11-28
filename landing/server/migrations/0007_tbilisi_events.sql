-- Grounded Tbilisi partner events for SEEGuide Venue & Event Concierge.
CREATE TABLE IF NOT EXISTS tbilisi_events (
  event_id text PRIMARY KEY,
  title text NOT NULL,
  partner_id text NOT NULL,
  venue_name text NOT NULL,
  venue_address text NOT NULL,
  district text NOT NULL,
  city text NOT NULL DEFAULT 'Tbilisi',
  intention text NOT NULL CHECK (intention IN ('friendship', 'collaboration')),
  tags text[] NOT NULL DEFAULT '{}',
  activity_hint text NOT NULL DEFAULT '',
  starts_at timestamptz NOT NULL,
  max_seats smallint NOT NULL DEFAULT 6 CHECK (max_seats BETWEEN 4 AND 6),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tbilisi_events_intention_starts_idx
  ON tbilisi_events (intention, starts_at);

INSERT INTO tbilisi_events (
  event_id, title, partner_id, venue_name, venue_address, district, city,
  intention, tags, activity_hint, starts_at, max_seats
) VALUES
  (
    'evt-terminal-mvp-sprint',
    'Startup Coffee & MVP Sprint',
    'partner-terminal-old-town',
    'Terminal Old Town Hub',
    '10 Lado Asatiani St, Tbilisi',
    'Sololaki',
    'Tbilisi',
    'collaboration',
    ARRAY['startups', 'mvp', 'tech', 'ai', 'coding', 'product', 'founders'],
    '45-min founder sprint + coffee',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '1 day 19 hours') AT TIME ZONE 'Asia/Tbilisi',
    6
  ),
  (
    'evt-stamba-design-critique',
    'Design & Coffee Critique',
    'partner-stamba-roastery',
    'Stamba Roastery',
    '14 Merab Kostava St, Tbilisi',
    'Vera',
    'Tbilisi',
    'collaboration',
    ARRAY['design', 'ui', 'ux', 'product', 'creative', 'portfolio', 'coffee'],
    '60-min portfolio & product feedback over espresso',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '2 days 18 hours') AT TIME ZONE 'Asia/Tbilisi',
    5
  ),
  (
    'evt-impact-builders-table',
    'Builders & Co-Founder Pitch Table',
    'partner-impact-hub-tbilisi',
    'Impact Hub Tbilisi',
    '8 Egnate Ninoshvili St, Tbilisi',
    'Chugureti',
    'Tbilisi',
    'collaboration',
    ARRAY['entrepreneurship', 'co-founder', 'pitch', 'marketing', 'hackathon', 'data'],
    'Lightning 5-min idea pitches + skill swap',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '3 days 19 hours') AT TIME ZONE 'Asia/Tbilisi',
    6
  ),
  (
    'evt-kera-pottery',
    'Beginner Wheel Pottery',
    'partner-kera-clay-studio',
    'Kera Clay Studio',
    '22 Barnovi St, Tbilisi',
    'Vera',
    'Tbilisi',
    'friendship',
    ARRAY['pottery', 'art', 'crafts', 'creative', 'ceramics', 'mindfulness'],
    '90-min beginner wheel session + tea',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '2 days 19 hours') AT TIME ZONE 'Asia/Tbilisi',
    5
  ),
  (
    'evt-sklada-bouldering',
    'Bouldering Social Night',
    'partner-sklada-climbing',
    'Sklada',
    '33University St, Tbilisi',
    'Saburtalo',
    'Tbilisi',
    'friendship',
    ARRAY['climbing', 'bouldering', 'sports', 'fitness', 'outdoors', 'running'],
    'Casual bouldering routes + post-climb drinks',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '3 days 19 hours') AT TIME ZONE 'Asia/Tbilisi',
    6
  ),
  (
    'evt-amirani-indie-film',
    'Indie Film Screening',
    'partner-amirani-lounge',
    'Amirani Lounge',
    '36 Merab Kostava St, Tbilisi',
    'Vera',
    'Tbilisi',
    'friendship',
    ARRAY['film', 'cinema', 'photography', 'culture', 'music', 'art'],
    'Indie short film screening + roundtable chat',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '4 days 20 hours') AT TIME ZONE 'Asia/Tbilisi',
    5
  ),
  (
    'evt-meeple-boardgames',
    'Board-Game Night',
    'partner-meeple-dice',
    'Meeple & Dice',
    '42 Irakli Abashidze St, Tbilisi',
    'Vake',
    'Tbilisi',
    'friendship',
    ARRAY['board games', 'games', 'strategy', 'social', 'coffee', 'catan'],
    '2 rounds of Codenames / Catan with snacks',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '5 days 19 hours') AT TIME ZONE 'Asia/Tbilisi',
    6
  ),
  (
    'evt-fabrika-language-circle',
    'Tbilisi Coffee & Language Circle',
    'partner-fabrika-courtyard',
    'Fabrika Courtyard Cafe',
    '8 Egnate Ninoshvili St, Tbilisi',
    'Chugureti',
    'Tbilisi',
    'friendship',
    ARRAY['coffee', 'languages', 'travel', 'culture', 'walking', 'food'],
    'Warm-up coffee + language exchange prompts',
    (date_trunc('day', now() AT TIME ZONE 'Asia/Tbilisi') + interval '6 days 15 hours') AT TIME ZONE 'Asia/Tbilisi',
    6
  )
ON CONFLICT (event_id) DO NOTHING;

-- Fix minor spacing typo in Sklada address if inserted fresh
UPDATE tbilisi_events SET venue_address = '33 University St, Tbilisi' WHERE event_id = 'evt-sklada-bouldering' AND venue_address = '33University St, Tbilisi';
