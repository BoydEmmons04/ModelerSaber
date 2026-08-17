import rateLimit, { type Options } from 'express-rate-limit';
import type { Request } from 'express';
import { clientIp } from '../lib/ip.js';

// nginx enforces the first line of rate limiting; these are the application's
// own backstop so the API stays protected if it is ever reached directly.
function make(overrides: Partial<Options>) {
  return rateLimit({
    windowMs: 60_000,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req: Request) => clientIp(req) ?? 'unknown',
    handler: (_req, res) => {
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests. Slow down.' },
      });
    },
    ...overrides,
  });
}

export const generalLimiter = make({ limit: 600 });
export const authLimiter = make({ limit: 20 });
export const uploadLimiter = make({ windowMs: 10 * 60_000, limit: 10 });
export const downloadLimiter = make({ limit: 120 });
export const adminLimiter = make({ limit: 300 });
