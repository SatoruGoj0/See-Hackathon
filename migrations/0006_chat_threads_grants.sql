-- 0006_chat_threads_grants.sql
-- Rights see_chat still lacks for threads, reactions and the AI agent.
-- thread_root_id itself was added in 0002. INSERT on messages is table-level (0003), so it already covers it.
-- No DELETE anywhere. No BEGIN/COMMIT: scripts/migrate.sh runs each file in one transaction.

-- Move a message into or out of a thread
GRANT UPDATE (thread_root_id) ON messages TO see_chat;

-- AI agent context: what group members speak and are interested in
GRANT SELECT ON interests, user_languages TO see_chat;

-- The chat service creates and updates rooms (for example, ai_enabled)
GRANT INSERT, UPDATE ON chat_rooms TO see_chat;
