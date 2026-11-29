-- PageRank-like reputation for federated actors.
--
-- The discovery pool ranks candidate actors by this score before reading their
-- Outboxes, so an actor that is connected to the local social graph is sampled
-- more often than a random remote account. Ranks are derived data: deleting
-- the table only makes discovery fall back to `ap_actors.fetched_at`.
--
-- Replay safe: applying this migration twice leaves the rows untouched.

CREATE TABLE IF NOT EXISTS ap_actor_rank (
  actor_id   TEXT PRIMARY KEY,
  domain     TEXT,
  rank       REAL NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ap_actor_rank_domain_rank ON ap_actor_rank(domain, rank DESC);
