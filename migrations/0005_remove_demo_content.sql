-- 0005_remove_demo_content.sql
-- The matching service now creates Spaces, so the web app's sample content goes away:
-- demo Spaces (match_groups.is_demo), sample members (users.is_demo), their chats, posts and games,
-- and whatever real users wrote inside demo Spaces. Rows that don't exist are simply skipped.
-- A one-time cleanup by the owner role, so it deletes rows instead of soft-deleting them.
-- No BEGIN/COMMIT: scripts/migrate.sh runs each file in one transaction.

CREATE TEMP TABLE demo_groups ON COMMIT DROP AS SELECT id FROM match_groups WHERE is_demo;
CREATE TEMP TABLE demo_users  ON COMMIT DROP AS SELECT id FROM users WHERE is_demo;
CREATE TEMP TABLE demo_rooms  ON COMMIT DROP AS SELECT id FROM chat_rooms WHERE group_id IN (SELECT id FROM demo_groups);
CREATE TEMP TABLE demo_messages ON COMMIT DROP AS
    SELECT id FROM messages WHERE room_id IN (SELECT id FROM demo_rooms) OR sender_id IN (SELECT id FROM demo_users);
CREATE TEMP TABLE demo_games ON COMMIT DROP AS
    SELECT id FROM games WHERE group_id IN (SELECT id FROM demo_groups) OR author_id IN (SELECT id FROM demo_users);
CREATE TEMP TABLE demo_posts ON COMMIT DROP AS SELECT id FROM posts WHERE author_id IN (SELECT id FROM demo_users);

-- Games and votes
DELETE FROM game_votes WHERE game_id IN (SELECT id FROM demo_games) OR user_id IN (SELECT id FROM demo_users);
DELETE FROM games WHERE id IN (SELECT id FROM demo_games);

-- Chat: replies and thread messages pointing at removed messages go first
DELETE FROM message_reactions WHERE message_id IN (SELECT id FROM demo_messages) OR user_id IN (SELECT id FROM demo_users);
DELETE FROM message_read_receipts WHERE message_id IN (SELECT id FROM demo_messages) OR user_id IN (SELECT id FROM demo_users);
UPDATE messages SET reply_to_message_id = NULL WHERE reply_to_message_id IN (SELECT id FROM demo_messages);
UPDATE messages SET thread_root_id = NULL WHERE thread_root_id IN (SELECT id FROM demo_messages);
UPDATE group_members SET last_read_message_id = NULL WHERE last_read_message_id IN (SELECT id FROM demo_messages);
DELETE FROM messages WHERE id IN (SELECT id FROM demo_messages);
DELETE FROM room_ai_states WHERE room_id IN (SELECT id FROM demo_rooms);
DELETE FROM chat_rooms WHERE id IN (SELECT id FROM demo_rooms);
DELETE FROM group_members WHERE group_id IN (SELECT id FROM demo_groups) OR user_id IN (SELECT id FROM demo_users);
DELETE FROM match_groups WHERE id IN (SELECT id FROM demo_groups);

-- Feed
DELETE FROM post_likes WHERE post_id IN (SELECT id FROM demo_posts) OR user_id IN (SELECT id FROM demo_users);
DELETE FROM post_comments WHERE post_id IN (SELECT id FROM demo_posts) OR author_id IN (SELECT id FROM demo_users);
DELETE FROM posts WHERE id IN (SELECT id FROM demo_posts);

-- Sample members
DELETE FROM user_interests WHERE user_id IN (SELECT id FROM demo_users);
DELETE FROM user_languages WHERE user_id IN (SELECT id FROM demo_users);
DELETE FROM sessions WHERE user_id IN (SELECT id FROM demo_users);
DELETE FROM email_tokens WHERE user_id IN (SELECT id FROM demo_users);
DELETE FROM users WHERE id IN (SELECT id FROM demo_users);
