import { Router } from 'express';
import { ApiError, asyncHandler } from '../lib/http.js';
import { assetMetadataSchema } from '../lib/validation.js';
import { requireAuth } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { uploadLimiter } from '../middleware/rateLimit.js';
import { getAssetById } from '../services/assets.js';
import { audit } from '../services/audit.js';
import { bundleUploadMiddleware, ingestAsset, multerFiles } from '../services/ingest.js';
import { discardTemp } from '../services/storage.js';
import type { AssetCategory, AssetPlatform } from '../types.js';

export const uploadRouter = Router();

uploadRouter.post(
  '/',
  uploadLimiter,
  requireAuth,
  csrfProtection,
  bundleUploadMiddleware,
  asyncHandler(async (req, res) => {
    const { bundleFile, coverFile } = multerFiles(req);
    let attemptedTitle: string | null = null;

    try {
      if (!bundleFile) throw ApiError.badRequest('An asset bundle file is required.');
      if (!coverFile) throw ApiError.badRequest('A cover image is required.');

      const metadata = assetMetadataSchema.parse({
        platform: req.body.platform,
        category: req.body.category,
        title: req.body.title,
        description: req.body.description ?? '',
        tags: req.body.tags ?? [],
      });
      attemptedTitle = metadata.title;

      const { assetId, detail } = await ingestAsset({
        uploaderId: req.user!.id,
        platform: metadata.platform as AssetPlatform,
        category: metadata.category as AssetCategory,
        title: metadata.title,
        description: metadata.description,
        tags: metadata.tags,
        bundleFile,
        coverFile,
      });

      await audit(req, {
        action: 'asset.uploaded',
        targetType: 'asset',
        targetId: assetId,
        detail,
      });

      res.status(201).json({ asset: await getAssetById(assetId) });
    } catch (err) {
      // Every rejected submission is recorded — a blocked malware upload is
      // exactly the event an operator needs to see afterwards.
      if (err instanceof ApiError) {
        await audit(req, {
          action: 'asset.upload_rejected',
          outcome: 'failure',
          detail: {
            code: err.code,
            reason: err.message,
            title: attemptedTitle,
            bundle_filename: bundleFile?.originalname ?? null,
            bundle_bytes: bundleFile?.size ?? null,
            ...(err.detail ?? {}),
          },
        });
      }
      throw err;
    } finally {
      await discardTemp(bundleFile?.path, coverFile?.path);
    }
  }),
);
