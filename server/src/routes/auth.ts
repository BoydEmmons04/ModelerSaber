import { Router } from 'express';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { ApiError, asyncHandler } from '../lib/http.js';
import { clientIp } from '../lib/ip.js';
import { csrfProtection } from '../middleware/csrf.js';
import { authLimiter } from '../middleware/rateLimit.js';
import { audit } from '../services/audit.js';
import {
  SESSION_COOKIE,
  clearSessionCookies,
  createSession,
  resolveSession,
  revokeSession,
} from '../services/sessions.js';
import { upsertDiscordUser, type DiscordProfile } from '../services/users.js';

const DISCORD_AUTHORIZE = 'https://discord.com/oauth2/authorize';
const DISCORD_TOKEN = 'https://discord.com/api/v10/oauth2/token';
const DISCORD_REVOKE = 'https://discord.com/api/v10/oauth2/token/revoke';
const DISCORD_ME = 'https://discord.com/api/v10/users/@me';

const STATE_TTL_MS = 10 * 60_000;

export const authRouter = Router();

/** Only same-site absolute paths may be used as a post-login destination. */
function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string') return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  return value.slice(0, 300);
}

function pkceChallenge(verifier: string): string {
  return sha256(verifier).toString('base64url');
}

function redirectWithError(res: import('express').Response, code: string): void {
  res.redirect(303, `/?auth_error=${encodeURIComponent(code)}`);
}

// ── Step 1: hand the browser off to Discord ────────────────
authRouter.get(
  '/discord',
  authLimiter,
  asyncHandler(async (req, res) => {
    const state = randomToken(32);
    const verifier = randomToken(48);

    await query(
      `INSERT INTO oauth_states (state_hash, code_verifier, return_to, ip, expires_at)
       VALUES ($1,$2,$3,$4, now() + ($5::text || ' milliseconds')::interval)`,
      [
        sha256(state),
        verifier,
        safeReturnTo(req.query.return_to),
        clientIp(req),
        String(STATE_TTL_MS),
      ],
    );

    const url = new URL(DISCORD_AUTHORIZE);
    url.searchParams.set('client_id', config.DISCORD_CLIENT_ID);
    url.searchParams.set('redirect_uri', config.DISCORD_REDIRECT_URI);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', pkceChallenge(verifier));
    url.searchParams.set('code_challenge_method', 'S256');

    await audit(req, { action: 'auth.login_started' });
    res.redirect(303, url.toString());
  }),
);

// ── Step 2: Discord sends the browser back here ────────────
authRouter.get(
  '/discord/callback',
  authLimiter,
  asyncHandler(async (req, res) => {
    if (typeof req.query.error === 'string') {
      await audit(req, {
        action: 'auth.login_denied',
        outcome: 'failure',
        detail: { reason: String(req.query.error).slice(0, 100) },
      });
      return redirectWithError(res, 'denied');
    }

    const code = req.query.code;
    const state = req.query.state;
    if (typeof code !== 'string' || typeof state !== 'string') {
      await audit(req, { action: 'auth.login_failed', outcome: 'failure', detail: { reason: 'missing_params' } });
      return redirectWithError(res, 'invalid_request');
    }

    // Consume the state atomically: a replayed callback finds nothing.
    const { rows } = await query<{ code_verifier: string; return_to: string | null }>(
      `DELETE FROM oauth_states
        WHERE state_hash = $1 AND expires_at > now()
        RETURNING code_verifier, return_to`,
      [sha256(state)],
    );
    const handshake = rows[0];
    if (!handshake) {
      await audit(req, { action: 'auth.login_failed', outcome: 'failure', detail: { reason: 'bad_state' } });
      return redirectWithError(res, 'expired');
    }

    let accessToken: string;
    try {
      accessToken = await exchangeCode(code, handshake.code_verifier);
    } catch (err) {
      await audit(req, {
        action: 'auth.login_failed',
        outcome: 'failure',
        detail: { reason: 'token_exchange', message: (err as Error).message },
      });
      return redirectWithError(res, 'discord_unavailable');
    }

    let profile: DiscordProfile;
    try {
      profile = await fetchProfile(accessToken);
    } catch (err) {
      await audit(req, {
        action: 'auth.login_failed',
        outcome: 'failure',
        detail: { reason: 'profile_fetch', message: (err as Error).message },
      });
      return redirectWithError(res, 'discord_unavailable');
    } finally {
      // We only need the identity once; do not keep a usable Discord token.
      void revokeDiscordToken(accessToken);
    }

    const { user, created, promotedToOwner } = await upsertDiscordUser(profile, clientIp(req));

    if (user.isBanned) {
      await audit(req, {
        action: 'auth.login_blocked_banned',
        outcome: 'failure',
        targetType: 'user',
        targetId: user.id,
        actor: { id: user.id, discordId: user.discordId, username: user.username },
      });
      return redirectWithError(res, 'banned');
    }

    await createSession(req, res, user.id);
    req.user = user;

    if (created) {
      await audit(req, { action: 'user.registered', targetType: 'user', targetId: user.id });
    }
    if (promotedToOwner) {
      await audit(req, {
        action: 'user.owner_bootstrapped',
        targetType: 'user',
        targetId: user.id,
        detail: { discord_username: user.username },
      });
    }
    await audit(req, { action: 'auth.login_succeeded', targetType: 'user', targetId: user.id });

    res.redirect(303, handshake.return_to || '/');
  }),
);

