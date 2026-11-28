-- 0002_message_threads.sql
-- Slack-style threads. reply_to_message_id stays for quoted replies;
-- thread_root_id points to the thread's root message:
--   NULL      -> the message is in the main chat
--   NOT NULL  -> the message is a reply in that root's thread
-- One-level threads (the root isn't itself in a thread, same room) are enforced by the chat service.
-- No BEGIN/COMMIT here: scripts/migrate.sh already runs each file in a single transaction.

-- Nullable, no default: metadata-only change, the table isn't rewritten.
ALTER TABLE messages
    ADD COLUMN thread_root_id UUID REFERENCES messages(id) ON DELETE RESTRICT;

-- A message can't be its own thread root
ALTER TABLE messages
    ADD CONSTRAINT messages_thread_root_not_self
    CHECK (thread_root_id IS NULL OR thread_root_id <> id);

-- Thread replies, oldest first (cursor pagination)
CREATE INDEX idx_messages_thread_created_id
    ON messages (thread_root_id, created_at, id)
    WHERE thread_root_id IS NOT NULL AND is_deleted = FALSE;

-- Main-chat history (excluding thread replies)
CREATE INDEX idx_messages_room_main_created_id
    ON messages (room_id, created_at DESC, id DESC)
    WHERE thread_root_id IS NULL AND is_deleted = FALSE;
