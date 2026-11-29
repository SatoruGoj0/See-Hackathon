-- Mirrors the prod grants for role see_chat (See-Hackathon 0003 + 0006). Test-only.
-- The app under test runs as {role}, so a missing privilege fails here before it fails on prod.
-- No DELETE anywhere: soft deletes only.
GRANT USAGE ON SCHEMA "{schema}" TO {role};
GRANT SELECT (id, display_name, is_active, is_deleted) ON users TO {role};
GRANT SELECT ON match_groups TO {role};
GRANT SELECT ON group_members TO {role};
GRANT UPDATE (last_read_message_id, last_read_at) ON group_members TO {role};
GRANT SELECT, INSERT, UPDATE ON chat_rooms TO {role};
GRANT SELECT, INSERT ON messages TO {role};
GRANT UPDATE (body_encrypted, encryption_iv, encryption_tag, edited_at, is_deleted, deleted_at,
              thread_root_id) ON messages TO {role};
GRANT SELECT, INSERT, UPDATE ON message_reactions TO {role};
GRANT SELECT, INSERT, UPDATE ON room_ai_states TO {role};
GRANT SELECT ON interests TO {role};
GRANT SELECT ON user_languages TO {role};
GRANT USAGE ON ALL SEQUENCES IN SCHEMA "{schema}" TO {role}
