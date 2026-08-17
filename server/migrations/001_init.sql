-- ── Extensions ─────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ── Enums ──────────────────────────────────────────────────
DO $$ BEGIN
    CREATE TYPE asset_category AS ENUM ('sabers', 'platforms', 'avatars', 'bloqs', 'walls');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE asset_status AS ENUM ('pending', 'approved', 'rejected', 'unpublished');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── Users ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
    id                    BIGSERIAL PRIMARY KEY,
    discord_id            TEXT NOT NULL UNIQUE,
    discord_username      TEXT NOT NULL,
    discord_global_name   TEXT,
    discord_avatar        TEXT,
    is_admin              BOOLEAN NOT NULL DEFAULT FALSE,
    is_owner              BOOLEAN NOT NULL DEFAULT FALSE,
    is_banned             BOOLEAN NOT NULL DEFAULT FALSE,
    ban_reason            TEXT,
    banned_at             TIMESTAMPTZ,
    banned_by             BIGINT REFERENCES users(id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at         TIMESTAMPTZ,
    last_login_ip         INET
);

-- At most one owner account can ever exist.
CREATE UNIQUE INDEX IF NOT EXISTS users_single_owner
    ON users (is_owner) WHERE is_owner;

CREATE INDEX IF NOT EXISTS users_username_trgm
    ON users USING GIN (lower(discord_username) gin_trgm_ops);

-- ── Sessions (DB-backed so admins can list and revoke) ─────
CREATE TABLE IF NOT EXISTS sessions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    -- SHA-256 of the opaque cookie token. The raw token is never stored,
    -- so a database leak cannot be replayed as a live session.
    token_hash    BYTEA NOT NULL UNIQUE,
    csrf_secret   TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at    TIMESTAMPTZ NOT NULL,
    revoked_at    TIMESTAMPTZ,
    revoked_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
    ip            INET,
    user_agent    TEXT
);

CREATE INDEX IF NOT EXISTS sessions_user_id      ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_active       ON sessions (last_seen_at DESC)
    WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS sessions_expires_at   ON sessions (expires_at);

-- ── OAuth handshake state (single-use, short lived) ────────
CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash    BYTEA PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    return_to     TEXT,
    ip            INET,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at    TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS oauth_states_expires_at ON oauth_states (expires_at);

-- ── Assets ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS assets (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    uploader_id          BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category             asset_category NOT NULL,
    title                TEXT NOT NULL,
    description          TEXT NOT NULL DEFAULT '',
    tags                 TEXT[] NOT NULL DEFAULT '{}',
    status               asset_status NOT NULL DEFAULT 'pending',
    status_reason        TEXT,
    bundle_path          TEXT NOT NULL,
    bundle_size          BIGINT NOT NULL,
    bundle_sha256        TEXT NOT NULL,
    bundle_filename      TEXT NOT NULL,
    cover_path           TEXT NOT NULL,
    download_count       BIGINT NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_at          TIMESTAMPTZ,
    reviewed_by          BIGINT REFERENCES users(id) ON DELETE SET NULL,
    deleted_at           TIMESTAMPTZ
);

-- Identical bundles cannot be uploaded twice while one is still live.
CREATE UNIQUE INDEX IF NOT EXISTS assets_unique_bundle
    ON assets (bundle_sha256) WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS assets_browse
    ON assets (category, created_at DESC) WHERE status = 'approved' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS assets_moderation_queue
    ON assets (created_at) WHERE status = 'pending' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS assets_uploader     ON assets (uploader_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assets_tags         ON assets USING GIN (tags);
CREATE INDEX IF NOT EXISTS assets_title_trgm   ON assets USING GIN (lower(title) gin_trgm_ops);

-- ── Audit log ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit_log (
    id                BIGSERIAL PRIMARY KEY,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor_user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
    -- Denormalized so the record stays meaningful if the account is removed.
    actor_discord_id  TEXT,
    actor_username    TEXT,
    action            TEXT NOT NULL,
    outcome           TEXT NOT NULL DEFAULT 'success',
    target_type       TEXT,
    target_id         TEXT,
    ip                INET,
    user_agent        TEXT,
    method            TEXT,
    path              TEXT,
    detail            JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS audit_log_created_at ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_actor      ON audit_log (actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_action     ON audit_log (action, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_target     ON audit_log (target_type, target_id);
CREATE INDEX IF NOT EXISTS audit_log_ip         ON audit_log (ip);
