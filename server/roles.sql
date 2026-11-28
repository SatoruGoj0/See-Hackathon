-- Run once as the postgres superuser:  sudo -u postgres psql -f server/roles.sql
-- Replace the CHANGE_ME passwords first (or set them afterwards with \password).

CREATE ROLE see_owner  LOGIN PASSWORD 'CHANGE_ME_OWNER';   -- runs migrations, owns tables
CREATE ROLE see_chat   LOGIN PASSWORD 'CHANGE_ME_CHAT';    -- chat VPS
CREATE ROLE see_matching LOGIN PASSWORD 'CHANGE_ME_MATCHING'; -- matching VPS

CREATE DATABASE see OWNER see_owner;
\connect see

-- pgcrypto must be created by a superuser
CREATE EXTENSION IF NOT EXISTS pgcrypto;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO see_chat, see_matching;

-- App roles can read/write rows but never DELETE (soft-delete only) or change the schema.
ALTER DEFAULT PRIVILEGES FOR ROLE see_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE ON TABLES TO see_chat, see_matching;
ALTER DEFAULT PRIVILEGES FOR ROLE see_owner IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO see_chat, see_matching;
