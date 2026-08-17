import type { NextFunction, Request, RequestHandler, Response } from 'express';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  static badRequest(message: string, detail?: Record<string, unknown>) {
    return new ApiError(400, 'bad_request', message, detail);
  }
  static unauthorized(message = 'Authentication required.') {
    return new ApiError(401, 'unauthorized', message);
  }
  static forbidden(message = 'You do not have permission to do that.') {
    return new ApiError(403, 'forbidden', message);
  }
  static notFound(message = 'Not found.') {
    return new ApiError(404, 'not_found', message);
  }
  static conflict(message: string) {
    return new ApiError(409, 'conflict', message);
  }
  static payloadTooLarge(message: string) {
    return new ApiError(413, 'payload_too_large', message);
  }
  static tooManyRequests(message = 'Too many requests. Slow down.') {
    return new ApiError(429, 'rate_limited', message);
  }
}

/** Wraps an async handler so rejected promises reach the error middleware. */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}
