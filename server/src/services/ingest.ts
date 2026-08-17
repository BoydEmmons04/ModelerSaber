import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Request } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { query } from '../db/pool.js';
import { scanFile } from '../lib/clamav.js';
import { randomToken } from '../lib/crypto.js';
import { ApiError } from '../lib/http.js';
import { inspectPreset } from '../lib/preset.js';
import { detectContainer, describeUnrecognised } from '../lib/container.js';
import {
  ALL_BUNDLE_EXTENSIONS,
  CONTAINER_LABELS,
  EXTENSION_TARGETS,
  PLATFORM_CONTAINERS,
  PLATFORM_FORMATS,
  PLATFORM_LABELS,
  acceptedExtensions,
  bundleExtension,
  type AssetCategory,
  type AssetPlatform,
} from '../types.js';
import { TMP_DIR, deleteStoredFile, hashFile, storeBundle, storeCover } from './storage.js';

/**
 * Shared multipart parser. Both the public upload route and the dev seeding
 * route use this exact instance so their limits can never drift apart.
 */
export const bundleUploadMiddleware = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_DIR),
    // Never derive the temp name from client input.
    filename: (_req, _file, cb) => cb(null, `${randomToken(16)}.part`),
  }),
  limits: {
    fileSize: config.MAX_BUNDLE_BYTES,
    files: 2,
    fields: 16,
    fieldSize: 8192,
    parts: 24,
  },
  fileFilter: (_req, file, cb) => {
    if (file.fieldname !== 'bundle' && file.fieldname !== 'cover') {
      cb(new ApiError(400, 'unexpected_field', `Unexpected file field "${file.fieldname}".`));
      return;
    }
    cb(null, true);
  },
}).fields([
  { name: 'bundle', maxCount: 1 },
  { name: 'cover', maxCount: 1 },
]);

export function multerFiles(req: Request): {
  bundleFile?: Express.Multer.File;
  coverFile?: Express.Multer.File;
} {
  const files = req.files as Record<string, Express.Multer.File[]> | undefined;
  return { bundleFile: files?.bundle?.[0], coverFile: files?.cover?.[0] };
}

/** Keeps a display name for the download without trusting the client path. */
function safeBundleName(
  original: string,
  title: string,
  platform: AssetPlatform,
  category: AssetCategory,
): string {
  const accepted = acceptedExtensions(platform, category);
  const base = path.basename(original).replace(/[^\w.\- ]+/g, '_').slice(0, 100).trim();

  // Where a pair accepts several extensions (ReeSaber takes .reesaber and
  // .json) the uploader's own choice is preserved; otherwise the canonical one
  // is applied.
  const lower = base.toLowerCase();
  const matched = accepted.find((ext) => lower.endsWith(ext));
  const extension = matched ?? accepted[0] ?? '.bundle';

  if (base && base !== '.' && base !== '..') {
    const stripped = matched ? base.slice(0, -matched.length) : stripBundleExtension(base);
    return `${stripped || 'asset'}${extension}`;
  }

  const fallback = title.replace(/[^\w\- ]+/g, '_').slice(0, 60).trim() || 'asset';
  return `${fallback}${extension}`;
}

function stripBundleExtension(name: string): string {
  const lower = name.toLowerCase();
  for (const extension of [...ALL_BUNDLE_EXTENSIONS, '.bundle']) {
    if (lower.endsWith(extension)) return name.slice(0, -extension.length);
  }
  return name;
}

/**
 * Rejects a file whose extension belongs to a different platform or category.
 * This is the main guard against a Quest model landing in the PC catalogue.
 *
 * A missing or unrecognised extension is allowed through — the format check
 * proves what the file actually is — and the correct extension is applied on
 * the way out.
 */
function checkExtensionMatchesTarget(
  originalName: string,
  platform: AssetPlatform,
  category: AssetCategory,
): void {
  const match = /\.[a-z0-9]+$/i.exec(path.basename(originalName));
  if (!match) return;

  const extension = match[0].toLowerCase();
  const implied = EXTENSION_TARGETS[extension];
  if (!implied) return;
  if (implied.platform === platform && implied.category === category) return;

  const expected = acceptedExtensions(platform, category).join(' or ');
  throw ApiError.badRequest(
    `That is a ${extension} file, which belongs in ${PLATFORM_LABELS[implied.platform]} / ` +
      `${implied.category}. You selected ${PLATFORM_LABELS[platform]} / ${category}, ` +
      `which takes ${expected} files.`,
  );
}

async function scanOrReject(filePath: string, label: string): Promise<void> {
  if (!config.CLAMAV_ENABLED) return;

  let result;
  try {
    result = await scanFile(filePath);
  } catch (err) {
    console.error('[clamav] scan failed', err);
    // Never accept an unscanned file: fail closed.
    throw new ApiError(
      503,
      'scanner_unavailable',
      'The malware scanner is unavailable right now. Please try again shortly.',
    );
  }

  if (!result.clean) {
    throw new ApiError(400, 'malware_detected', `The ${label} was rejected by the malware scanner.`, {
      signature: result.signature,
    });
  }
}

