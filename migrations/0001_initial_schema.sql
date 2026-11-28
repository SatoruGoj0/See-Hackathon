-- pgcrypto is created by server/roles.sql (needs superuser)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. მომხმარებლები
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    birth_date DATE NOT NULL,
    bio_encrypted BYTEA,
    city TEXT,
    country TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    location_updated_at TIMESTAMPTZ,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- სასაუბრო ენები
CREATE TABLE user_languages (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    language_code VARCHAR(16) NOT NULL,
    proficiency VARCHAR(16) NOT NULL DEFAULT 'conversational',
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (user_id, language_code)
);

-- ინტერესები / თემები
CREATE TABLE interests (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    category TEXT,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE user_interests (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    interest_id INT NOT NULL REFERENCES interests(id) ON DELETE RESTRICT,
    weight SMALLINT NOT NULL DEFAULT 1,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (user_id, interest_id)
);

-- 2. მეჩინგის მოთხოვნები და დადასტურების პროცესი (2-6 მონაწილე)
CREATE TABLE match_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    creator_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    goal_type VARCHAR(50) NOT NULL,
    topic_id INT REFERENCES interests(id) ON DELETE RESTRICT,
    title TEXT,
    min_group_size SMALLINT NOT NULL DEFAULT 2 CHECK (min_group_size >= 2),
    max_group_size SMALLINT NOT NULL DEFAULT 6 CHECK (max_group_size <= 6 AND max_group_size >= min_group_size),
    preferred_min_age SMALLINT CHECK (preferred_min_age >= 13),
    preferred_max_age SMALLINT CHECK (preferred_max_age <= 120),
    radius_km DOUBLE PRECISION DEFAULT 10.0,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    status VARCHAR(20) NOT NULL DEFAULT 'open', -- 'open', 'pending_consent', 'matched', 'cancelled', 'expired'
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- დამეჩილი ჯგუფები (2-6 წევრი)
CREATE TABLE match_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id INT REFERENCES interests(id) ON DELETE RESTRICT,
    goal_type VARCHAR(50),
    meetup_location_name TEXT,
    meetup_lat DOUBLE PRECISION,
    meetup_lng DOUBLE PRECISION,
    meetup_scheduled_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL DEFAULT 'pending_consent', -- 'pending_consent', 'active', 'dissolved', 'completed'
    ai_icebreaker_sent BOOLEAN NOT NULL DEFAULT FALSE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ჯგუფის წევრები, მეჩინგზე დათანხმება და ჩათის სტატუსი
CREATE TABLE group_members (
    group_id UUID NOT NULL REFERENCES match_groups(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    request_id UUID REFERENCES match_requests(id) ON DELETE RESTRICT,
    role VARCHAR(20) NOT NULL DEFAULT 'member', -- 'member', 'organizer'
    consent_status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending', 'accepted', 'declined'
    consented_at TIMESTAMPTZ,
    member_status VARCHAR(20) NOT NULL DEFAULT 'active', -- 'active', 'left', 'removed', 'archived'
    last_read_message_id UUID,
    last_read_at TIMESTAMPTZ,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    PRIMARY KEY (group_id, user_id)
);

-- 3. ჩათის ოთახები, მესიჯები და AI აგენტი
CREATE TABLE chat_rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID UNIQUE NOT NULL REFERENCES match_groups(id) ON DELETE RESTRICT,
    ai_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID NOT NULL REFERENCES chat_rooms(id) ON DELETE RESTRICT,
    sender_id UUID REFERENCES users(id) ON DELETE RESTRICT, -- NULL როცა sender_type = 'ai_agent' ან 'system'
    sender_type VARCHAR(20) NOT NULL DEFAULT 'user', -- 'user', 'ai_agent', 'system'
    reply_to_message_id UUID REFERENCES messages(id) ON DELETE RESTRICT,
    message_type VARCHAR(20) NOT NULL DEFAULT 'text', -- 'text', 'icebreaker', 'meetup_proposal', 'system'
    body_encrypted BYTEA NOT NULL,
    encryption_iv BYTEA,
    encryption_tag BYTEA,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    edited_at TIMESTAMPTZ
);

-- AI აგენტის კონტექსტი/მდგომარეობა თითო ჩათის ოთახზე
CREATE TABLE room_ai_states (
    room_id UUID PRIMARY KEY REFERENCES chat_rooms(id) ON DELETE RESTRICT,
    first_prompt_sent BOOLEAN NOT NULL DEFAULT FALSE,
    last_ai_message_at TIMESTAMPTZ,
    conversation_stage VARCHAR(32) NOT NULL DEFAULT 'icebreaker', -- 'icebreaker', 'warm_up', 'meetup_prompt', 'idle'
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- რეაქციები მესიჯებზე
CREATE TABLE message_reactions (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    emoji VARCHAR(32) NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (message_id, user_id, emoji)
);

-- წაკითხვის სტატუსები
CREATE TABLE message_read_receipts (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (message_id, user_id)
);

-- 4. ინდექსები (აქტიური/წაუშიშველი ჩანაწერებისთვის)
CREATE INDEX idx_match_requests_open_topic
    ON match_requests (topic_id, created_at DESC)
    WHERE status = 'open' AND is_deleted = FALSE;

CREATE INDEX idx_match_groups_active
    ON match_groups (status, created_at DESC)
    WHERE is_deleted = FALSE;

CREATE INDEX idx_group_members_user_active
    ON group_members (user_id, consent_status, member_status)
    WHERE is_deleted = FALSE;

CREATE INDEX idx_messages_room_created_id
    ON messages (room_id, created_at DESC, id DESC)
    WHERE is_deleted = FALSE;

CREATE INDEX idx_messages_reply_to
    ON messages (reply_to_message_id)
    WHERE reply_to_message_id IS NOT NULL AND is_deleted = FALSE;

CREATE INDEX idx_users_location
    ON users (latitude, longitude)
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND is_active = TRUE AND is_deleted = FALSE;
