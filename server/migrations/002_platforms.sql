-- Splits the catalogue into PC and Quest. Everything that existed before this
-- migration was PC-only, so the column defaults to 'pc' and backfills cleanly.

DO $$ BEGIN
    CREATE TYPE asset_platform AS ENUM ('pc', 'quest', 'reesaber');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE assets
    ADD COLUMN IF NOT EXISTS platform asset_platform NOT NULL DEFAULT 'pc';

-- Browsing is always scoped to one platform, so the covering index leads with
-- it. The old category-only index is redundant once this exists.
DROP INDEX IF EXISTS assets_browse;
CREATE INDEX IF NOT EXISTS assets_browse
    ON assets (platform, category, created_at DESC)
    WHERE status = 'approved' AND deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS assets_platform
    ON assets (platform) WHERE deleted_at IS NULL;