/** Minimal shape ingest needs; Express.Multer.File satisfies it structurally. */
export interface IngestFile {
  path: string;
  size: number;
  originalname: string;
}

export interface IngestInput {
  uploaderId: number;
  platform: AssetPlatform;
  category: AssetCategory;
  title: string;
  description: string;
  tags: string[];
  bundleFile: IngestFile;
  coverFile: IngestFile;
  /** Seeded and imported assets may skip the queue; normal uploads never do. */
  approvedBy?: number | null;
}

export interface IngestResult {
  assetId: string;
  detail: Record<string, unknown>;
}

/**
 * The single path by which any asset enters the catalogue. Every caller gets
 * the same validation, malware scanning, duplicate rejection, and cover
 * normalisation — there is deliberately no way to add an asset that skips it.
 */
export async function ingestAsset(input: IngestInput): Promise<IngestResult> {
  const { bundleFile, coverFile, platform, category } = input;

  if (coverFile.size > config.MAX_COVER_BYTES) {
    throw ApiError.payloadTooLarge(
      `The cover image must be ${Math.floor(config.MAX_COVER_BYTES / 1_048_576)} MB or smaller.`,
    );
  }
  if (bundleFile.size === 0) throw ApiError.badRequest('The asset bundle file is empty.');

  checkExtensionMatchesTarget(bundleFile.originalname, platform, category);

  // Each platform accepts only the container its tooling actually produces, so
  // the endpoint cannot be used as a general-purpose file host — but the check
  // is per-platform, because Quest cosmetics are zip archives rather than raw
  // Unity bundles.
  let formatDetail: Record<string, unknown>;

  if (PLATFORM_FORMATS[platform] === 'json') {
    const preset = await inspectPreset(bundleFile.path, bundleFile.size);
    if (!preset.ok) throw ApiError.badRequest(preset.reason);
    formatDetail = { format: 'json', preset_keys: preset.info.keys };
  } else {
    const container = await detectContainer(bundleFile.path);
    const allowed = PLATFORM_CONTAINERS[platform];

    if (!allowed.includes(container.kind)) {
      const expected = allowed.map((k) => CONTAINER_LABELS[k] ?? k).join(' or ');
      throw ApiError.badRequest(
        `That does not look like a ${PLATFORM_LABELS[platform]} asset file. ` +
          `Expected ${expected}, but it is ${container.label}.` +
          describeUnrecognised(container),
      );
    }

    formatDetail = { format: container.kind, ...container.detail };
  }

  await scanOrReject(bundleFile.path, 'asset bundle');
  await scanOrReject(coverFile.path, 'cover image');

  const sha256 = await hashFile(bundleFile.path);
  const duplicate = await query<{ id: string }>(
    'SELECT id FROM assets WHERE bundle_sha256 = $1 AND deleted_at IS NULL',
    [sha256],
  );
  if (duplicate.rows[0]) {
    throw ApiError.conflict('That exact asset bundle has already been uploaded.');
  }

  const assetId = randomUUID();
  const cover = await storeCover(coverFile.path, assetId);

  let bundlePath: string;
  try {
    bundlePath = await storeBundle(
      bundleFile.path,
      assetId,
      bundleExtension(platform, category) ?? '.bundle',
    );
  } catch (err) {
    await deleteStoredFile(cover.path);
    throw err;
  }

  const approved = input.approvedBy != null;

  try {
    await query(
      `INSERT INTO assets
         (id, uploader_id, platform, category, title, description, tags, status,
          bundle_path, bundle_size, bundle_sha256, bundle_filename, cover_path,
          reviewed_at, reviewed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [
        assetId,
        input.uploaderId,
        platform,
        category,
        input.title,
        input.description,
        input.tags,
        approved ? 'approved' : 'pending',
        bundlePath,
        bundleFile.size,
        sha256,
        safeBundleName(bundleFile.originalname, input.title, platform, category),
        cover.path,
        approved ? new Date() : null,
        input.approvedBy ?? null,
      ],
    );
  } catch (err) {
    await deleteStoredFile(bundlePath);
    await deleteStoredFile(cover.path);
    if ((err as { code?: string }).code === '23505') {
      throw ApiError.conflict('That exact asset bundle has already been uploaded.');
    }
    throw err;
  }

  return {
    assetId,
    detail: {
      title: input.title,
      platform,
      category,
      bytes: bundleFile.size,
      sha256,
      ...formatDetail,
      cover_source: `${cover.sourceWidth}x${cover.sourceHeight}`,
      cover_rescaled: cover.rescaled,
      cover_bytes: cover.bytes,
      cover_quality: cover.quality,
      cover_animated: cover.animated,
      cover_frames: cover.frames,
    },
  };
}
