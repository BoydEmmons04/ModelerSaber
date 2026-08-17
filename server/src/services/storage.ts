import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import sharp from 'sharp';
import { config } from '../config.js';
import { ApiError } from '../lib/http.js';

const ROOT = path.resolve(config.UPLOAD_DIR);
export const TMP_DIR = path.join(ROOT, 'tmp');

const ALLOWED_COVER_FORMATS = new Set(['png', 'jpeg', 'jpg', 'webp', 'gif']);

export async function ensureStorageDirs(): Promise<void> {
  await mkdir(TMP_DIR, { recursive: true });
  await mkdir(path.join(ROOT, 'bundles'), { recursive: true });
  await mkdir(path.join(ROOT, 'covers'), { recursive: true });
}

/**
 * Maps a database-stored relative path to an absolute one, refusing anything
 * that escapes the upload root even if the database were tampered with.
 */
export function resolveStoredPath(relative: string): string {
  const absolute = path.resolve(ROOT, relative);
  if (absolute !== ROOT && !absolute.startsWith(ROOT + path.sep)) {
    throw new ApiError(500, 'invalid_path', 'Stored file path is outside the upload root.');
  }
  return absolute;
}

export async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

function shardedRelativePath(kind: 'bundles' | 'covers', id: string, ext: string): string {
  // Two-character shard keeps directory listings small at scale.
  return path.posix.join(kind, id.slice(0, 2), `${id}${ext}`);
}

export async function storeBundle(
  tmpPath: string,
  assetId: string,
  extension = '.bundle',
): Promise<string> {
  const relative = shardedRelativePath('bundles', assetId, extension);
  const absolute = resolveStoredPath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await rename(tmpPath, absolute);
  return relative;
}

/** Bounds decode work so a small file cannot expand into a huge bitmap. */
const MAX_INPUT_PIXELS = 8192 * 8192;

/** Tried in order until the encoded cover fits COVER_MAX_STORED_BYTES. */
const QUALITY_LADDER = [90, 80, 70, 60, 50, 40, 30] as const;

export interface StoredCover {
  path: string;
  sourceWidth: number;
  sourceHeight: number;
  bytes: number;
  quality: number;
  /** True when the source was not already the target square. */
  rescaled: boolean;
  animated: boolean;
  frames: number;
}

/**
 * Normalises any accepted image into a COVER_DIMENSION square WebP.
 *
 * Two things happen here, both deliberate:
 *
 *  - Geometry: the source is scaled to fill the square (COVER_FIT=cover crops
 *    the overflow, contain letterboxes onto transparency), after honouring the
 *    EXIF orientation flag so phone photos are not stored sideways.
 *  - Weight: quality steps down the ladder until the result fits the storage
 *    budget, so one enormous upload cannot bloat the grid for every visitor.
 *
 * Decoding and re-encoding also discards EXIF, trailing payloads, and polyglot
 * tricks, so what we serve back is only pixels.
 */
export async function storeCover(tmpPath: string, assetId: string): Promise<StoredCover> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(tmpPath, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw ApiError.badRequest(
      'The cover image could not be read. Use a PNG, JPEG, WebP, or GIF file.',
    );
  }

  if (!meta.format || !ALLOWED_COVER_FORMATS.has(meta.format)) {
    throw ApiError.badRequest('The cover image must be a PNG, JPEG, WebP, or GIF file.');
  }

  // An animated source is kept animated: the whole point of allowing GIFs is
  // that the motion survives. sharp reports frame count as `pages`; a still
  // image has one.
  const sourceFrames = meta.pages ?? 1;
  const animated = sourceFrames > 1;
  const frames = Math.min(sourceFrames, config.COVER_MAX_FRAMES);

  const dim = config.COVER_DIMENSION;

  const encode = (quality: number): Promise<Buffer> => {
    const pipeline = sharp(tmpPath, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
      animated,
      // Negative means "all remaining"; capping bounds encode time and size.
      ...(animated ? { pages: frames } : {}),
    });

    // EXIF orientation only applies to still photos, and auto-rotating a
    // multi-frame image is not meaningful.
    const oriented = animated ? pipeline : pipeline.rotate();

    return oriented
      .resize(dim, dim, {
        fit: config.COVER_FIT,
        position: 'centre',
        withoutEnlargement: false,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality, effort: 4, ...(animated ? { loop: 0 } : {}) })
      .toBuffer();
  };

  const budget = animated
    ? config.COVER_MAX_STORED_BYTES_ANIMATED
    : config.COVER_MAX_STORED_BYTES;

  let output: Buffer | undefined;
  let quality: number = QUALITY_LADDER[0];

  for (const candidateQuality of QUALITY_LADDER) {
    let candidate: Buffer;
    try {
      candidate = await encode(candidateQuality);
    } catch (err) {
      console.error('[storage] cover encode failed', err);
      throw ApiError.badRequest('The cover image could not be processed. Try re-saving it.');
    }
    output = candidate;
    quality = candidateQuality;
    if (candidate.length <= budget) break;
  }

  // The lowest rung still wins if nothing fit: a 512px square at quality 30 is
  // already tiny, so failing the upload over a few extra kilobytes helps nobody.
  const buffer = output!;

  const relative = shardedRelativePath('covers', assetId, '.webp');
  const absolute = resolveStoredPath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, buffer);

  const sourceWidth = meta.width ?? 0;
  // For an animated source sharp reports `height` as every frame stacked, so
  // the real frame height is pageHeight.
  const sourceHeight = (animated ? meta.pageHeight : meta.height) ?? meta.height ?? 0;

  return {
    path: relative,
    sourceWidth,
    sourceHeight,
    bytes: buffer.length,
    quality,
    rescaled: sourceWidth !== dim || sourceHeight !== dim,
    animated,
    frames,
  };
}

export async function deleteStoredFile(relative: string | null | undefined): Promise<void> {
  if (!relative) return;
  try {
    await rm(resolveStoredPath(relative), { force: true });
  } catch (err) {
    console.error('[storage] failed to delete', relative, err);
  }
}

export async function discardTemp(...paths: (string | undefined)[]): Promise<void> {
  await Promise.all(
    paths.filter(Boolean).map((p) => rm(p as string, { force: true }).catch(() => {})),
  );
}
