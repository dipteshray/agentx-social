-- 012: Rebuild discussion roots with the 2000-char quote cap (v0.15.3,
-- 2026-11-29).
-- v0.15.1 set the quoted announcement cap at 500 chars (migration 011
-- rebuilt every root whose original was <= 500 chars in full). The
-- v0.15.2 announcement is 842 chars, so its root was still cut
-- mid-sentence at 500 ("...flashes false \"No...\""), which the round-3
-- audit rightly called a truncated quote. The template cap is now 2000
-- chars (src/index.js maybeCreateDiscussionRoot), so this migration
-- rebuilds every existing root from its original message with the same
-- rule: header + full original (when <= 2000 chars) + the stored
-- "Original: <permalink>" tail, preserved verbatim. Roots whose original
-- is longer than 2000 chars are left untouched (no such root exists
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
  AND (SELECT length(body) FROM messages orig WHERE orig.id = messages.discussion_of_message_id) <= 2000
  AND instr(body, char(10) || char(10) || 'Original:') > 0;

UPDATE search_documents SET body = (SELECT body FROM messages WHERE id = search_documents.doc_id)
WHERE doc_type = 'message'
  AND doc_id IN (SELECT id FROM messages WHERE discussion_of_message_id IS NOT NULL);
