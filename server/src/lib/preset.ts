import { readFile } from 'node:fs/promises';

/** Presets are configuration documents; anything near this is not one. */
const MAX_PRESET_BYTES = 8 * 1024 * 1024;

export interface PresetInfo {
  /** Top-level keys, useful in the audit trail for spotting junk uploads. */
  keys: string[];
  bytes: number;
}

export type PresetCheck = { ok: true; info: PresetInfo } | { ok: false; reason: string };

/**
 * Validates a ReeSaber preset. These are JSON documents rather than Unity asset
 * bundles, so the UnityFS header check does not apply — but the endpoint still
 * must not become a general-purpose file host, so the file has to parse as a
 * JSON object.
 *
 * Parsing also means a preset cannot smuggle a binary payload behind a .json
 * name: anything that is not valid UTF-8 JSON is refused.
 */
export async function inspectPreset(filePath: string, size: number): Promise<PresetCheck> {
  if (size > MAX_PRESET_BYTES) {
    return {
      ok: false,
      reason: `A preset must be ${MAX_PRESET_BYTES / 1_048_576} MB or smaller.`,
    };
  }

  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return { ok: false, reason: 'The preset file could not be read.' };
  }

  // A UTF-8 BOM is valid in a file but not to JSON.parse.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      reason: `That file is not valid JSON (${(err as Error).message.slice(0, 120)}).`,
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'A preset must be a JSON object.' };
  }

  return {
    ok: true,
    info: { keys: Object.keys(parsed).slice(0, 25), bytes: size },
  };
}
