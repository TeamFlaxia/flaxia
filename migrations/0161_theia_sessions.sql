-- E2EE cross-device sync for Theia chat threads (docs/theia.md, docs/e2ee.md).
--
-- Dedicated table rather than reusing vault_items: Theia threads are larger
-- than the vault's 128 KB item payload cap and must not consume the shared
-- 200-row / 5 MB vault item budget. This table stays explicitly Theia-scoped.
-- Only opaque, client-encrypted values are stored: item_key_wrapped is the
-- thread's item key wrapped under VK, payload is AES-GCM ciphertext produced in
-- the browser, and vk_version binds both to the vault key generation. There are
-- no plaintext columns (no title, text, events, or metadata).
CREATE TABLE IF NOT EXISTS theia_sessions (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  item_key_wrapped TEXT NOT NULL,
  payload TEXT NOT NULL,
  vk_version INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_theia_sessions_user_updated
  ON theia_sessions (user_id, updated_at DESC);
