import type { Response } from 'express';
import { config } from '../config.js';
import { resolveStoredPath } from '../services/storage.js';

/** Builds a Content-Disposition value that is safe for any filename. */
export function attachmentHeader(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Hands the file off to nginx via X-Accel-Redirect so Node never streams
 * hundreds of megabytes itself. Falls back to a direct send when running
 * without the reverse proxy (local development).
 */
export function serveStoredFile(
  res: Response,
  relativePath: string,
  options: { contentType?: string; downloadName?: string; cacheSeconds?: number } = {},
): void {
  if (options.contentType) res.type(options.contentType);
  if (options.downloadName) {
    res.setHeader('Content-Disposition', attachmentHeader(options.downloadName));
  }
  res.setHeader(
    'Cache-Control',
    options.cacheSeconds ? `public, max-age=${options.cacheSeconds}` : 'no-store',
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const absolute = resolveStoredPath(relativePath);

  if (config.X_ACCEL_ENABLED) {
    const internalPath = `${config.X_ACCEL_PREFIX}/${relativePath.split('/').map(encodeURIComponent).join('/')}`;
    res.setHeader('X-Accel-Redirect', internalPath);
    res.end();
    return;
  }

  res.sendFile(absolute, { dotfiles: 'deny' });
}
