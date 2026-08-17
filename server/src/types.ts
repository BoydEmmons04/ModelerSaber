export type AssetCategory = 'sabers' | 'platforms' | 'avatars' | 'bloqs' | 'walls';

export const ASSET_CATEGORIES: readonly AssetCategory[] = [
  'sabers',
  'platforms',
  'avatars',
  'bloqs',
  'walls',
] as const;

export type AssetPlatform = 'pc' | 'quest' | 'reesaber';

export const ASSET_PLATFORMS: readonly AssetPlatform[] = ['pc', 'quest', 'reesaber'] as const;

/**
 * Which categories exist on each platform. Quest has no custom platforms or
 * avatars, and ReeSaber is sabers only, so those combinations are simply
 * absent rather than shown as empty sections.
 */
export const PLATFORM_CATEGORIES: Record<AssetPlatform, readonly AssetCategory[]> = {
  pc: ['sabers', 'platforms', 'avatars', 'bloqs', 'walls'],
  quest: ['sabers', 'bloqs', 'walls'],
  reesaber: ['sabers'],
};

/**
 * The extensions accepted for each platform/category pair, most canonical
 * first — the leading entry is what an extensionless upload is named with.
 *
 * The same category uses a different extension per platform (a PC saber is
 * `.saber`, a Quest saber `.whacker`, a ReeSaber preset `.reesaber`), which is
 * exactly what keeps the catalogues from being confused for one another.
 */
export const BUNDLE_EXTENSIONS: Record<
  AssetPlatform,
  Partial<Record<AssetCategory, readonly string[]>>
> = {
  pc: {
    sabers: ['.saber'],
    platforms: ['.plat'],
    avatars: ['.avatar'],
    bloqs: ['.bloq'],
    walls: ['.wall'],
  },
  quest: {
    sabers: ['.whacker'],
    bloqs: ['.cyoob'],
    walls: ['.box'],
  },
  reesaber: {
    sabers: ['.reesaber', '.json'],
  },
};

export interface ExtensionTarget {
  platform: AssetPlatform;
  category: AssetCategory;
}

/** Reverse lookup, for spotting a file uploaded to the wrong platform or category. */
export const EXTENSION_TARGETS: Record<string, ExtensionTarget> = Object.fromEntries(
  ASSET_PLATFORMS.flatMap((platform) =>
    Object.entries(BUNDLE_EXTENSIONS[platform]).flatMap(([category, extensions]) =>
      (extensions ?? []).map((extension) => [
        extension,
        { platform, category: category as AssetCategory },
      ]),
    ),
  ),
);

/** All known bundle extensions, longest first so stripping matches greedily. */
export const ALL_BUNDLE_EXTENSIONS: readonly string[] = Object.keys(EXTENSION_TARGETS).sort(
  (a, b) => b.length - a.length,
);

/**
 * How a platform's files are validated.
 *
 * PC bundles are raw Unity asset bundles. Quest cosmetics (.whacker, .cyoob,
 * .box) are zip archives produced by Qosmetics — they carry no UnityFS header
 * of their own — so requiring one there rejects every legitimate upload. Some
 * toolchains do emit a bare bundle, so Quest accepts either. ReeSaber presets
 * are JSON documents and are parsed rather than sniffed.
 */
export type BundleFormat = 'container' | 'json';

export const PLATFORM_FORMATS: Record<AssetPlatform, BundleFormat> = {
  pc: 'container',
  quest: 'container',
  reesaber: 'json',
};

/** Container kinds each platform will accept, in the order they are described. */
export const PLATFORM_CONTAINERS: Record<AssetPlatform, readonly string[]> = {
  pc: ['unity', 'zip'],
  quest: ['zip', 'unity'],
  reesaber: [],
};

export const CONTAINER_LABELS: Record<string, string> = {
  unity: 'a Unity asset bundle',
  zip: 'a zip archive',
};

/**
 * POSIX regex matching any known bundle extension at end of string, for
 * rewriting a stored filename when an asset moves platform or category.
 * `.bundle` is included so rows created before extensions existed are handled.
 */
export const BUNDLE_EXTENSION_REGEX = `\\.(${[
  ...ALL_BUNDLE_EXTENSIONS.map((e) => e.slice(1)),
  'bundle',
].join('|')})$`;

/** Every extension accepted for this pair; empty if the pair does not exist. */
export function acceptedExtensions(
  platform: AssetPlatform,
  category: AssetCategory,
): readonly string[] {
  return BUNDLE_EXTENSIONS[platform][category] ?? [];
}

/** The canonical extension, used when an upload arrives without a usable one. */
export function bundleExtension(platform: AssetPlatform, category: AssetCategory): string | null {
  return acceptedExtensions(platform, category)[0] ?? null;
}

export function isValidCombination(platform: AssetPlatform, category: AssetCategory): boolean {
  return acceptedExtensions(platform, category).length > 0;
}

export const PLATFORM_LABELS: Record<AssetPlatform, string> = {
  pc: 'PC',
  quest: 'Quest',
  reesaber: 'ReeSaber',
};

export type AssetStatus = 'pending' | 'approved' | 'rejected' | 'unpublished';

export interface AuthUser {
  id: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  isBanned: boolean;
}

export interface SessionContext {
  id: string;
  csrfSecret: string;
  expiresAt: Date;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      session?: SessionContext;
    }
  }
}

export {};
