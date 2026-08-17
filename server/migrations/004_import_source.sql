-- Tracks where an imported asset came from, so re-running an import skips work
-- it has already done instead of re-downloading every file and relying on the
-- SHA-256 collision to reject it.

ALTER TABLE assets ADD COLUMN IF NOT EXISTS import_source    TEXT;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS import_source_id TEXT;

-- One row per upstream record. Partial so a deleted import can be redone.
CREATE UNIQUE INDEX IF NOT EXISTS assets_import_source_unique
    ON assets (import_source, import_source_id)
    WHERE import_source IS NOT NULL AND deleted_at IS NULL;
