import { isIP } from 'node:net';
import type { Request } from 'express';

/**
 * The client IP as decided by Express' `trust proxy` setting. Returns null
 * rather than a bogus value so a malformed header can never be written to an
 * INET column or matched against a ban list.
 */
export function clientIp(req: Request): string | null {
  const raw = req.ip ?? '';
  // Express reports IPv4 through an IPv6 socket as ::ffff:1.2.3.4
  const normalized = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return isIP(normalized) ? normalized : null;
}

export function userAgent(req: Request): string | null {
  const ua = req.get('user-agent');
  if (!ua) return null;
  return ua.slice(0, 512);
}
