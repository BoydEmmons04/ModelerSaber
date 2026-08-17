import type { Request, Response } from 'express';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { clientIp, userAgent } from '../lib/ip.js';
import type { AuthUser, SessionContext } from '../types.js';

// The __Host- prefix pins the cookie to this exact origin and forbids a
// subdomain from overwriting it. It mandates Secure, so plain-HTTP local dev
// falls back to the unprefixed name.
export const SESSION_COOKIE = config.isProduction ? '__Host-ms_session' : 'ms_session';
export const CSRF_COOKIE = config.isProduction ? '__Host-ms_csrf' : 'ms_csrf';

const HOUR_MS = 3_600_000;

function cookieOptions(maxAgeMs: number) {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeMs,
  };
}

export async function createSession(
  req: Request,
  res: Response,
  userId: number,
): Promise<SessionContext> {
  const token = randomToken(32);
  const csrfSecret = randomToken(32);
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_HOURS * HOUR_MS);

  const { rows } = await query<{ id: string }>(
    `INSERT INTO sessions (user_id, token_hash, csrf_secret, expires_at, ip, user_agent)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id`,
    [userId, sha256(token), csrfSecret, expiresAt, clientIp(req), userAgent(req)],
  );

  const ttl = config.SESSION_TTL_HOURS * HOUR_MS;
  res.cookie(SESSION_COOKIE, token, cookieOptions(ttl));
  // Readable by the SPA so it can echo the value back in the X-CSRF-Token
  // header; on its own the cookie grants nothing.
  res.cookie(CSRF_COOKIE, csrfSecret, { ...cookieOptions(ttl), httpOnly: false });

  return { id: rows[0]!.id, csrfSecret, expiresAt };
}

export function clearSessionCookies(res: Response): void {
  const opts = { path: '/', secure: config.isProduction, sameSite: 'lax' as const };
  res.clearCookie(SESSION_COOKIE, { ...opts, httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...opts, httpOnly: false });
}

interface SessionRow {
  id: string;
  csrf_secret: string;
  expires_at: Date;
  last_seen_at: Date;
  user_id: number;
  discord_id: string;
  discord_username: string;
  discord_global_name: string | null;
  discord_avatar: string | null;
  is_admin: boolean;
  is_owner: boolean;
  is_banned: boolean;
}

export interface ResolvedSession {
  session: SessionContext;
  user: AuthUser;
}

/**
 * Resolves an opaque cookie token to a live session. Returns null for tokens
 * that are unknown, revoked, expired, or idle past the timeout.
 */
export async function resolveSession(token: string): Promise<ResolvedSession | null> {
  const { rows } = await query<SessionRow>(
    `SELECT s.id, s.csrf_secret, s.expires_at, s.last_seen_at,
            u.id AS user_id, u.discord_id, u.discord_username,
            u.discord_global_name, u.discord_avatar,
            u.is_admin, u.is_owner, u.is_banned
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()`,
    [sha256(token)],
  );

  const row = rows[0];
  if (!row) return null;

  const idleLimit = config.SESSION_IDLE_TIMEOUT_HOURS * HOUR_MS;
  if (Date.now() - row.last_seen_at.getTime() > idleLimit) {
    await query(
      `UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [row.id],
    );
    return null;
  }

  // Throttled so a busy session does not write on every request.
  if (Date.now() - row.last_seen_at.getTime() > 60_000) {
    await query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.id]);
  }

  return {
    session: { id: row.id, csrfSecret: row.csrf_secret, expiresAt: row.expires_at },
    user: {
      id: row.user_id,
      discordId: row.discord_id,
      username: row.discord_username,
      globalName: row.discord_global_name,
      avatar: row.discord_avatar,
      isAdmin: row.is_admin,
      isOwner: row.is_owner,
      isBanned: row.is_banned,
    },
  };
}

export async function revokeSession(
  sessionId: string,
  revokedBy: number | null,
): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE sessions SET revoked_at = now(), revoked_by = $2
      WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, revokedBy],
  );
  return (rowCount ?? 0) > 0;
}

export async function revokeAllSessionsForUser(
  userId: number,
  revokedBy: number | null,
): Promise<number> {
  const { rowCount } = await query(
    `UPDATE sessions SET revoked_at = now(), revoked_by = $2
      WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, revokedBy],
  );
  return rowCount ?? 0;
}

export interface ActiveSession {
  id: string;
  userId: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  isBanned: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}

export async function listActiveSessions(currentSessionId: string | null): Promise<ActiveSession[]> {
  const idleCutoff = `${config.SESSION_IDLE_TIMEOUT_HOURS} hours`;
  const { rows } = await query(
    `SELECT s.id, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at,
            u.id AS user_id, u.discord_id, u.discord_username, u.discord_global_name,
            u.discord_avatar, u.is_admin, u.is_owner, u.is_banned
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.revoked_at IS NULL
        AND s.expires_at > now()
        AND s.last_seen_at > now() - $1::interval
      ORDER BY s.last_seen_at DESC
      LIMIT 500`,
    [idleCutoff],
  );

  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    discordId: r.discord_id,
    username: r.discord_username,
    globalName: r.discord_global_name,
    avatar: r.discord_avatar,
    isAdmin: r.is_admin,
    isOwner: r.is_owner,
    isBanned: r.is_banned,
    ip: r.ip,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
    expiresAt: r.expires_at,
    isCurrent: r.id === currentSessionId,
  }));
}

/** Housekeeping: drop rows that can no longer authenticate anyone. */
export async function purgeDeadSessions(): Promise<void> {
  await query(
    `DELETE FROM sessions
      WHERE expires_at < now() - interval '30 days'
         OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')`,
  );
  await query('DELETE FROM oauth_states WHERE expires_at < now()');
}
