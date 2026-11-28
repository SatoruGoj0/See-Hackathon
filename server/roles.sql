-- Run once as the postgres superuser:  sudo -u postgres psql -f server/roles.sql
-- Set the passwords afterwards with \password <role> (keeps them out of this file and shell history).
-- Safe to run again: roles that already exist are skipped.

DO $$
DECLARE r TEXT;
BEGIN
    FOREACH r IN ARRAY ARRAY['see_owner', 'see_chat', 'see_matching', 'see_app'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('CREATE ROLE %I LOGIN', r);
        END IF;
    END LOOP;
END $$;
-- see_owner     runs migrations and owns the tables
-- see_chat      chat VPS
-- see_matching  matching VPS
-- see_app       SEE web app API

SELECT 'CREATE DATABASE see OWNER see_owner'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'see')\gexec
\connect see

-- pgcrypto must be created by a superuser
CREATE EXTENSION IF NOT EXISTS pgcrypto;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO see_chat, see_matching, see_app;

-- Table rights are granted per role in migrations (see 0003). No role gets DELETE: rows are soft-deleted.
