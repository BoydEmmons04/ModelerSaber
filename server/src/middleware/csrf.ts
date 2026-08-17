import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { safeEqual } from '../lib/crypto.js';
import { ApiError } from '../lib/http.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Two independent checks guard every state-changing request:
 *   1. Origin/Referer must be this site (blocks cross-site form posts).
 *   2. X-CSRF-Token must match the secret bound to this session (blocks
 *      anything that cannot read our first-party cookie).
 */
export function csrfProtection(req: Request, _res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) return next();

  const origin = req.get('origin') ?? deriveOrigin(req.get('referer'));
  if (!origin || origin !== config.siteOrigin) {
    return next(new ApiError(403, 'csrf_origin', 'Cross-site request blocked.'));
  }

  if (!req.session) {
    return next(ApiError.unauthorized('Sign in with Discord to continue.'));
  }

  const presented = req.get('x-csrf-token');
  if (typeof presented !== 'string' || !safeEqual(presented, req.session.csrfSecret)) {
    return next(new ApiError(403, 'csrf_token', 'Invalid or missing CSRF token.'));
  }

  return next();
}

function deriveOrigin(referer: string | undefined): string | null {
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}
