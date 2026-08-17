import { Router } from 'express';
import { query } from '../db/pool.js';
import { ApiError, asyncHandler } from '../lib/http.js';
import { serveStoredFile } from '../lib/serveFile.js';
import { uuidSchema } from '../lib/validation.js';
import { downloadLimiter } from '../middleware/rateLimit.js';
import { getAssetFiles } from '../services/assets.js';
import { audit } from '../services/audit.js';

export const downloadRouter = Router();

downloadRouter.get(
  '/:id',
  downloadLimiter,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);

    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');

    // Only approved assets are downloadable; uploaders and admins may pull
    // their own pending files to verify what was uploaded.
    const privileged = req.user?.isAdmin || req.user?.id === files.uploaderId;
    if (files.status !== 'approved' && !privileged) {
      await audit(req, {
        action: 'asset.download_denied',
        outcome: 'failure',
        targetType: 'asset',
        targetId: id,
        detail: { status: files.status },
      });
      throw ApiError.notFound('That asset does not exist.');
    }

    if (files.status === 'approved') {
      await query('UPDATE assets SET download_count = download_count + 1 WHERE id = $1', [id]);
    }

    await audit(req, {
      action: 'asset.downloaded',
      targetType: 'asset',
      targetId: id,
      detail: { bytes: files.bundleSize, anonymous: !req.user },
    });

    serveStoredFile(res, files.bundlePath, {
      contentType: 'application/octet-stream',
      downloadName: files.bundleFilename,
    });
  }),
);
