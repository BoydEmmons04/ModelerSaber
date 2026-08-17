-- Adds the ReeSaber platform.
--
-- 002 creates the enum already containing 'reesaber', so on a fresh database
-- this is a no-op. It exists for databases where 002 ran before ReeSaber was
-- added and the enum only has 'pc' and 'quest' — a migration already recorded
-- as applied never runs again, so the value has to be added here instead.
--
-- ADD VALUE is transaction-safe in PostgreSQL 12+ as long as the new value is
-- not used in the same transaction, which it is not.
ALTER TYPE asset_platform ADD VALUE IF NOT EXISTS 'reesaber';
