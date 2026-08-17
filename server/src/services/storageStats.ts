import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { query } from '../db/pool.js';

const ROOT = path.resolve(config.UPLOAD_DIR);

/** A full walk is cheap but not free; the panel does not need live-to-the-second numbers. */
const CACHE_MS = 30_000;

export interface DirectoryUsage {
  files: number;
  bytes: number;
}

export interface StorageStats {
  uploads: {
    bundles: DirectoryUsage;
    covers: DirectoryUsage;
    /** Interrupted uploads leave parts here; they are cleaned up per request. */
    temp: DirectoryUsage;
    total: DirectoryUsage;
  };
  /** Files on disk with no live row pointing at them — reclaimable. */
  orphans: DirectoryUsage;
  database: {
    totalBytes: number;
    tables: { name: string; bytes: number }[];
  };
  /** Uploads plus database. */
  grandTotalBytes: number;
  assets: {
    live: number;
    softDeleted: number;
    imported: number;
    averageBundleBytes: number;
  };
  byPlatform: { platform: string; assets: number; bytes: number }[];
  byCategory: { platform: string; category: string; assets: number; bytes: number }[];
  topUploaders: { username: string; assets: number; bytes: number }[];
  largestAssets: { id: string; title: string; bytes: number }[];
  disk: { totalBytes: number; freeBytes: number } | null;
  computedAt: string;
  scanMs: number;
}

let cached: { at: number; value: StorageStats } | null = null;

async function walk(dir: string): Promise<{ usage: DirectoryUsage; paths: Map<string, number> }> {
  const usage: DirectoryUsage = { files: 0, bytes: 0 };
  const paths = new Map<string, number>();

  async function recurse(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return; // directory may not exist yet
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await recurse(full);
      } else if (entry.isFile()) {
        try {
          const { size } = await stat(full);
          usage.files += 1;
          usage.bytes += size;
          paths.set(path.relative(ROOT, full).split(path.sep).join('/'), size);
        } catch {
          // Raced with a delete; ignore.
        }
      }
    }
  }

  await recurse(dir);
  return { usage, paths };
}

async function diskSpace(): Promise<{ totalBytes: number; freeBytes: number } | null> {
  try {
    const { statfs } = await import('node:fs/promises');
    const fsStat = await statfs(ROOT);
    return {
      totalBytes: Number(fsStat.blocks) * Number(fsStat.bsize),
      freeBytes: Number(fsStat.bavail) * Number(fsStat.bsize),
    };
  } catch {
    return null; // statfs is unavailable on some platforms
  }
}

export async function getStorageStats(force = false): Promise<StorageStats> {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  const started = Date.now();

  const [bundles, covers, temp] = await Promise.all([
    walk(path.join(ROOT, 'bundles')),
    walk(path.join(ROOT, 'covers')),
    walk(path.join(ROOT, 'tmp')),
  ]);

  // Anything on disk that no live row references. Soft-deleted assets have
  // their files removed at deletion, so these are true leaks.
  const referenced = await query<{ p: string }>(
    `SELECT bundle_path AS p FROM assets WHERE deleted_at IS NULL
     UNION ALL
     SELECT cover_path AS p FROM assets WHERE deleted_at IS NULL`,
  );
  const live = new Set(referenced.rows.map((r) => r.p));

  const orphans: DirectoryUsage = { files: 0, bytes: 0 };
  for (const [relative, size] of [...bundles.paths, ...covers.paths]) {
    if (!live.has(relative)) {
      orphans.files += 1;
      orphans.bytes += size;
    }
  }

  const [counts, platforms, categories, uploaders, largest, dbSize, tables, disk] =
    await Promise.all([
      query(`SELECT
               count(*) FILTER (WHERE deleted_at IS NULL)                              AS live,
               count(*) FILTER (WHERE deleted_at IS NOT NULL)                          AS soft_deleted,
               count(*) FILTER (WHERE deleted_at IS NULL AND import_source IS NOT NULL) AS imported,
               COALESCE(avg(bundle_size) FILTER (WHERE deleted_at IS NULL), 0)::bigint  AS avg_bundle
             FROM assets`),
      query(`SELECT platform, count(*)::bigint AS assets, COALESCE(sum(bundle_size),0)::bigint AS bytes
               FROM assets WHERE deleted_at IS NULL GROUP BY platform ORDER BY bytes DESC`),
      query(`SELECT platform, category, count(*)::bigint AS assets,
                    COALESCE(sum(bundle_size),0)::bigint AS bytes
               FROM assets WHERE deleted_at IS NULL
              GROUP BY platform, category ORDER BY bytes DESC`),
      query(`SELECT u.discord_username AS username, count(*)::bigint AS assets,
                    COALESCE(sum(a.bundle_size),0)::bigint AS bytes
               FROM assets a JOIN users u ON u.id = a.uploader_id
              WHERE a.deleted_at IS NULL
              GROUP BY u.discord_username ORDER BY bytes DESC LIMIT 10`),
      query(`SELECT id, title, bundle_size::bigint AS bytes FROM assets
              WHERE deleted_at IS NULL ORDER BY bundle_size DESC LIMIT 10`),
      query<{ bytes: number }>(`SELECT pg_database_size(current_database())::bigint AS bytes`),
      query(`SELECT relname AS name, pg_total_relation_size(c.oid)::bigint AS bytes
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relkind = 'r'
              ORDER BY bytes DESC LIMIT 8`),
      diskSpace(),
    ]);

  const uploadsTotal: DirectoryUsage = {
    files: bundles.usage.files + covers.usage.files + temp.usage.files,
    bytes: bundles.usage.bytes + covers.usage.bytes + temp.usage.bytes,
  };
  const databaseBytes = Number(dbSize.rows[0]?.bytes ?? 0);

  const value: StorageStats = {
    uploads: {
      bundles: bundles.usage,
      covers: covers.usage,
      temp: temp.usage,
      total: uploadsTotal,
    },
    orphans,
    database: {
      totalBytes: databaseBytes,
      tables: tables.rows.map((r) => ({ name: r.name, bytes: Number(r.bytes) })),
    },
    grandTotalBytes: uploadsTotal.bytes + databaseBytes,
    assets: {
      live: Number(counts.rows[0]?.live ?? 0),
      softDeleted: Number(counts.rows[0]?.soft_deleted ?? 0),
      imported: Number(counts.rows[0]?.imported ?? 0),
      averageBundleBytes: Number(counts.rows[0]?.avg_bundle ?? 0),
    },
    byPlatform: platforms.rows.map((r) => ({
      platform: r.platform,
      assets: Number(r.assets),
      bytes: Number(r.bytes),
    })),
    byCategory: categories.rows.map((r) => ({
      platform: r.platform,
      category: r.category,
      assets: Number(r.assets),
      bytes: Number(r.bytes),
    })),
    topUploaders: uploaders.rows.map((r) => ({
      username: r.username,
      assets: Number(r.assets),
      bytes: Number(r.bytes),
    })),
    largestAssets: largest.rows.map((r) => ({
      id: r.id,
      title: r.title,
      bytes: Number(r.bytes),
    })),
    disk,
    computedAt: new Date().toISOString(),
    scanMs: Date.now() - started,
  };

  cached = { at: Date.now(), value };
  return value;
}

/** Cheap enough for the stat card shown on every admin page. */
export async function totalStorageBytes(): Promise<number> {
  return (await getStorageStats()).grandTotalBytes;
}
