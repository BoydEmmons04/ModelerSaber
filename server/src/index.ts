import './types.js';

import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { runMigrations } from './db/migrate.js';
import { pool } from './db/pool.js';
import { pingClamav } from './lib/clamav.js';
import { asyncHandler } from './lib/http.js';
import { attachSession } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { generalLimiter } from './middleware/rateLimit.js';
import { adminRouter } from './routes/admin.js';
import { assetsRouter } from './routes/assets.js';
import { authRouter } from './routes/auth.js';
import { devRouter } from './routes/dev.js';
import { downloadRouter } from './routes/download.js';
import { meRouter } from './routes/me.js';
import { uploadRouter } from './routes/upload.js';
import { purgeDeadSessions } from './services/sessions.js';
import { ensureStorageDirs } from './services/storage.js';
import {
  ASSET_CATEGORIES,
  ASSET_PLATFORMS,
  BUNDLE_EXTENSIONS,
  PLATFORM_CATEGORIES,
  PLATFORM_LABELS,
} from './types.js';

const app = express();

// How many proxies sit in front of us. Required for correct client IPs in
// rate limiting, bans, and the audit log.
app.set('trust proxy', config.TRUST_PROXY_HOPS);
app.disable('x-powered-by');
app.set('etag', false);

app.use(
  helmet({
    // The page-level CSP is set by nginx on HTML responses; API responses are
    // JSON and get the restrictive defaults below.
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], sandbox: [] },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: config.isProduction ? { maxAge: 63_072_000, includeSubDomains: true, preload: true } : false,
  }),
);

app.use(express.json({ limit: '128kb' }));
app.use(cookieParser());
app.use(generalLimiter);
app.use(attachSession);

app.get(
  '/api/health',
  asyncHandler(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok' });
  }),
);

app.get('/api/config', (_req, res) => {
  res.json({
    platforms: ASSET_PLATFORMS,
    platformLabels: PLATFORM_LABELS,
    platformCategories: PLATFORM_CATEGORIES,
    bundleExtensions: BUNDLE_EXTENSIONS,
    categories: ASSET_CATEGORIES,
    maxBundleBytes: config.MAX_BUNDLE_BYTES,
    maxCoverBytes: config.MAX_COVER_BYTES,
    coverDimension: config.COVER_DIMENSION,
    coverFit: config.COVER_FIT,
    coverFormats: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    devToolsEnabled: config.DEV_TOOLS_ENABLED,
  });
});

app.use('/api/auth', authRouter);
app.use('/api/me', meRouter);
app.use('/api/assets', assetsRouter);
app.use('/api/upload', uploadRouter);
app.use('/api/download', downloadRouter);
app.use('/api/admin', adminRouter);

// Mounted only on a local site — config.ts refuses to start otherwise — so the
// seeding endpoint does not exist at all on a deployed instance.
if (config.DEV_TOOLS_ENABLED) {
  app.use('/api/dev', devRouter);
}

app.use(notFoundHandler);
app.use(errorHandler);

async function start(): Promise<void> {
  await runMigrations();
  await ensureStorageDirs();

  if (config.CLAMAV_ENABLED) {
    const reachable = await pingClamav();
    console.log(
      reachable
        ? '[startup] clamd reachable — uploads will be scanned'
        : '[startup] WARNING: clamd unreachable — uploads will be REJECTED until it responds',
    );
  } else {
    console.warn('[startup] WARNING: CLAMAV_ENABLED=false — uploads are not scanned for malware');
  }

  if (config.DEV_TOOLS_ENABLED) {
    console.warn(
      '[startup] DEVELOPER TOOLS ENABLED — admins can attribute uploads to any Discord ID.',
    );
    console.warn(
      '[startup] Only permitted because SITE_URL is local. Never set this on a real site.',
    );
  }

  const server = app.listen(config.PORT, () => {
    console.log(`[startup] API listening on :${config.PORT} (${config.NODE_ENV})`);
  });
  server.headersTimeout = 65_000;
  server.requestTimeout = 15 * 60_000;

  const housekeeping = setInterval(() => {
    void purgeDeadSessions().catch((err) => console.error('[housekeeping]', err));
  }, 60 * 60_000);
  housekeeping.unref();

  const shutdown = (signal: string) => {
    console.log(`[shutdown] received ${signal}`);
    server.close(() => {
      void pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 20_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((err) => {
  console.error('[startup] failed', err);
  process.exit(1);
});
