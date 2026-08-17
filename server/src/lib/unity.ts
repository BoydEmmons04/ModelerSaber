import { open } from 'node:fs/promises';

const SIGNATURES = new Set(['UnityFS', 'UnityWeb', 'UnityRaw', 'UnityArchive']);
const HEADER_BYTES = 64;

export interface BundleInfo {
  signature: string;
  formatVersion: number;
  unityVersion: string;
}

export type BundleCheck =
  | { ok: true; info: BundleInfo }
  | { ok: false; reason: string };

/**
 * Confirms a file really is a Unity asset bundle by parsing its header, so the
 * upload endpoint cannot be repurposed as a general-purpose file host.
 *
 * Header layout: NUL-terminated ASCII signature, big-endian uint32 format
 * version, NUL-terminated minimum-player version, NUL-terminated build version.
 */
export async function inspectAssetBundle(filePath: string): Promise<BundleCheck> {
  let head: Buffer;
  const handle = await open(filePath, 'r');
  try {
    head = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(head, 0, HEADER_BYTES, 0);
    if (bytesRead < 16) return { ok: false, reason: 'File is too small to be an asset bundle.' };
    head = head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  const sigEnd = head.indexOf(0);
  if (sigEnd <= 0 || sigEnd > 16) {
    return { ok: false, reason: 'File does not start with a Unity asset bundle signature.' };
  }

  const signature = head.subarray(0, sigEnd).toString('latin1');
  if (!SIGNATURES.has(signature)) {
    return { ok: false, reason: 'File does not start with a Unity asset bundle signature.' };
  }

  const versionOffset = sigEnd + 1;
  if (versionOffset + 4 > head.length) {
    return { ok: false, reason: 'Asset bundle header is truncated.' };
  }
  const formatVersion = head.readUInt32BE(versionOffset);
  if (formatVersion === 0 || formatVersion > 100) {
    return { ok: false, reason: `Unsupported asset bundle format version (${formatVersion}).` };
  }

  const rest = head.subarray(versionOffset + 4);
  const unityEnd = rest.indexOf(0);
  const unityVersion = unityEnd > 0 ? rest.subarray(0, unityEnd).toString('latin1') : '';
  if (!/^[\x20-\x7e]*$/.test(unityVersion)) {
    return { ok: false, reason: 'Asset bundle header contains unexpected data.' };
  }

  return { ok: true, info: { signature, formatVersion, unityVersion } };
}
