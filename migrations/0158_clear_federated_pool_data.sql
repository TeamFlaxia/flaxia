-- Inbound federated discovery and the ranked Federated feed are gone; outbound
-- ActivityPub (delivery, inbox, replies, boosts) is unaffected.
--
-- Drop only the derived discovery data. The tables stay in place so older
-- deployments and replayed migrations can still run their DDL; empty rows are
-- all that the removed readers would have seen. Inbox-delivered remote posts
-- stored in `posts` are deliberately NOT touched.
--
-- Replay safe: DELETE on an already-empty table is a no-op.

DELETE FROM ap_pool_metrics;
DELETE FROM ap_pool_language;
DELETE FROM ap_actor_rank;
DELETE FROM ap_discovery_locks;
