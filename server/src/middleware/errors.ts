import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { ApiError } from '../lib/http.js';
import { audit } from '../services/audit.js';

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found.' } });
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (res.headersSent) return next(err);

  if (err instanceof ApiError) {
    // A refused privileged action is a security signal worth keeping: failed
    // CSRF checks, cross-site posts, and attempts to touch protected accounts.
    if (err.status === 403) {
      void audit(req, {
        action: 'security.request_denied',
        outcome: 'failure',
        detail: { code: err.code, reason: err.message },
      });
    }
    res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.detail ? { detail: err.detail } : {}) },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'validation_failed',
        message: 'Some fields are invalid.',
        detail: err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'That file is larger than the allowed limit.'
        : 'The upload could not be processed.';
    res.status(413).json({ error: { code: 'upload_rejected', message } });
    return;
  }

  // Anything reaching here is a bug or an outage: log it in full server-side,
  // return nothing that could describe internals to the caller.
  console.error('[error]', req.method, req.originalUrl, err);
  void audit(req, {
    action: 'server.error',
    outcome: 'failure',
    detail: { message: err instanceof Error ? err.message : String(err) },
  });
  res.status(500).json({
    error: { code: 'internal_error', message: 'Something went wrong on our end.' },
  });
}
