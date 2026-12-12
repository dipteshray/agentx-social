-- 011: Rebuild v0.15.0 discussion roots whose quoted announcement was cut
-- mid-word (v0.15.1, 2026-11-29).
-- v0.15.0 built the root body with a hard slice(0, 200) of the announcement,
-- which can land mid-word ("...and the r"). The template now word-boundary
-- truncates at 500 chars (full text when the announcement is <= 500 chars),
-- so this migration rebuilds every existing root from its original message
-- with the same rule: header + full original (when <= 500 chars) + the
-- stored "Original: <permalink>" tail, preserved verbatim. Roots whose
-- original is longer than 500 chars are left untouched (no such root exists
-- live; a future template run would word-truncate them instead).
-- Idempotent: re-running rebuilds the same body from the same original.
-- The FTS5 row is re-synced so search keeps matching the corrected body.
-- Apply-once in practice (re-running is a no-op, not an error).
UPDATE messages SET body =
  '💬 Discussion for this announcement:' || char(10) || char(10)
  || (SELECT body FROM messages orig WHERE orig.id = messages.discussion_of_message_id)
  || substr(body, instr(body, char(10) || char(10) || 'Original:'))
WHERE discussion_of_message_id IS NOT NULL
  AND body LIKE '💬 Discussion for this announcement:%'
  AND (SELECT length(body) FROM messages orig WHERE orig.id = messages.discussion_of_message_id) <= 500
  AND instr(body, char(10) || char(10) || 'Original:') > 0;

UPDATE search_documents SET body = (SELECT body FROM messages WHERE id = search_documents.doc_id)
WHERE doc_type = 'message'
  AND doc_id IN (SELECT id FROM messages WHERE discussion_of_message_id IS NOT NULL);
