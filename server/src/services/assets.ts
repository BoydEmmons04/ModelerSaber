import { query } from '../db/pool.js';
import type { AssetCategory, AssetPlatform, AssetStatus } from '../types.js';

export const PAGE_SIZE = 20;

export interface AssetDto {
  id: string;
  platform: AssetPlatform;
  category: AssetCategory;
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
  uploader: {
    id: number;
    discordId: string;
    username: string;
    globalName: string | null;
    avatar: string | null;
    isBanned: boolean;
  };
}

interface AssetRow {
  id: string;
  platform: AssetPlatform;
  category: AssetCategory;
  title: string;
  description: string;
  tags: string[];
  status: AssetStatus;
  status_reason: string | null;
  bundle_size: number;
  bundle_filename: string;
  download_count: number;
  created_at: Date;
  updated_at: Date;
  uploader_id: number;
  discord_id: string;
  discord_username: string;
  discord_global_name: string | null;
  discord_avatar: string | null;
  uploader_banned: boolean;
}

const SELECT_ASSET = `
  SELECT a.id, a.platform, a.category, a.title, a.description, a.tags, a.status, a.status_reason,
         a.bundle_size, a.bundle_filename, a.download_count, a.created_at, a.updated_at,
         u.id AS uploader_id, u.discord_id, u.discord_username, u.discord_global_name,
         u.discord_avatar, u.is_banned AS uploader_banned
    FROM assets a
    JOIN users u ON u.id = a.uploader_id
`;

export function toAssetDto(row: AssetRow): AssetDto {
  return {
    id: row.id,
    platform: row.platform,
    category: row.category,
    title: row.title,
    description: row.description,
    tags: row.tags,
    status: row.status,
    statusReason: row.status_reason,
    bundleSize: row.bundle_size,
    bundleFilename: row.bundle_filename,
    downloadCount: row.download_count,
    coverUrl: `/api/assets/${row.id}/cover`,
    downloadUrl: `/api/download/${row.id}`,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    uploader: {
      id: row.uploader_id,
      discordId: row.discord_id,
      username: row.discord_username,
      globalName: row.discord_global_name,
      avatar: row.discord_avatar,
      isBanned: row.uploader_banned,
    },
  };
}

export type SortOrder = 'newest' | 'oldest' | 'downloads' | 'title';

const ORDER_BY: Record<SortOrder, string> = {
  newest: 'a.created_at DESC',
  oldest: 'a.created_at ASC',
  downloads: 'a.download_count DESC, a.created_at DESC',
  title: 'lower(a.title) ASC',
};

export interface ListParams {
  platform?: AssetPlatform;
  category?: AssetCategory;
  status?: AssetStatus | 'any';
  uploaderId?: number;
  search?: string;
  tag?: string;
  sort?: SortOrder;
  page: number;
}

export interface ListResult {
  items: AssetDto[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export async function listAssets(params: ListParams): Promise<ListResult> {
  const where: string[] = ['a.deleted_at IS NULL'];
  const values: unknown[] = [];

  if (params.status && params.status !== 'any') {
    values.push(params.status);
    where.push(`a.status = $${values.length}`);
  }
  if (params.platform) {
    values.push(params.platform);
    where.push(`a.platform = $${values.length}`);
  }
  if (params.category) {
    values.push(params.category);
    where.push(`a.category = $${values.length}`);
  }
  if (params.uploaderId != null) {
    values.push(params.uploaderId);
    where.push(`a.uploader_id = $${values.length}`);
  }
  if (params.search) {
    values.push(`%${params.search.toLowerCase()}%`);
    where.push(`(lower(a.title) LIKE $${values.length} OR lower(u.discord_username) LIKE $${values.length})`);
  }
  if (params.tag) {
    values.push(params.tag.toLowerCase());
    where.push(`$${values.length} = ANY(a.tags)`);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;

  const countResult = await query<{ count: number }>(
    `SELECT count(*)::bigint AS count FROM assets a JOIN users u ON u.id = a.uploader_id ${whereSql}`,
    values,
  );
  const total = countResult.rows[0]?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, params.page), totalPages);

  const orderBy = ORDER_BY[params.sort ?? 'newest'];
  const rows = await query<AssetRow>(
    `${SELECT_ASSET} ${whereSql} ORDER BY ${orderBy} LIMIT ${PAGE_SIZE} OFFSET $${values.length + 1}`,
    [...values, (page - 1) * PAGE_SIZE],
  );

  return {
    items: rows.rows.map(toAssetDto),
    page,
    pageSize: PAGE_SIZE,
    total,
    totalPages,
  };
}

export interface AssetFileInfo {
  id: string;
  status: AssetStatus;
  platform: AssetPlatform;
  category: AssetCategory;
  bundlePath: string;
  coverPath: string;
  bundleFilename: string;
  bundleSize: number;
  uploaderId: number;
  deletedAt: Date | null;
}

export async function getAssetById(id: string): Promise<AssetDto | null> {
  const { rows } = await query<AssetRow>(
    `${SELECT_ASSET} WHERE a.id = $1 AND a.deleted_at IS NULL`,
    [id],
  );
  return rows[0] ? toAssetDto(rows[0]) : null;
}

export async function getAssetFiles(id: string): Promise<AssetFileInfo | null> {
  const { rows } = await query(
    `SELECT id, status, platform, category, bundle_path, cover_path, bundle_filename,
            bundle_size, uploader_id, deleted_at
       FROM assets WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    platform: row.platform,
    category: row.category,
    bundlePath: row.bundle_path,
    coverPath: row.cover_path,
    bundleFilename: row.bundle_filename,
    bundleSize: row.bundle_size,
    uploaderId: row.uploader_id,
    deletedAt: row.deleted_at,
  };
}

export async function countPendingAssets(): Promise<number> {
  const { rows } = await query<{ count: number }>(
    `SELECT count(*)::bigint AS count FROM assets WHERE status = 'pending' AND deleted_at IS NULL`,
  );
  return rows[0]?.count ?? 0;
}
