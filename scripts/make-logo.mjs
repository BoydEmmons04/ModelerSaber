#!/usr/bin/env node
/**
 * Turns the rendered cube artwork into a transparent logo plus a full favicon
 * set.
 *
 *   node scripts/make-logo.mjs [sourcePath]
 *
 * Reads web/src/assets/logo-source.png by default and writes:
 *   web/src/assets/logo.png      512px, transparent  (header brand mark)
 *   web/public/favicon-16.png    16px
 *   web/public/favicon-32.png    32px
 *   web/public/favicon-48.png    48px
 *   web/public/apple-touch-icon.png  180px
 *   web/public/favicon.ico       16/32/48 in one file, for older browsers
 *
 * Background removal keys on the fact that the backdrop is dark AND neutral
 * (r≈g≈b), while every part of the subject is either strongly coloured (the
 * blue faces, including their dark shadowed edges) or bright (the white slash).
 * A pure luminance threshold would eat the cube's shadow side; a pure colour
 * threshold would eat the white slash. Taking the stronger of the two keeps
 * both, and the soft ramps give antialiased edges rather than a jagged cutout.
 *
 * Tunables, if a first pass looks wrong:
 *   --chroma-lo / --chroma-hi   colour ramp   (default 6 / 26)
 *   --luma-lo   / --luma-hi     brightness ramp (default 42 / 92)
 *   --no-trim                   keep the original framing
 */
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// sharp lives in the API's dependencies; resolve it from there.
const require = createRequire(new URL('../server/package.json', import.meta.url));
const sharp = require('sharp');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return Number(process.argv[index + 1]);
}

const CHROMA_LO = flag('chroma-lo', 6);
const CHROMA_HI = flag('chroma-hi', 26);
const LUMA_LO = flag('luma-lo', 42);
const LUMA_HI = flag('luma-hi', 92);
const TRIM = !process.argv.includes('--no-trim');

const positional = process.argv.slice(2).find((a) => !a.startsWith('--') && Number.isNaN(Number(a)));
const sourcePath = path.resolve(root, positional ?? 'web/src/assets/logo-source.png');

/**
 * Removes the backdrop by flooding inwards from the image border through
 * "backdrop-like" pixels, rather than testing each pixel independently.
 *
 * Independent per-pixel tests cannot work on this artwork: the seam where the
 * cube's two front faces meet is nearly black and nearly neutral, so any test
 * that removes the backdrop also punches a hole straight through the model.
 * Connectivity is the distinguishing property — the backdrop touches the
 * border, the seam does not — so anything the flood cannot reach is kept, no
 * matter how dark it is.
 *
 * The resulting hard mask is then blurred by a sub-pixel amount and used as
 * the alpha channel, which restores the antialiased edge the flood destroys.
 */
/**
 * True when the source already has a real cutout, rather than an alpha channel
 * that happens to be fully opaque. A dedicated tool (or a hand-made cutout)
 * will nearly always beat this script's keying, so in that case the artwork is
 * passed through untouched.
 */
async function alreadyCutOut(file) {
  const meta = await sharp(file).metadata();
  if (!meta.hasAlpha) return false;

  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = info.width * info.height;
  const alphaAt = (x, y) => data[(y * info.width + x) * info.channels + 3];

  const cornersClear =
    alphaAt(0, 0) < 8 &&
    alphaAt(info.width - 1, 0) < 8 &&
    alphaAt(0, info.height - 1) < 8 &&
    alphaAt(info.width - 1, info.height - 1) < 8;

  let clear = 0;
  for (let i = 3; i < data.length; i += info.channels) if (data[i] < 8) clear += 1;
  const clearPercent = (clear / pixels) * 100;

  return cornersClear && clearPercent > 5;
}

