import { Router } from 'express';
import { z } from 'zod';
import { query } from '../db/pool.js';
import { ApiError, asyncHandler } from '../lib/http.js';
import { assertValidCombination, assetEditSchema, uuidSchema } from '../lib/validation.js';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { getAssetById, getAssetFiles, listAssets } from '../services/assets.js';
import { audit } from '../services/audit.js';
import { revokeSession } from '../services/sessions.js';
import { deleteStoredFile } from '../services/storage.js';
import {
  BUNDLE_EXTENSION_REGEX,
  bundleExtension,
  type AssetCategory,
  type AssetPlatform,
} from '../types.js';

export const meRouter = Router();

// ── Who am I ───────────────────────────────────────────────
meRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    if (!req.user || !req.session) {
      res.json({ user: null, csrfToken: null });
      return;
    }
    res.json({
      user: req.user,
      csrfToken: req.session.csrfSecret,
      sessionExpiresAt: req.session.expiresAt.toISOString(),
    });
  }),
);

// ── My uploads (any status) ────────────────────────────────
meRouter.get(
  '/uploads',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { page } = z
      .object({ page: z.coerce.number().int().min(1).max(10_000).default(1) })
      .parse(req.query);

    const result = await listAssets({ uploaderId: req.user!.id, status: 'any', page });
    res.json(result);
  }),
);

// ── Edit my own asset (returns it to the review queue) ─────
meRouter.patch(
  '/uploads/:id',
  requireAuth,
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);
    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');
    if (files.uploaderId !== req.user!.id) {
      throw ApiError.forbidden('You can only edit your own uploads.');
    }

    const patch = assetEditSchema.parse(req.body);

    // A patch may change platform, category, both, or neither, so the pair is
    // resolved against the stored row before being validated together.
    const platform = (patch.platform ?? files.platform) as AssetPlatform;
    const category = (patch.category ?? files.category) as AssetCategory;
    assertValidCombination(platform, category);

    // Moving an asset changes which extension its file should carry.
    const changed = platform !== files.platform || category !== files.category;
    const newExtension = changed ? bundleExtension(platform, category) : null;

    await query(
      `UPDATE assets
          SET title = $2, description = $3, tags = $4,
              platform = $5::asset_platform, category = $6::asset_category,
              bundle_filename = CASE
                WHEN $7::text IS NULL THEN bundle_filename
                ELSE regexp_replace(bundle_filename, $8::text, '') || $7::text
              END,
              status = 'pending', status_reason = NULL,
              reviewed_at = NULL, reviewed_by = NULL, updated_at = now()
        WHERE id = $1`,
      [
        id,
        patch.title,
        patch.description,
        patch.tags,
        platform,
        category,
        newExtension,
        BUNDLE_EXTENSION_REGEX,
      ],
    );

    await audit(req, {
      action: 'asset.edited_by_uploader',
      targetType: 'asset',
      targetId: id,
      detail: { title: patch.title, returned_to_review: true },
    });

    res.json({ asset: await getAssetById(id) });
  }),
);

// ── Delete my own asset ────────────────────────────────────
meRouter.delete(
  '/uploads/:id',
  requireAuth,
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);
    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');
    if (files.uploaderId !== req.user!.id) {
      throw ApiError.forbidden('You can only delete your own uploads.');
    }

    // Soft-delete the row so the audit trail stays intact; the payload itself
    // is removed from disk immediately.
    await query('UPDATE assets SET deleted_at = now(), updated_at = now() WHERE id = $1', [id]);
    await deleteStoredFile(files.bundlePath);
    await deleteStoredFile(files.coverPath);

    await audit(req, { action: 'asset.deleted_by_uploader', targetType: 'asset', targetId: id });
    res.status(204).end();
  }),
);

// ── My sessions ────────────────────────────────────────────
meRouter.get(
  '/sessions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { rows } = await query(
      `SELECT id, ip, user_agent, created_at, last_seen_at, expires_at
         FROM sessions
        WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        ORDER BY last_seen_at DESC
        LIMIT 100`,
      [req.user!.id],
    );

    res.json({
      sessions: rows.map((r) => ({
        id: r.id,
        ip: r.ip,
        userAgent: r.user_agent,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        expiresAt: r.expires_at,
        isCurrent: r.id === req.session!.id,
      })),
    });
  }),
);

meRouter.delete(
  '/sessions/:id',
  requireAuth,
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { rows } = await query<{ user_id: number }>(
      'SELECT user_id FROM sessions WHERE id = $1',
      [id],
    );
    if (!rows[0] || rows[0].user_id !== req.user!.id) {
      throw ApiError.notFound('That session does not exist.');
    }

    await revokeSession(id, req.user!.id);
    await audit(req, { action: 'session.revoked_by_self', targetType: 'session', targetId: id });
    res.status(204).end();
  }),
);
