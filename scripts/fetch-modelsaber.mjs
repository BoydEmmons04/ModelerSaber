#!/usr/bin/env node
/**
 * Downloads every ModelSaber model belonging to one Discord account: the asset
 * files, their cover images, and a manifest of the metadata.
 *
 *   node scripts/fetch-modelsaber.mjs <discordId> [options]
 *
 *   --out <dir>     destination (default: modelsaber-import/<discordId>)
 *   --type <t>      all | saber | avatar | platform | bloq   (default all)
 *   --limit <n>     stop after n models, for a quick trial
 *   --dry-run       list what would be fetched and download nothing
 *   --force         re-download files that are already present
 *
 * Files already downloaded are skipped, so an interrupted run can simply be
 * repeated. Requests are issued one at a time with a short pause — this is a
 * community site, not a CDN to hammer.
 *
 * The manifest maps each record onto this site's platform/category scheme, so
 * it can drive a later import; see the notes printed at the end.
 */
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

const API = 'https://modelsaber.com/api/v2/get.php';
const PAUSE_MS = 350;
const RETRIES = 3;

// ── arguments ───────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const has = (name) => args.includes(`--${name}`);

const discordId = args.find((a) => /^\d{15,25}$/.test(a));
if (!discordId) {
  console.error('Usage: node scripts/fetch-modelsaber.mjs <discordId> [--dry-run] [--limit n]');
  console.error('The Discord ID is the numeric one, e.g. 576139238094012417');
  process.exit(1);
}

const type = flag('type', 'all');
const limit = Number(flag('limit', '0')) || 0;
const dryRun = has('dry-run');
const force = has('force');
const outDir = path.resolve(flag('out', path.join('modelsaber-import', discordId)));

// ModelSaber's own type names -> this site's platform/category pair.
const CATEGORY_BY_TYPE = {
  saber: 'sabers',
  platform: 'platforms',
  avatar: 'avatars',
  bloq: 'bloqs',
  wall: 'walls',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Filenames from a third party are never trusted as paths. */
function safeName(name, fallback) {
  const base = path
    .basename(String(name ?? ''))
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return base || fallback;
}

async function fetchWithRetry(url, init = {}) {
  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (err) {
      lastError = err;
      if (attempt < RETRIES) await sleep(PAUSE_MS * attempt * 3);
    }
  }
  throw lastError;
}

async function exists(file) {
  try {
    const s = await stat(file);
    return s.size > 0;
  } catch {
    return false;
  }
}

