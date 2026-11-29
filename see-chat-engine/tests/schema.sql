-- Subset of See-Hackathon migrations/0001_initial_schema.sql used by the chat service.
-- Test-only: created in a throwaway schema by tests/test_db.py. Keep in sync with models.py.
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    birth_date DATE NOT NULL,
    bio_encrypted BYTEA,
    city TEXT, country TEXT, latitude DOUBLE PRECISION, longitude DOUBLE PRECISION,
    location_updated_at TIMESTAMPTZ,
    is_active BOOLEAN DEFAULT TRUE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    last_seen_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE match_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    topic_id INTEGER,
    goal_type VARCHAR(50),
    meetup_location_name TEXT, meetup_lat DOUBLE PRECISION, meetup_lng DOUBLE PRECISION,
    meetup_scheduled_at TIMESTAMPTZ,
    status VARCHAR(20) DEFAULT 'pending_consent',
    ai_icebreaker_sent BOOLEAN DEFAULT FALSE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE group_members (
    group_id UUID REFERENCES match_groups(id),
    user_id UUID REFERENCES users(id),
    request_id UUID,
    role VARCHAR(20) DEFAULT 'member',
    consent_status VARCHAR(20) DEFAULT 'pending',
    consented_at TIMESTAMPTZ,
    member_status VARCHAR(20) DEFAULT 'active',
    last_read_message_id UUID,
    last_read_at TIMESTAMPTZ,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    left_at TIMESTAMPTZ,
    PRIMARY KEY (group_id, user_id)
);

CREATE TABLE chat_rooms (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID UNIQUE REFERENCES match_groups(id),
    ai_enabled BOOLEAN DEFAULT TRUE,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id UUID REFERENCES chat_rooms(id),
    sender_id UUID REFERENCES users(id),
    sender_type VARCHAR(20) DEFAULT 'user',
    reply_to_message_id UUID REFERENCES messages(id),
    message_type VARCHAR(20) DEFAULT 'text',
    body_encrypted BYTEA NOT NULL,
    encryption_iv BYTEA,
    encryption_tag BYTEA,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    edited_at TIMESTAMPTZ
);
CREATE INDEX idx_messages_room_created_id ON messages (room_id, created_at DESC, id DESC);

CREATE TABLE room_ai_states (
    room_id UUID PRIMARY KEY REFERENCES chat_rooms(id),
    first_prompt_sent BOOLEAN DEFAULT FALSE,
    last_ai_message_at TIMESTAMPTZ,
    conversation_stage VARCHAR(32) DEFAULT 'icebreaker',
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- migration 0002 (as applied in See-Hackathon)
ALTER TABLE messages ADD COLUMN thread_root_id UUID NULL REFERENCES messages(id) ON DELETE RESTRICT;
ALTER TABLE messages ADD CONSTRAINT messages_thread_root_not_self CHECK (thread_root_id <> id);
CREATE INDEX idx_messages_thread_created_id ON messages (thread_root_id, created_at, id)
    WHERE thread_root_id IS NOT NULL AND is_deleted = FALSE;
CREATE INDEX idx_messages_room_main_created_id ON messages (room_id, created_at DESC, id DESC)
    WHERE thread_root_id IS NULL AND is_deleted = FALSE;

CREATE TABLE message_reactions (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE RESTRICT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    emoji VARCHAR(32) NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE interests (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    label TEXT NOT NULL,
    category TEXT,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE user_languages (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    language_code VARCHAR(16) NOT NULL,
    proficiency VARCHAR(16) NOT NULL DEFAULT 'conversational',
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (user_id, language_code)
)
