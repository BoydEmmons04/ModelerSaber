import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { query } from '../db/pool.js';
import { ApiError } from '../lib/http.js';
import { ingestAsset } from './ingest.js';
import {
  CATEGORY_BY_TYPE,
  downloadToTemp,
  listByDiscordId,
  type ModelSaberRecord,
} from './modelsaber.js';
import type { AssetCategory, AssetPlatform } from '../types.js';

export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type ItemOutcome = 'imported' | 'skipped' | 'failed';

export interface JobItem {
  sourceId: number;
  name: string;
  outcome: ItemOutcome;
  reason?: string;
}

export interface ImportJob {
  id: string;
  discordId: string;
  status: JobStatus;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  processed: number;
  imported: number;
  skipped: number;
  failed: number;
  /** Name of whatever is being fetched right now, for the progress line. */
  current: string | null;
  bytesDownloaded: number;
  error: string | null;
  items: JobItem[];
  cancelRequested: boolean;
}

// Dev-only tooling in a single-process API, so an in-memory registry is
// sufficient; jobs are not expected to survive a restart.
const jobs = new Map<string, ImportJob>();

export function getJob(id: string): ImportJob | undefined {
  return jobs.get(id);
}

export function listJobs(): ImportJob[] {
  return [...jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function activeJob(): ImportJob | undefined {
  return [...jobs.values()].find((j) => j.status === 'running');
}

export function requestCancel(id: string): boolean {
  const job = jobs.get(id);
  if (!job || job.status !== 'running') return false;
  job.cancelRequested = true;
  return true;
}

/** Find or create the local account an imported model is attributed to. */
async function resolveUploader(discordId: string, username: string): Promise<number> {
  const { rows } = await query<{ id: number }>(
    `INSERT INTO users (discord_id, discord_username)
     VALUES ($1, $2)
     ON CONFLICT (discord_id) DO UPDATE SET discord_id = EXCLUDED.discord_id
     RETURNING id`,
    [discordId, username.slice(0, 64) || `seed-${discordId.slice(-6)}`],
  );
  return rows[0]!.id;
}

/** Upstream ids already present, so a repeated run does not re-download. */
async function alreadyImported(sourceIds: number[]): Promise<Set<string>> {
  if (sourceIds.length === 0) return new Set();
  const { rows } = await query<{ import_source_id: string }>(
    `SELECT import_source_id FROM assets
      WHERE import_source = 'modelsaber'
        AND deleted_at IS NULL
        AND import_source_id = ANY($1::text[])`,
    [sourceIds.map(String)],
  );
  return new Set(rows.map((r) => r.import_source_id));
}

export interface StartOptions {
  discordId: string;
  autoApprove: boolean;
  approvedBy: number;
  limit?: number;
}

export interface PreviewResult {
  discordId: string;
  author: string | null;
  total: number;
  alreadyImported: number;
  toImport: number;
  byType: Record<string, number>;
  unsupported: string[];
  sample: { id: number; name: string; type: string; platform: string; imported: boolean }[];
}

/** Fetches the catalogue listing and reports what an import would do. */
export async function previewImport(discordId: string): Promise<PreviewResult> {
  const records = await listByDiscordId(discordId);
  const existing = await alreadyImported(records.map((r) => r.id));

  const byType: Record<string, number> = {};
  const unsupported = new Set<string>();
  for (const record of records) {
    byType[record.type] = (byType[record.type] ?? 0) + 1;
    if (!CATEGORY_BY_TYPE[record.type]) unsupported.add(record.type);
  }

  return {
    discordId,
    author: records[0]?.author ?? null,
    total: records.length,
    alreadyImported: existing.size,
    toImport: records.filter((r) => !existing.has(String(r.id)) && CATEGORY_BY_TYPE[r.type]).length,
    byType,
    unsupported: [...unsupported],
    sample: records.slice(0, 50).map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      platform: r.platform,
      imported: existing.has(String(r.id)),
    })),
  };
}

export async function startImport(options: StartOptions): Promise<ImportJob> {
  if (activeJob()) {
    throw ApiError.conflict('An import is already running. Wait for it to finish or cancel it.');
  }

  const records = await listByDiscordId(options.discordId);
  const existing = await alreadyImported(records.map((r) => r.id));

  let queue = records.filter((r) => !existing.has(String(r.id)) && CATEGORY_BY_TYPE[r.type]);
  if (options.limit && options.limit > 0) queue = queue.slice(0, options.limit);

  const job: ImportJob = {
    id: randomUUID(),
    discordId: options.discordId,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: queue.length,
    processed: 0,
    imported: 0,
    skipped: existing.size,
    failed: 0,
    current: null,
    bytesDownloaded: 0,
    error: null,
    items: [],
    cancelRequested: false,
  };
  jobs.set(job.id, job);

  // Deliberately not awaited: the HTTP request returns immediately and the
  // caller polls for progress. A bulk import takes minutes.
  void runImport(job, queue, options).catch((err) => {
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : String(err);
    job.finishedAt = new Date().toISOString();
  });

  return job;
}

async function runImport(
  job: ImportJob,
  queue: ModelSaberRecord[],
  options: StartOptions,
): Promise<void> {
  for (const record of queue) {
    if (job.cancelRequested) {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      job.current = null;
      return;
    }

    job.current = record.name;
    let bundle;
    let cover;

    try {
      const uploaderId = await resolveUploader(String(record.discordid), record.author);

      bundle = await downloadToTemp(record.download, `${record.id}.bin`);
      job.bytesDownloaded += bundle.size;

      if (!record.thumbnail) throw new Error('The record has no cover image');
      cover = await downloadToTemp(record.thumbnail, `${record.id}.png`);
      job.bytesDownloaded += cover.size;

      const { assetId } = await ingestAsset({
        uploaderId,
        // ModelSaber v2 serves PC content; the field is honoured in case that
        // ever changes.
        platform: (record.platform === 'quest' ? 'quest' : 'pc') as AssetPlatform,
        category: CATEGORY_BY_TYPE[record.type] as AssetCategory,
        title: String(record.name).slice(0, 80),
        description: `Imported from ModelSaber (id ${record.id}).`,
        tags: Array.isArray(record.tags) ? record.tags.slice(0, 10).map(String) : [],
        bundleFile: bundle,
        coverFile: cover,
        approvedBy: options.autoApprove ? options.approvedBy : null,
      });

      await query(
        `UPDATE assets SET import_source = 'modelsaber', import_source_id = $2 WHERE id = $1`,
        [assetId, String(record.id)],
      );

      job.imported += 1;
      job.items.push({ sourceId: record.id, name: record.name, outcome: 'imported' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A duplicate is an expected outcome on a re-run, not a failure.
      const isDuplicate = err instanceof ApiError && err.code === 'conflict';
      if (isDuplicate) {
        job.skipped += 1;
        job.items.push({
          sourceId: record.id,
          name: record.name,
          outcome: 'skipped',
          reason: 'Already in the catalogue',
        });
      } else {
        job.failed += 1;
        job.items.push({ sourceId: record.id, name: record.name, outcome: 'failed', reason: message });
      }
    } finally {
      await Promise.all(
        [bundle?.path, cover?.path]
          .filter(Boolean)
          .map((p) => rm(p as string, { force: true }).catch(() => {})),
      );
      job.processed += 1;
    }
  }

  job.status = 'completed';
  job.current = null;
  job.finishedAt = new Date().toISOString();
}
