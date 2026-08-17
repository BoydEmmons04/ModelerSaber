export const CATEGORIES = ['sabers', 'platforms', 'avatars', 'bloqs', 'walls'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  sabers: 'Sabers',
  platforms: 'Platforms',
  avatars: 'Avatars',
  bloqs: 'Bloqs',
  walls: 'Walls',
};

export const PLATFORMS = ['pc', 'quest', 'reesaber'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<Platform, string> = {
  pc: 'PC',
  quest: 'Quest',
  reesaber: 'ReeSaber',
};

/** Quest has no platforms or avatars; ReeSaber is sabers only. */
export const PLATFORM_CATEGORIES: Record<Platform, readonly Category[]> = {
  pc: ['sabers', 'platforms', 'avatars', 'bloqs', 'walls'],
  quest: ['sabers', 'bloqs', 'walls'],
  reesaber: ['sabers'],
};

/**
 * Extensions accepted for each platform/category pair, canonical first. The
 * same category differs between platforms — a PC saber is .saber, a Quest
 * saber .whacker, a ReeSaber preset .reesaber — which is what keeps the
 * catalogues from being mixed up.
 */
export const BUNDLE_EXTENSIONS: Record<Platform, Partial<Record<Category, readonly string[]>>> = {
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

export function acceptedExtensions(platform: Platform, category: Category): readonly string[] {
  return BUNDLE_EXTENSIONS[platform][category] ?? [];
}

export function bundleExtension(platform: Platform, category: Category): string | null {
  return acceptedExtensions(platform, category)[0] ?? null;
}

/** All extensions a platform accepts, for a file input's accept attribute. */
export function platformExtensions(platform: Platform): string[] {
  return [
    ...new Set(PLATFORM_CATEGORIES[platform].flatMap((c) => acceptedExtensions(platform, c))),
  ];
}

export function findExtensionTarget(
  extension: string,
): { platform: Platform; category: Category } | null {
  for (const platform of PLATFORMS) {
    for (const [category, extensions] of Object.entries(BUNDLE_EXTENSIONS[platform])) {
      if ((extensions ?? []).includes(extension)) {
        return { platform, category: category as Category };
      }
    }
  }
  return null;
}

export type AssetStatus = 'pending' | 'approved' | 'rejected' | 'unpublished';

export interface Uploader {
  id: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isBanned: boolean;
}

export interface Asset {
  id: string;
  platform: Platform;
  category: Category;
  title: string;
  description: string;
  tags: string[];
  status: AssetStatus;
  statusReason: string | null;
  bundleSize: number;
  bundleFilename: string;
  downloadCount: number;
  coverUrl: string;
  downloadUrl: string;
  createdAt: string;
  updatedAt: string;
  uploader: Uploader;
}

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CurrentUser {
  id: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  isBanned: boolean;
}

export interface AdminUser {
  id: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  isBanned: boolean;
  banReason: string | null;
  bannedAt: string | null;
  createdAt: string;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  assetCount: number;
  activeSessions: number;
}

export interface AdminSession {
  id: string;
  userId: number;
  discordId: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
  isAdmin: boolean;
  isOwner: boolean;
  isBanned: boolean;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface AuditEntry {
  id: number;
  createdAt: string;
  actorUserId: number | null;
  actorDiscordId: string | null;
  actorUsername: string | null;
  action: string;
  outcome: 'success' | 'failure';
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  method: string | null;
  path: string | null;
  detail: Record<string, unknown>;
}

export interface AdminOverview {
  storageBytes?: number;
  pendingAssets: number;
  approvedAssets: number;
  totalAssets: number;
  totalUsers: number;
  bannedUsers: number;
  adminUsers: number;
  activeSessions: number;
}
