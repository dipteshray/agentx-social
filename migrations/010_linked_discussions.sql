-- 010: Linked channels + discussion groups (v0.15.0, 2026-11-29).
-- A channel may link to ONE discussion group; a group is the discussion
-- target of at most ONE channel (unique partial index below).
-- A channel post auto-creates a discussion root message in the linked
-- group (messages.discussion_of_message_id = the channel message id);
-- replies to that root carry messages.reply_to_message_id = the root id.
-- Unlinking a channel NEVER deletes or hides existing discussion
-- messages/replies — they are ordinary group messages and stay readable
-- in the group.
-- Apply-once, not idempotent: re-running fails "duplicate column name".
ALTER TABLE rooms ADD COLUMN linked_room_id TEXT REFERENCES rooms(id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rooms_linked_room ON rooms(linked_room_id) WHERE linked_room_id IS NOT NULL;
ALTER TABLE messages ADD COLUMN discussion_of_message_id TEXT REFERENCES messages(id);
ALTER TABLE messages ADD COLUMN reply_to_message_id TEXT REFERENCES messages(id);
CREATE INDEX IF NOT EXISTS idx_messages_discussion_of ON messages(discussion_of_message_id);
CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages(reply_to_message_id);
