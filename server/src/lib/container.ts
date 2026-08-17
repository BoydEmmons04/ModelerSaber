import { open, stat } from 'node:fs/promises';

const HEAD_BYTES = 64;
/** The EOCD record lives at the very end, after an optional comment. */
const ZIP_TAIL_BYTES = 66_560;

const UNITY_SIGNATURES = new Set(['UnityFS', 'UnityWeb', 'UnityRaw', 'UnityArchive']);

export type ContainerKind = 'unity' | 'zip' | 'gzip' | 'unknown';

export interface ContainerInfo {
  kind: ContainerKind;
  /** Human-readable, safe to show a user. */
  label: string;
  detail: Record<string, unknown>;
}

/** First bytes as hex plus their printable form, for diagnosing a rejection. */
function describeHead(head: Buffer): string {
  const hex = [...head.subarray(0, 8)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ');
  const ascii = [...head.subarray(0, 8)]
    .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'))
    .join('');
  return `${hex} ("${ascii}")`;
}

function detectUnity(head: Buffer): ContainerInfo | null {
  const sigEnd = head.indexOf(0);
  if (sigEnd <= 0 || sigEnd > 16) return null;

  const signature = head.subarray(0, sigEnd).toString('latin1');
  if (!UNITY_SIGNATURES.has(signature)) return null;

  const versionOffset = sigEnd + 1;
  if (versionOffset + 4 > head.length) return null;
  const formatVersion = head.readUInt32BE(versionOffset);
  if (formatVersion === 0 || formatVersion > 100) return null;

  const rest = head.subarray(versionOffset + 4);
  const unityEnd = rest.indexOf(0);
  const unityVersion = unityEnd > 0 ? rest.subarray(0, unityEnd).toString('latin1') : '';
  if (!/^[\x20-\x7e]*$/.test(unityVersion)) return null;

  return {
    kind: 'unity',
    label: 'Unity asset bundle',
    detail: { signature, format_version: formatVersion, unity_version: unityVersion },
  };
}

/**
 * Confirms a real zip rather than any file starting with "PK", by locating the
 * end-of-central-directory record. Quest cosmetics (.whacker, .cyoob, .box) are
 * zip archives, so without this check the endpoint would accept arbitrary data.
 */
async function detectZip(filePath: string, head: Buffer): Promise<ContainerInfo | null> {
  const localHeader = head.readUInt32LE(0);
  // PK\x03\x04 local file, PK\x05\x06 empty archive, PK\x07\x08 spanned
  const isZipStart =
    localHeader === 0x04034b50 || localHeader === 0x06054b50 || localHeader === 0x08074b50;
  if (!isZipStart) return null;

  const { size } = await stat(filePath);
  const tailLength = Math.min(size, ZIP_TAIL_BYTES);
  const tail = Buffer.alloc(tailLength);

  const handle = await open(filePath, 'r');
  try {
    await handle.read(tail, 0, tailLength, size - tailLength);
  } finally {
    await handle.close();
  }

  // Scan backwards for the EOCD signature.
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) return null;

  const entries = tail.readUInt16LE(eocd + 10);
  return {
    kind: 'zip',
    label: 'zip archive',
    detail: { zip_entries: entries },
  };
}

/**
 * Identifies what a file actually is, so each platform can accept the container
 * its tooling produces — Unity bundles for PC, zip archives for Quest — while
 * still refusing arbitrary data.
 */
export async function detectContainer(filePath: string): Promise<ContainerInfo> {
  const handle = await open(filePath, 'r');
  let head: Buffer;
  try {
    head = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(head, 0, HEAD_BYTES, 0);
    head = head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  if (head.length < 8) {
    return { kind: 'unknown', label: 'a file too small to identify', detail: { bytes: head.length } };
  }

  const unity = detectUnity(head);
  if (unity) return unity;

  const zip = await detectZip(filePath, head);
  if (zip) return zip;

  if (head[0] === 0x1f && head[1] === 0x8b) {
    return { kind: 'gzip', label: 'gzip archive', detail: {} };
  }

  return {
    kind: 'unknown',
    label: 'an unrecognised format',
    detail: { head: describeHead(head) },
  };
}

export function describeUnrecognised(info: ContainerInfo): string {
  return typeof info.detail.head === 'string' ? ` It starts with ${info.detail.head}.` : '';
}
