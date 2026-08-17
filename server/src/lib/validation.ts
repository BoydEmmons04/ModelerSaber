import { z } from 'zod';
import {
  ASSET_CATEGORIES,
  ASSET_PLATFORMS,
  isValidCombination,
  type AssetCategory,
  type AssetPlatform,
} from '../types.js';

// C0 and C1 control characters, keeping tab and newline.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function clean(value: string): string {
  return value.replace(CONTROL_CHARS, '').normalize('NFC').trim();
}

export const categorySchema = z.enum(
  ASSET_CATEGORIES as unknown as [string, ...string[]],
);

export const platformSchema = z.enum(ASSET_PLATFORMS as unknown as [string, ...string[]]);

/** Rejects category/platform pairs that do not exist, e.g. a Quest avatar. */
function refineCombination<T extends { platform?: string; category?: string }>(value: T, ctx: z.RefinementCtx) {
  if (!value.platform || !value.category) return;
  if (!isValidCombination(value.platform as AssetPlatform, value.category as AssetCategory)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['category'],
      message: `${value.category} is not a category on ${value.platform}.`,
    });
  }
}

export const titleSchema = z
  .string()
  .transform(clean)
  .pipe(
    z
      .string()
      .min(2, 'Title must be at least 2 characters.')
      .max(80, 'Title must be 80 characters or fewer.'),
  );

export const descriptionSchema = z
  .string()
  .transform(clean)
  .pipe(z.string().max(4000, 'Description must be 4000 characters or fewer.'));

const TAG_PATTERN = /^[a-z0-9][a-z0-9 _-]{0,23}$/;

/** Accepts a comma-separated string or an array; yields up to 10 clean tags. */
export const tagsSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => {
    const raw = Array.isArray(value) ? value : value.split(',');
    const seen = new Set<string>();
    for (const item of raw) {
      const tag = clean(item).toLowerCase().replace(/\s+/g, ' ');
      if (tag && TAG_PATTERN.test(tag)) seen.add(tag);
      if (seen.size >= 10) break;
    }
    return [...seen];
  });

export const assetMetadataSchema = z
  .object({
    platform: platformSchema,
    category: categorySchema,
    title: titleSchema,
    description: descriptionSchema.default(''),
    tags: tagsSchema.default([]),
  })
  .superRefine(refineCombination);

export const assetEditSchema = z
  .object({
    title: titleSchema,
    description: descriptionSchema.default(''),
    tags: tagsSchema.default([]),
    category: categorySchema.optional(),
    platform: platformSchema.optional(),
  })
  .superRefine(refineCombination);

export const uuidSchema = z.string().uuid('Invalid identifier.');

/**
 * For edits, where platform and category can each be omitted: the caller
 * resolves the effective pair against the stored row first, because a partial
 * patch cannot be checked by the schema alone.
 */
export function assertValidCombination(platform: AssetPlatform, category: AssetCategory): void {
  if (!isValidCombination(platform, category)) {
    throw new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        path: ['category'],
        message: `${category} is not a category on ${platform}.`,
      },
    ]);
  }
}
