import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../lib/http.js';
import { audit } from '../services/audit.js';
import {
  SESSION_COOKIE,
  clearSessionCookies,
  resolveSession,
  revokeAllSessionsForUser,
} from '../services/sessions.js';

/**
 * Populates req.user / req.session when a valid session cookie is present.
 * Never rejects anonymous requests — public routes rely on that.
 */
export async function attachSession(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== 'string' || token.length === 0) return next();

  try {
    const resolved = await resolveSession(token);
    if (!resolved) {
      clearSessionCookies(res);
      return next();
    }

    // A ban takes effect immediately, mid-session.
    if (resolved.user.isBanned) {
      await revokeAllSessionsForUser(resolved.user.id, null);
      clearSessionCookies(res);
      req.user = resolved.user;
      await audit(req, {
        action: 'session.blocked_banned_user',
        outcome: 'failure',
        targetType: 'user',
        targetId: resolved.user.id,
      });
      delete req.user;
      return next();
    }

    req.user = resolved.user;
    req.session = resolved.session;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(ApiError.unauthorized('Sign in with Discord to continue.'));
  return next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(ApiError.unauthorized('Sign in with Discord to continue.'));
  if (!req.user.isAdmin) return next(ApiError.forbidden('Administrator access required.'));
  return next();
}

export function requireOwner(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(ApiError.unauthorized('Sign in with Discord to continue.'));
  if (!req.user.isOwner) return next(ApiError.forbidden('Owner access required.'));
  return next();
}