// ── Logout ─────────────────────────────────────────────────
authRouter.post(
  '/logout',
  authLimiter,
  csrfProtection,
  asyncHandler(async (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string') {
      const resolved = await resolveSession(token);
      if (resolved) {
        await revokeSession(resolved.session.id, resolved.user.id);
        req.user = resolved.user;
        await audit(req, { action: 'auth.logout', targetType: 'session', targetId: resolved.session.id });
      }
    }
    clearSessionCookies(res);
    res.status(204).end();
  }),
);

// ── Discord API helpers ────────────────────────────────────

async function exchangeCode(code: string, verifier: string): Promise<string> {
  const body = new URLSearchParams({
    client_id: config.DISCORD_CLIENT_ID,
    client_secret: config.DISCORD_CLIENT_SECRET,
    grant_type: 'authorization_code',
    code,
    redirect_uri: config.DISCORD_REDIRECT_URI,
    code_verifier: verifier,
  });

  const res = await fetch(DISCORD_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) throw new Error(`Discord token endpoint returned ${res.status}`);

  const json = (await res.json()) as { access_token?: unknown };
  if (typeof json.access_token !== 'string') throw new Error('Discord returned no access token');
  return json.access_token;
}

async function fetchProfile(accessToken: string): Promise<DiscordProfile> {
  const res = await fetch(DISCORD_ME, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) throw new Error(`Discord users/@me returned ${res.status}`);

  const json = (await res.json()) as Record<string, unknown>;
  if (typeof json.id !== 'string' || typeof json.username !== 'string') {
    throw new Error('Discord profile response was malformed');
  }

  return {
    id: json.id,
    username: json.username.slice(0, 64),
    global_name: typeof json.global_name === 'string' ? json.global_name.slice(0, 64) : null,
    avatar: typeof json.avatar === 'string' ? json.avatar.slice(0, 64) : null,
  };
}

async function revokeDiscordToken(accessToken: string): Promise<void> {
  try {
    await fetch(DISCORD_REVOKE, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.DISCORD_CLIENT_ID,
        client_secret: config.DISCORD_CLIENT_SECRET,
        token: accessToken,
      }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Best effort: the token expires on its own regardless.
  }
}

// A mismatch here surfaces as an opaque Discord error page, so fail at boot.
if (new URL(config.DISCORD_REDIRECT_URI).origin !== config.siteOrigin) {
  console.error(
    `Configuration error: DISCORD_REDIRECT_URI (${config.DISCORD_REDIRECT_URI}) ` +
      `must be on the same origin as SITE_URL (${config.siteOrigin}).`,
  );
  process.exit(1);
}
