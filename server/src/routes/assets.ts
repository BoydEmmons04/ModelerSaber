import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler } from '../lib/http.js';
import { serveStoredFile } from '../lib/serveFile.js';
import { uuidSchema } from '../lib/validation.js';
import { getAssetById, getAssetFiles, listAssets } from '../services/assets.js';
import { ASSET_CATEGORIES, ASSET_PLATFORMS } from '../types.js';

export const assetsRouter = Router();

const browseQuerySchema = z.object({
  platform: z.enum(ASSET_PLATFORMS as unknown as [string, ...string[]]).optional(),
  category: z.enum(ASSET_CATEGORIES as unknown as [string, ...string[]]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  sort: z.enum(['newest', 'oldest', 'downloads', 'title']).default('newest'),
  q: z.string().trim().max(80).optional(),
  tag: z.string().trim().max(24).optional(),
});

// ── Public catalogue: approved assets only, 20 per page ────
assetsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const q = browseQuerySchema.parse(req.query);
    const result = await listAssets({
      status: 'approved',
      platform: q.platform as never,
      category: q.category as never,
      page: q.page,
      sort: q.sort,
      search: q.q,
      tag: q.tag,
    });
    res.json(result);
  }),
);

// ── Public detail view ─────────────────────────────────────
assetsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const asset = await getAssetById(id);
    if (!asset) throw ApiError.notFound('That asset does not exist.');

    const isOwnUpload = req.user?.id === asset.uploader.id;
    if (asset.status !== 'approved' && !req.user?.isAdmin && !isOwnUpload) {
      // Do not reveal that an unapproved asset exists.
      throw ApiError.notFound('That asset does not exist.');
    }

    res.json({ asset });
  }),
);

// ── Cover image ────────────────────────────────────────────
assetsRouter.get(
  '/:id/cover',
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);
    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');

    const isOwnUpload = req.user?.id === files.uploaderId;
    if (files.status !== 'approved' && !req.user?.isAdmin && !isOwnUpload) {
      throw ApiError.notFound('That asset does not exist.');
    }

    serveStoredFile(res, files.coverPath, {
      contentType: 'image/webp',
      cacheSeconds: files.status === 'approved' ? 86_400 : 0,
    });
  }),
);
