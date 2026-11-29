-- Restore the posts_search_* triggers dropped with the old posts table so
-- search_documents stays in sync with post inserts/updates/deletes.
-- Split from 0158 to stay under D1's per-request CPU limit (code 7429).
DROP TRIGGER IF EXISTS posts_search_ad;
CREATE TRIGGER posts_search_ad
AFTER DELETE ON posts
BEGIN
  DELETE FROM search_documents WHERE document_type = 'post' AND ref_id = old.id;
END;

DROP TRIGGER IF EXISTS posts_search_ai;
CREATE TRIGGER posts_search_ai
AFTER INSERT ON posts
BEGIN
  INSERT INTO search_documents (
    document_type, ref_id, author_id, author, title, body, tags, is_game, created_at
  )
  VALUES (
    'post',
    new.id,
    new.user_id,
    new.username,
    '',
    trim(COALESCE(new.text, '') || ' ' || COALESCE(new.game_description, '')),
    COALESCE(new.hashtags, '[]'),
    CASE
      WHEN COALESCE(new.payload_key, '') != '' OR COALESCE(new.swf_key, '') != '' THEN 1
      ELSE 0
    END,
    new.created_at
  )
  ON CONFLICT (document_type, ref_id) DO UPDATE SET
    author_id = excluded.author_id,
    author = excluded.author,
    title = excluded.title,
    body = excluded.body,
    tags = excluded.tags,
    is_game = excluded.is_game,
    created_at = excluded.created_at,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
END;

DROP TRIGGER IF EXISTS posts_search_au;
CREATE TRIGGER posts_search_au
AFTER UPDATE OF text, game_description, hashtags, payload_key, swf_key, username, created_at ON posts
WHEN old.text IS NOT new.text
  OR old.game_description IS NOT new.game_description
  OR old.hashtags IS NOT new.hashtags
  OR old.payload_key IS NOT new.payload_key
  OR old.swf_key IS NOT new.swf_key
  OR old.username IS NOT new.username
  OR old.created_at IS NOT new.created_at
BEGIN
  INSERT INTO search_documents (
    document_type, ref_id, author_id, author, title, body, tags, is_game, created_at
  )
  VALUES (
    'post',
    new.id,
    new.user_id,
    new.username,
    '',
    trim(COALESCE(new.text, '') || ' ' || COALESCE(new.game_description, '')),
    COALESCE(new.hashtags, '[]'),
    CASE
      WHEN COALESCE(new.payload_key, '') != '' OR COALESCE(new.swf_key, '') != '' THEN 1
      ELSE 0
    END,
    new.created_at
  )
  ON CONFLICT (document_type, ref_id) DO UPDATE SET
    author_id = excluded.author_id,
    author = excluded.author,
    title = excluded.title,
    body = excluded.body,
    tags = excluded.tags,
    is_game = excluded.is_game,
    created_at = excluded.created_at,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
END;
