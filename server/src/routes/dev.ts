import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { ApiError, asyncHandler } from '../lib/http.js';
import { assetMetadataSchema } from '../lib/validation.js';
import { requireAdmin } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { adminLimiter } from '../middleware/rateLimit.js';
import { getAssetById } from '../services/assets.js';
import { audit } from '../services/audit.js';
import { bundleUploadMiddleware, ingestAsset, multerFiles } from '../services/ingest.js';
import {
  activeJob,
  getJob,
  previewImport,
  requestCancel,
  startImport,
} from '../services/importJobs.js';
import { discardTemp } from '../services/storage.js';
import type { AssetCategory, AssetPlatform } from '../types.js';

/**
 * Local development tooling. Mounted only when DEV_TOOLS_ENABLED is set, which
 * config.ts refuses to accept on a non-localhost site — so these routes cannot
 * exist on a deployed instance, rather than merely being hidden there.
 *
 * The seeding endpoint attributes an upload to an arbitrary Discord ID. That is
 * useful for populating a local catalogue with realistic authorship, and would
 * be a serious impersonation hole in production.
 */
export const devRouter = Router();

devRouter.use(adminLimiter, requireAdmin);

const seedSchema = z.object({
  // Discord snowflakes; the account need not exist on this site yet.
  discordId: z.string().regex(/^\d{15,25}$/, 'must be a numeric Discord user ID'),
  username: z
    .string()
    .trim()
    .max(64)
    .regex(/^[\w. -]*$/, 'may only contain letters, numbers, dots, dashes, and spaces')
    .optional(),
  autoApprove: z
    .union([z.boolean(), z.enum(['true', 'false', 'on', ''])])
    .optional()
    .transform((v) => v === true || v === 'true' || v === 'on'),
});

devRouter.get(
  '/status',
  asyncHandler(async (_req, res) => {
    const { rows } = await query<{ count: number }>(
      `SELECT count(*)::bigint AS count FROM users WHERE last_login_at IS NULL`,
    );
    res.json({
      enabled: true,
      siteUrl: config.SITE_URL,
      seededUsers: rows[0]?.count ?? 0,
      activeImportId: activeJob()?.id ?? null,
    });
  }),
);

// ═══ ModelSaber import ═════════════════════════════════════

const discordIdSchema = z.object({
  discordId: z.string().regex(/^\d{15,25}$/, 'must be a numeric Discord user ID'),
});

/** What an import would do, without fetching a single asset file. */
devRouter.post(
  '/import/modelsaber/preview',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const { discordId } = discordIdSchema.parse(req.body);
    res.json(await previewImport(discordId));
  }),
);

devRouter.post(
  '/import/modelsaber',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const { discordId } = discordIdSchema.parse(req.body);
    const { autoApprove, limit } = z
      .object({
        autoApprove: z.boolean().optional().default(true),
        limit: z.coerce.number().int().min(0).max(5000).optional(),
      })
      .parse(req.body);

    const job = await startImport({
      discordId,
      autoApprove,
      approvedBy: req.user!.id,
      limit,
    });

    await audit(req, {
      action: 'dev.import_started',
      targetType: 'import',
      targetId: job.id,
      detail: { source: 'modelsaber', discord_id: discordId, queued: job.total, autoApprove },
    });

    res.status(202).json({ job });
  }),
);

devRouter.get(
  '/import/:id',
  asyncHandler(async (req, res) => {
    const job = getJob(String(req.params.id));
    if (!job) throw ApiError.notFound('No such import job.');
    // The item list grows unboundedly; send only the tail for the live view.
    res.json({ job: { ...job, items: job.items.slice(-40) } });
  }),
);

devRouter.post(
  '/import/:id/cancel',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    if (!requestCancel(id)) throw ApiError.notFound('No running import with that id.');
    await audit(req, { action: 'dev.import_cancelled', targetType: 'import', targetId: id });
    res.json({ ok: true });
  }),
);

/**
 * Creates the asset exactly as a real upload would — same format validation,
 * same malware scan, same duplicate rejection — but under a chosen identity.
 */
devRouter.post(
  '/seed-upload',
  csrfProtection,
  bundleUploadMiddleware,
  asyncHandler(async (req, res) => {
    const { bundleFile, coverFile } = multerFiles(req);

    try {
      if (!bundleFile) throw ApiError.badRequest('An asset bundle file is required.');
      if (!coverFile) throw ApiError.badRequest('A cover image is required.');

      const seed = seedSchema.parse({
        discordId: req.body.discordId,
        username: req.body.username || undefined,
        autoApprove: req.body.autoApprove,
      });

      const metadata = assetMetadataSchema.parse({
        platform: req.body.platform,
        category: req.body.category,
        title: req.body.title,
        description: req.body.description ?? '',
        tags: req.body.tags ?? [],
      });

      // Find or create the target. A placeholder has last_login_at NULL, so it
      // is distinguishable in the admin user list; if that Discord account ever
      // signs in for real, it claims this same row and inherits the uploads.
      const username = seed.username || `seed-${seed.discordId.slice(-6)}`;
      const { rows } = await query<{ id: number; created: boolean }>(
        `INSERT INTO users (discord_id, discord_username)
         VALUES ($1, $2)
         ON CONFLICT (discord_id) DO UPDATE SET discord_id = EXCLUDED.discord_id
         RETURNING id, (xmax = 0) AS created`,
        [seed.discordId, username],
      );
      const target = rows[0]!;

      const { assetId, detail } = await ingestAsset({
        uploaderId: target.id,
        platform: metadata.platform as AssetPlatform,
        category: metadata.category as AssetCategory,
        title: metadata.title,
        description: metadata.description,
        tags: metadata.tags,
        bundleFile,
        coverFile,
        approvedBy: seed.autoApprove ? req.user!.id : null,
      });

      // Logged as its own action so seeded content is always separable from
      // genuine uploads when reading the audit trail.
      await audit(req, {
        action: 'dev.asset_seeded',
        targetType: 'asset',
        targetId: assetId,
        detail: {
          ...detail,
          seeded_for_discord_id: seed.discordId,
          seeded_for_user_id: target.id,
          created_placeholder_user: target.created,
          auto_approved: seed.autoApprove,
        },
      });

      res.status(201).json({
        asset: await getAssetById(assetId),
        createdPlaceholderUser: target.created,
      });
    } finally {
      await discardTemp(bundleFile?.path, coverFile?.path);
    }
  }),
);