async function download(url, destination) {
  // Names contain spaces and punctuation; encode without mangling the scheme.
  const response = await fetchWithRetry(encodeURI(url));
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
  const { size } = await stat(destination);
  return size;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`;
}

// ── main ────────────────────────────────────────────────────
async function main() {
  const query = new URLSearchParams({ type, filter: `discordid:${discordId}` });
  console.log(`Querying ModelSaber for discordid:${discordId} (type=${type})…`);

  const response = await fetchWithRetry(`${API}?${query}`);
  const payload = await response.json();
  let records = Object.values(payload ?? {}).filter((r) => r && typeof r === 'object');

  // The API has been observed to ignore an unknown filter and return the whole
  // catalogue, which would otherwise start a very large download.
  const wrong = records.filter((r) => String(r.discordid) !== discordId);
  if (wrong.length > 0) {
    console.error(
      `\nAborting: ${wrong.length} of ${records.length} returned records belong to a different\n` +
        'account, so the filter was not applied. Refusing to download the whole catalogue.',
    );
    process.exit(1);
  }

  if (records.length === 0) {
    console.log('\nNo models found for that Discord ID.');
    console.log('Older ModelSaber entries have discordid "-1" and cannot be matched this way.');
    return;
  }

  records.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  if (limit > 0) records = records.slice(0, limit);

  const byType = {};
  const byPlatform = {};
  for (const r of records) {
    byType[r.type] = (byType[r.type] ?? 0) + 1;
    byPlatform[r.platform] = (byPlatform[r.platform] ?? 0) + 1;
  }

  const author = records[0]?.author ?? '(unknown)';
  console.log(`\nFound ${records.length} model(s) by "${author}"`);
  console.log(`  types    : ${Object.entries(byType).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(`  platforms: ${Object.entries(byPlatform).map(([k, v]) => `${k} ${v}`).join(', ')}`);

  if (dryRun) {
    console.log('\n--dry-run: nothing will be downloaded.\n');
    for (const r of records) {
      console.log(`  ${String(r.type).padEnd(9)} ${String(r.name).slice(0, 40).padEnd(42)} ${r.download}`);
    }
    console.log(`\nRe-run without --dry-run to download into ${outDir}`);
    return;
  }

  const filesDir = path.join(outDir, 'files');
  const coversDir = path.join(outDir, 'covers');
  await mkdir(filesDir, { recursive: true });
  await mkdir(coversDir, { recursive: true });

  const manifest = [];
  const failures = [];
  let downloadedBytes = 0;
  let skipped = 0;

  for (const [index, record] of records.entries()) {
    const position = `[${index + 1}/${records.length}]`;
    const bundleName = safeName(decodeURIComponent(String(record.download).split('/').pop()), `${record.id}.bin`);
    const coverExt = path.extname(String(record.thumbnail ?? '')) || '.png';
    const coverName = safeName(`${record.id}${coverExt}`, `${record.id}.png`);

    const bundlePath = path.join(filesDir, bundleName);
    const coverPath = path.join(coversDir, coverName);

    try {
      let bundleBytes = 0;
      if (!force && (await exists(bundlePath))) {
        bundleBytes = (await stat(bundlePath)).size;
        skipped += 1;
        console.log(`${position} skip  ${record.name} (already downloaded)`);
      } else {
        bundleBytes = await download(record.download, bundlePath);
        downloadedBytes += bundleBytes;
        await sleep(PAUSE_MS);
        console.log(`${position} got   ${String(record.name).slice(0, 44).padEnd(46)} ${formatBytes(bundleBytes)}`);
      }

      if (record.thumbnail && (force || !(await exists(coverPath)))) {
        downloadedBytes += await download(record.thumbnail, coverPath);
        await sleep(PAUSE_MS);
      }

      manifest.push({
        modelsaberId: record.id,
        name: record.name,
        author: record.author,
        discordId: String(record.discordid),
        tags: Array.isArray(record.tags) ? record.tags : [],
        hashMd5: record.hash,
        date: record.date,
        sourcePlatform: record.platform,
        sourceType: record.type,
        // Mapped onto this site's scheme.
        platform: record.platform === 'quest' ? 'quest' : 'pc',
        category: CATEGORY_BY_TYPE[record.type] ?? null,
        bundleFile: path.relative(outDir, bundlePath).replace(/\\/g, '/'),
        coverFile: record.thumbnail ? path.relative(outDir, coverPath).replace(/\\/g, '/') : null,
        sourceUrl: record.download,
      });
    } catch (err) {
      failures.push({ name: record.name, id: record.id, reason: err.message });
      console.log(`${position} FAIL  ${record.name} — ${err.message}`);
    }
  }

  const manifestPath = path.join(outDir, 'manifest.json');
  await writeFile(
    manifestPath,
    JSON.stringify(
      { discordId, author, fetchedAt: new Date().toISOString(), count: manifest.length, models: manifest },
      null,
      2,
    ),
  );

  console.log('');
  console.log(`Downloaded : ${manifest.length - skipped} new, ${skipped} already present`);
  console.log(`Transferred: ${formatBytes(downloadedBytes)}`);
  console.log(`Manifest   : ${manifestPath}`);
  if (failures.length > 0) {
    console.log(`\n${failures.length} failed:`);
    for (const f of failures) console.log(`  ${f.name} — ${f.reason}`);
    console.log('Re-run the same command to retry only the missing ones.');
  }

  const unmapped = manifest.filter((m) => !m.category);
  if (unmapped.length > 0) {
    console.log(`\nNote: ${unmapped.length} model(s) have a type with no category here:`);
    console.log(`  ${[...new Set(unmapped.map((m) => m.sourceType))].join(', ')}`);
  }
}

main().catch((err) => {
  console.error('\nFailed:', err.message);
  process.exit(1);
});
