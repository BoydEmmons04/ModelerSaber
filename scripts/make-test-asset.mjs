#!/usr/bin/env node
/**
 * Generates a syntactically valid Unity asset bundle and a 512x512 PNG cover,
 * so you can exercise the upload pipeline without a real mod.
 *
 *   node scripts/make-test-asset.mjs [outputDir] [label] [platform] [category]
 *
 * platform is pc|quest|reesaber (default pc), category defaults to sabers.
 * The pair decides the extension and the file format: PC and Quest get a Unity
 * asset bundle, ReeSaber gets a JSON preset.
 *
 * The bundle carries a real UnityFS header (which the API parses and enforces)
 * followed by random filler, and each run produces a unique file so the
 * duplicate-SHA256 check does not reject it.
 */
import { deflateSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const BUNDLE_EXTENSIONS = {
  pc: { sabers: '.saber', platforms: '.plat', avatars: '.avatar', bloqs: '.bloq', walls: '.wall' },
  quest: { sabers: '.whacker', bloqs: '.cyoob', walls: '.box' },
  reesaber: { sabers: '.reesaber' },
};

const outDir = path.resolve(process.argv[2] ?? 'test-assets');
const label = process.argv[3] ?? `test-${Date.now()}`;
const platform = process.argv[4] ?? 'pc';
const category = process.argv[5] ?? 'sabers';

if (!BUNDLE_EXTENSIONS[platform]) {
  console.error(`Unknown platform "${platform}". Use one of: ${Object.keys(BUNDLE_EXTENSIONS).join(', ')}`);
  process.exit(1);
}

const extension = BUNDLE_EXTENSIONS[platform][category];
if (!extension) {
  console.error(
    `${platform} has no "${category}" category. Available: ${Object.keys(BUNDLE_EXTENSIONS[platform]).join(', ')}`,
  );
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

// ── Unity asset bundle ──────────────────────────────────────
function makeBundle(sizeBytes = 512 * 1024) {
  const signature = Buffer.from('UnityFS\0', 'latin1');
  const version = Buffer.alloc(4);
  version.writeUInt32BE(6, 0); // format version
  const unityVersion = Buffer.from('5.x.x\0', 'latin1');
  const unityRevision = Buffer.from('2019.4.28f1\0', 'latin1');
  const header = Buffer.concat([signature, version, unityVersion, unityRevision]);
  return Buffer.concat([header, randomBytes(Math.max(0, sizeBytes - header.length))]);
}

// ── 512x512 PNG, no dependencies ────────────────────────────
function crc32(buf) {
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function makeCover(size = 512) {
  // One filter byte + RGB triples per row.
  const raw = Buffer.alloc(size * (1 + size * 3));
  let offset = 0;
  for (let y = 0; y < size; y += 1) {
    raw[offset] = 0; // filter: none
    offset += 1;
    for (let x = 0; x < size; x += 1) {
      raw[offset] = Math.round((x / size) * 255); // R
      raw[offset + 1] = Math.round((y / size) * 255); // G
      raw[offset + 2] = 140; // B
      offset += 3;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const bundlePath = path.join(outDir, `${label}${extension}`);
const coverPath = path.join(outDir, `${label}.png`);

// ReeSaber ships JSON presets rather than Unity asset bundles.
if (platform === 'reesaber') {
  writeFileSync(
    bundlePath,
    JSON.stringify(
      { name: label, version: 1, generated: new Date().toISOString(), trail: { color: '#3355ff' } },
      null,
      2,
    ),
  );
} else {
  writeFileSync(bundlePath, makeBundle());
}
writeFileSync(coverPath, makeCover());

console.log(`bundle: ${bundlePath}`);
console.log(`cover:  ${coverPath}`);
