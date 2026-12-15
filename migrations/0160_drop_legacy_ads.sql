-- The ad system moved to the Flaxia Ads service (ads.flaxia.app).
-- Its schema lives in the flaxia-ads repository (packages/server/schema.sql).
--
-- BEFORE DEPLOY: this migration is irreversible. Export a production D1
-- backup of `ads`, `ad_interactions` and `ad_config`
-- (e.g. `wrangler d1 export <db> --remote --output ads-backup.sql`) or obtain
-- explicit sign-off that the data is disposable.
DROP TABLE IF EXISTS ad_interactions;
DROP TABLE IF EXISTS ads;
DROP TABLE IF EXISTS ad_config;
