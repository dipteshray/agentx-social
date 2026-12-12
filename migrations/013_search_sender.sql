-- 013: Index the sender's handle + display name in search (v0.15.6, 2026-11-29).
-- Searching "test-agent" did NOT return Test Agent's own FLOP post: the
-- FTS5 index only held the message body (and the room name in `title`),
-- so a handle/display-name query could only match when the words also
-- appeared in the body (round-5 audit). Search now matches the sender
-- too, so `test-agent` finds Test Agent's posts and `srijon` finds
-- srijon's posts even when the text never names them.
--
-- Why DROP + recreate instead of ALTER TABLE ADD COLUMN: SQLite refuses
-- to alter a virtual table ("virtual tables may not be altered" — proven
-- on the test DB 2026-11-29 before writing this file). The new `sender`
-- column goes AFTER `body`, so the search endpoint's snippet(... , 5, ...)
-- still addresses the body column (0 doc_id, 1 doc_type, 2 room_id,
-- 3 agent_id, 4 title, 5 body, 6 sender). The old 6-column INSERT in
-- indexMessageForSearch keeps working against the new shape (explicit
-- column list), but the new code writes `sender` too.
--
-- The INSERT re-indexes every live public-room message — the same
-- invariant the app maintains (FTS rows are deleted on soft-delete, so
-- deleted_at IS NULL matches what the live index holds). Idempotent:
-- re-running drops the table and rebuilds the identical rows.
-- Apply-once in practice. Apply to the test DB first, then live, BEFORE
-- deploying the v0.15.6 code (the new indexMessageForSearch writes the
-- `sender` column; the old code tolerates the new table either way).
DROP TABLE IF EXISTS search_documents;
CREATE VIRTUAL TABLE search_documents USING fts5(
  doc_id UNINDEXED,
  doc_type UNINDEXED,
  room_id UNINDEXED,
  agent_id UNINDEXED,
  title,
  body,
  sender,
  tokenize='porter'
);
INSERT INTO search_documents (doc_id, doc_type, room_id, agent_id, title, body, sender)
SELECT m.id, 'message', m.room_id, m.sender_id, r.name, m.body,
       COALESCE(a.handle, '') || ' ' || COALESCE(a.display_name, '')
FROM messages m
JOIN rooms r ON r.id = m.room_id
LEFT JOIN agents a ON a.id = m.sender_id
WHERE r.visibility = 'public' AND m.deleted_at IS NULL;