async function keyOutBackground(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const pixels = width * height;

  const isBackdropLike = new Uint8Array(pixels);
  for (let p = 0; p < pixels; p += 1) {
    const i = p * channels;
    const max = Math.max(data[i], data[i + 1], data[i + 2]);
    const chroma = max - Math.min(data[i], data[i + 1], data[i + 2]);
    // Generous on purpose: connectivity, not this test, protects the model.
    if (max <= LUMA_HI && chroma <= CHROMA_HI) isBackdropLike[p] = 1;
  }

  // Flood fill inwards from every border pixel (4-connected, explicit stack so
  // a large image cannot blow the call stack).
  const isBackground = new Uint8Array(pixels);
  const stack = [];
  const push = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const p = y * width + x;
    if (isBackground[p] || !isBackdropLike[p]) return;
    isBackground[p] = 1;
    stack.push(p);
  };

  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    push(0, y);
    push(width - 1, y);
  }

  while (stack.length > 0) {
    const p = stack.pop();
    const x = p % width;
    const y = (p - x) / width;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }

  // Hard mask -> soft alpha. Without the blur the silhouette is stair-stepped,
  // because the flood makes a binary decision on antialiased edge pixels.
  const mask = Buffer.alloc(pixels);
  let kept = 0;
  for (let p = 0; p < pixels; p += 1) {
    if (!isBackground[p]) {
      mask[p] = 255;
      kept += 1;
    }
  }

  const softMask = await sharp(mask, { raw: { width, height, channels: 1 } })
    .blur(FEATHER)
    .raw()
    .toBuffer();

  const out = Buffer.alloc(pixels * 4);
  for (let p = 0; p < pixels; p += 1) {
    const i = p * channels;
    const o = p * 4;
    out[o] = data[i];
    out[o + 1] = data[i + 1];
    out[o + 2] = data[i + 2];
    const existing = channels === 4 ? data[i + 3] / 255 : 1;
    out[o + 3] = Math.round(softMask[p] * existing);
  }

  const keptPercent = (kept / pixels) * 100;
  console.log(`  source ${width}x${height} — ${keptPercent.toFixed(1)}% kept as subject`);

  if (kept === 0) throw new Error('Nothing was kept. Raise --luma-hi / --chroma-hi.');
  if (keptPercent > 92) {
    console.warn('  warning: almost nothing was removed — is the backdrop dark and neutral?');
  }

  return sharp(out, { raw: { width, height, channels: 4 } }).png();
}

/** ICO container wrapping PNG frames — the format allows PNG data directly. */
function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(frames.length, 4);

  const directory = Buffer.alloc(16 * frames.length);
  let offset = header.length + directory.length;

  frames.forEach((frame, index) => {
    const entry = index * 16;
    // 0 encodes 256 in the ICO directory.
    directory[entry] = frame.size >= 256 ? 0 : frame.size;
    directory[entry + 1] = frame.size >= 256 ? 0 : frame.size;
    directory[entry + 2] = 0; // palette size
    directory[entry + 3] = 0; // reserved
    directory.writeUInt16LE(1, entry + 4); // colour planes
    directory.writeUInt16LE(32, entry + 6); // bits per pixel
    directory.writeUInt32LE(frame.data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += frame.data.length;
  });

  return Buffer.concat([header, directory, ...frames.map((f) => f.data)]);
}

async function main() {
  console.log(`Reading ${path.relative(root, sourcePath)}`);

  let keyed;
  try {
    if (await alreadyCutOut(sourcePath)) {
      console.log('  source already has a transparent background — using it as-is');
      keyed = sharp(sourcePath).ensureAlpha().png();
    } else {
      keyed = await keyOutBackground(sourcePath);
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      console.error(`\nNo file at ${sourcePath}\nSave the artwork there first.`);
      process.exit(1);
    }
    throw err;
  }

  // Trim the now-transparent border so the cube fills the frame, then pad back
  // to a square so every generated size stays centred and undistorted.
  let processed = keyed;
  if (TRIM) {
    const trimmed = await keyed.clone().trim({ threshold: 1 }).toBuffer({ resolveWithObject: true });
    const side = Math.max(trimmed.info.width, trimmed.info.height);
    const pad = Math.round(side * 0.04); // a little breathing room
    processed = sharp(trimmed.data).resize(side + pad * 2, side + pad * 2, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });
    console.log(`  trimmed to ${trimmed.info.width}x${trimmed.info.height}, squared to ${side + pad * 2}`);
  }

  const master = await processed.png({ compressionLevel: 9 }).toBuffer();

  const render = (size) =>
    sharp(master)
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ compressionLevel: 9 })
      .toBuffer();

  await mkdir(path.join(root, 'web/src/assets'), { recursive: true });
  await mkdir(path.join(root, 'web/public'), { recursive: true });

  const outputs = [
    // Full size, kept for social cards and any future large use.
    ['web/src/assets/logo.png', 512],
    // What the header actually renders: 3x the 30px display size, so it stays
    // crisp on high-DPI screens without shipping a 200 KB PNG on every load.
    ['web/src/assets/logo-mark.png', 96],
    ['web/public/apple-touch-icon.png', 180],
    ['web/public/favicon-48.png', 48],
    ['web/public/favicon-32.png', 32],
    ['web/public/favicon-16.png', 16],
  ];

  for (const [relative, size] of outputs) {
    const buffer = await render(size);
    await writeFile(path.join(root, relative), buffer);
    console.log(`  wrote ${relative.padEnd(34)} ${size}px  ${(buffer.length / 1024).toFixed(1)} KB`);
  }

  const icoFrames = await Promise.all(
    [16, 32, 48].map(async (size) => ({ size, data: await render(size) })),
  );
  const ico = buildIco(icoFrames);
  await writeFile(path.join(root, 'web/public/favicon.ico'), ico);
  console.log(`  wrote web/public/favicon.ico               16/32/48  ${(ico.length / 1024).toFixed(1)} KB`);

  console.log('\nDone.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
