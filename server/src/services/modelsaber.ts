import { createWriteStream } from 'node:fs';
import { stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { randomToken } from '../lib/crypto.js';
import { TMP_DIR } from './storage.js';

const API = 'https://modelsaber.com/api/v2/get.php';

export interface ModelSaberRecord {
  id: number;
  name: string;
  author: string;
  discordid: string;
  type: string;
  platform: string;
  tags: string[];
  hash: string;
  date: string;
  download: string;
  thumbnail: string;
}

/**
 * Every request to modelsaber.com passes through this queue, so no matter how
 * many imports are running the site sees one request at a time, spaced by at
 * least MODELSABER_MIN_INTERVAL_MS. This is a volunteer-run community site, and
 * a bulk import is the exact workload that would otherwise look like an attack.
 */
let chain: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;

function schedule<T>(task: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = config.MODELSABER_MIN_INTERVAL_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);
    try {
      return await task();
    } finally {
      lastRequestAt = Date.now();
    }
  });
  // Keep the chain alive even when a task rejects.
  chain = run.catch(() => undefined);
  return run as Promise<T>;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RateLimitedError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`ModelSaber rate limited the request; retry in ${Math.round(retryAfterMs / 1000)}s`);
    this.name = 'RateLimitedError';
  }
}

/**
 * Backs off hard on 429/503, honouring Retry-After when the server sends it.
 * Anything still failing after the retries is surfaced to the caller rather
 * than silently skipped.
 */
async function request(url: string, attempt = 1): Promise<Response> {
  const maxAttempts = config.MODELSABER_MAX_RETRIES;

  const response = await schedule(() =>
    fetch(url, {
      headers: { 'user-agent': 'ModelerSaber-Importer/1.0 (+local admin tool)' },
      signal: AbortSignal.timeout(config.MODELSABER_TIMEOUT_MS),
    }),
  );

  if (response.status === 429 || response.status === 503) {
    const header = response.headers.get('retry-after');
    const headerMs = header ? Number(header) * 1000 : NaN;
    // Exponential, capped, with the server's own hint taking precedence.
    const backoff = Number.isFinite(headerMs)
      ? Math.min(headerMs, 120_000)
      : Math.min(2000 * 2 ** (attempt - 1), 60_000);

    if (attempt >= maxAttempts) throw new RateLimitedError(backoff);
    await sleep(backoff);
    return request(url, attempt + 1);
  }

  if (!response.ok) {
    if (response.status >= 500 && attempt < maxAttempts) {
      await sleep(Math.min(1000 * 2 ** (attempt - 1), 30_000));
      return request(url, attempt + 1);
    }
    throw new Error(`ModelSaber returned HTTP ${response.status}`);
  }

  return response;
}

/** All records belonging to one Discord account. */
export async function listByDiscordId(discordId: string): Promise<ModelSaberRecord[]> {
  const query = new URLSearchParams({ type: 'all', filter: `discordid:${discordId}` });
  const response = await request(`${API}?${query}`);
  const payload = (await response.json()) as Record<string, unknown> | null;

  const records = Object.values(payload ?? {}).filter(
    (r): r is ModelSaberRecord => !!r && typeof r === 'object',
  );

  // An unrecognised filter is ignored upstream rather than erroring, which
  // would otherwise hand back the entire catalogue. Refuse that outright.
  const foreign = records.filter((r) => String(r.discordid) !== discordId);
  if (foreign.length > 0) {
    throw new Error(
      `ModelSaber ignored the discordid filter (${foreign.length} of ${records.length} records ` +
        'belong to other accounts). Refusing to import the whole catalogue.',
    );
  }

  return records;
}

export interface DownloadedFile {
  path: string;
  size: number;
  originalname: string;
}

/** Filenames from a third party are never trusted as paths. */
function safeOriginalName(url: string, fallback: string): string {
  let name = fallback;
  try {
    name = decodeURIComponent(url.split('/').pop() ?? fallback);
  } catch {
    name = fallback;
  }
  const cleaned = path
    .basename(name)
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/** Streams a remote file into the upload temp directory. */
export async function downloadToTemp(url: string, fallbackName: string): Promise<DownloadedFile> {
  const destination = path.join(TMP_DIR, `${randomToken(16)}.part`);
  // Names contain spaces and punctuation; encode without mangling the scheme.
  const response = await request(encodeURI(url));

  if (!response.body) throw new Error('ModelSaber sent an empty response body');

  try {
    await pipeline(Readable.fromWeb(response.body as never), createWriteStream(destination));
  } catch (err) {
    await rm(destination, { force: true }).catch(() => {});
    throw err;
  }

  const { size } = await stat(destination);
  if (size === 0) {
    await rm(destination, { force: true }).catch(() => {});
    throw new Error('ModelSaber sent an empty file');
  }

  return { path: destination, size, originalname: safeOriginalName(url, fallbackName) };
}

/** ModelSaber's type names mapped onto this site's categories. */
export const CATEGORY_BY_TYPE: Record<string, string> = {
  saber: 'sabers',
  platform: 'platforms',
  avatar: 'avatars',
  bloq: 'bloqs',
  wall: 'walls',
};
