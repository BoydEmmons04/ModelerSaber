import { Router } from 'express';
import { z } from 'zod';
import { query, transaction } from '../db/pool.js';
import { ApiError, asyncHandler } from '../lib/http.js';
import {
  assertValidCombination,
  assetEditSchema,
  categorySchema,
  platformSchema,
  uuidSchema,
} from '../lib/validation.js';
import { requireAdmin } from '../middleware/auth.js';
import { csrfProtection } from '../middleware/csrf.js';
import { adminLimiter } from '../middleware/rateLimit.js';
import { getAssetById, getAssetFiles, listAssets } from '../services/assets.js';
import { audit } from '../services/audit.js';
import {
  listActiveSessions,
  revokeAllSessionsForUser,
  revokeSession,
} from '../services/sessions.js';
import { deleteStoredFile } from '../services/storage.js';
import { getStorageStats } from '../services/storageStats.js';
import {
  BUNDLE_EXTENSION_REGEX,
  bundleExtension,
  type AssetCategory,
  type AssetPlatform,
} from '../types.js';

export const adminRouter = Router();

adminRouter.use(adminLimiter, requireAdmin);

const reasonSchema = z.object({
  reason: z.string().trim().max(500).default(''),
});

const userIdSchema = z.coerce.number().int().positive();

interface TargetUser {
  id: number;
  discord_id: string;
  discord_username: string;
  is_admin: boolean;
  is_owner: boolean;
  is_banned: boolean;
}

async function loadUser(id: number): Promise<TargetUser> {
  const { rows } = await query<TargetUser>(
    'SELECT id, discord_id, discord_username, is_admin, is_owner, is_banned FROM users WHERE id = $1',
    [id],
  );
  if (!rows[0]) throw ApiError.notFound('That user does not exist.');
  return rows[0];
}

// ── Dashboard counters ─────────────────────────────────────
adminRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    const { rows } = await query(`
      SELECT
        (SELECT count(*) FROM assets WHERE status = 'pending'  AND deleted_at IS NULL)  AS pending_assets,
        (SELECT count(*) FROM assets WHERE status = 'approved' AND deleted_at IS NULL)  AS approved_assets,
        (SELECT count(*) FROM assets WHERE deleted_at IS NULL)                          AS total_assets,
        (SELECT count(*) FROM users)                                                    AS total_users,
        (SELECT count(*) FROM users WHERE is_banned)                                    AS banned_users,
        (SELECT count(*) FROM users WHERE is_admin)                                     AS admin_users,
        (SELECT count(*) FROM sessions
           WHERE revoked_at IS NULL AND expires_at > now()
             AND last_seen_at > now() - interval '1 hour')                              AS active_sessions
    `);
    const r = rows[0]!;
    const storage = await getStorageStats();
    res.json({
      storageBytes: storage.grandTotalBytes,
      pendingAssets: r.pending_assets,
      approvedAssets: r.approved_assets,
      totalAssets: r.total_assets,
      totalUsers: r.total_users,
      bannedUsers: r.banned_users,
      adminUsers: r.admin_users,
      activeSessions: r.active_sessions,
    });
  }),
);

// ═══ Storage ═══════════════════════════════════════════════

adminRouter.get(
  '/storage',
  asyncHandler(async (req, res) => {
    // ?refresh=1 bypasses the 30s cache after a bulk import or a cleanup.
    res.json(await getStorageStats(req.query.refresh === '1'));
  }),
);

// ═══ Assets ════════════════════════════════════════════════

const adminAssetQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'unpublished', 'any']).default('pending'),
  platform: platformSchema.optional(),
  category: categorySchema.optional(),
  q: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  sort: z.enum(['newest', 'oldest', 'downloads', 'title']).default('newest'),
});

adminRouter.get(
  '/assets',
  asyncHandler(async (req, res) => {
    const q = adminAssetQuery.parse(req.query);
    res.json(
      await listAssets({
        status: q.status,
        platform: q.platform as never,
        category: q.category as never,
        search: q.q,
        page: q.page,
        sort: q.sort,
      }),
    );
  }),
);

async function setAssetStatus(
  req: import('express').Request,
  id: string,
  status: 'approved' | 'rejected' | 'unpublished',
  reason: string,
  action: string,
) {
  const files = await getAssetFiles(id);
  if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');

  await query(
    `UPDATE assets
        SET status = $2, status_reason = NULLIF($3, ''),
            reviewed_at = now(), reviewed_by = $4, updated_at = now()
      WHERE id = $1`,
    [id, status, reason, req.user!.id],
  );

  await audit(req, {
    action,
    targetType: 'asset',
    targetId: id,
    detail: { from: files.status, to: status, reason: reason || null },
  });

  return getAssetById(id);
}

adminRouter.post(
  '/assets/:id/approve',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { reason } = reasonSchema.parse(req.body ?? {});
    res.json({ asset: await setAssetStatus(req, id, 'approved', reason, 'asset.approved') });
  }),
);

adminRouter.post(
  '/assets/:id/reject',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { reason } = reasonSchema.parse(req.body ?? {});
    res.json({ asset: await setAssetStatus(req, id, 'rejected', reason, 'asset.rejected') });
  }),
);

adminRouter.post(
  '/assets/:id/unpublish',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { reason } = reasonSchema.parse(req.body ?? {});
    res.json({ asset: await setAssetStatus(req, id, 'unpublished', reason, 'asset.unpublished') });
  }),
);

adminRouter.patch(
  '/assets/:id',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);
    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');

    const patch = assetEditSchema.parse(req.body);

    // Resolve the effective pair against the stored row: a patch may change
    // platform, category, both, or neither.
    const platform = (patch.platform ?? files.platform) as AssetPlatform;
    const category = (patch.category ?? files.category) as AssetCategory;
    assertValidCombination(platform, category);

    const changed = platform !== files.platform || category !== files.category;
    const newExtension = changed ? bundleExtension(platform, category) : null;

    await query(
      `UPDATE assets
          SET title = $2, description = $3, tags = $4,
              platform = $5::asset_platform, category = $6::asset_category,
              bundle_filename = CASE
                WHEN $7::text IS NULL THEN bundle_filename
                ELSE regexp_replace(bundle_filename, $8::text, '') || $7::text
              END,
              updated_at = now()
        WHERE id = $1`,
      [
        id,
        patch.title,
        patch.description,
        patch.tags,
        platform,
        category,
        newExtension,
        BUNDLE_EXTENSION_REGEX,
      ],
    );

    await audit(req, {
      action: 'asset.edited_by_admin',
      targetType: 'asset',
      targetId: id,
      detail: { title: patch.title, platform, category },
    });

    res.json({ asset: await getAssetById(id) });
  }),
);

adminRouter.delete(
  '/assets/:id',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const files = await getAssetFiles(id);
    if (!files || files.deletedAt) throw ApiError.notFound('That asset does not exist.');

    await query('UPDATE assets SET deleted_at = now(), updated_at = now() WHERE id = $1', [id]);
    await deleteStoredFile(files.bundlePath);
    await deleteStoredFile(files.coverPath);

    await audit(req, { action: 'asset.deleted_by_admin', targetType: 'asset', targetId: id });
    res.status(204).end();
  }),
);

// ═══ Users ═════════════════════════════════════════════════

const userQuery = z.object({
  q: z.string().trim().max(80).optional(),
  filter: z.enum(['all', 'admins', 'banned']).default('all'),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const USER_PAGE_SIZE = 50;

adminRouter.get(
  '/users',
  asyncHandler(async (req, res) => {
    const q = userQuery.parse(req.query);
    const where: string[] = ['TRUE'];
    const values: unknown[] = [];

    if (q.filter === 'admins') where.push('u.is_admin');
    if (q.filter === 'banned') where.push('u.is_banned');
    if (q.q) {
      values.push(`%${q.q.toLowerCase()}%`);
      where.push(`(lower(u.discord_username) LIKE $${values.length} OR u.discord_id = $${values.length + 1})`);
      values.push(q.q);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    const countRes = await query<{ count: number }>(
      `SELECT count(*)::bigint AS count FROM users u ${whereSql}`,
      values,
    );
    const total = countRes.rows[0]?.count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / USER_PAGE_SIZE));
    const page = Math.min(q.page, totalPages);

    const { rows } = await query(
      `SELECT u.id, u.discord_id, u.discord_username, u.discord_global_name, u.discord_avatar,
              u.is_admin, u.is_owner, u.is_banned, u.ban_reason, u.banned_at,
              u.created_at, u.last_login_at, u.last_login_ip,
              (SELECT count(*) FROM assets a
                WHERE a.uploader_id = u.id AND a.deleted_at IS NULL)::bigint AS asset_count,
              (SELECT count(*) FROM sessions s
                WHERE s.user_id = u.id AND s.revoked_at IS NULL
                  AND s.expires_at > now())::bigint AS session_count
         FROM users u
         ${whereSql}
        ORDER BY u.is_owner DESC, u.is_admin DESC, u.created_at DESC
        LIMIT ${USER_PAGE_SIZE} OFFSET $${values.length + 1}`,
      [...values, (page - 1) * USER_PAGE_SIZE],
    );

    res.json({
      items: rows.map((r) => ({
        id: r.id,
        discordId: r.discord_id,
        username: r.discord_username,
        globalName: r.discord_global_name,
        avatar: r.discord_avatar,
        isAdmin: r.is_admin,
        isOwner: r.is_owner,
        isBanned: r.is_banned,
        banReason: r.ban_reason,
        bannedAt: r.banned_at,
        createdAt: r.created_at,
        lastLoginAt: r.last_login_at,
        lastLoginIp: r.last_login_ip,
        assetCount: r.asset_count,
        activeSessions: r.session_count,
      })),
      page,
      pageSize: USER_PAGE_SIZE,
      total,
      totalPages,
    });
  }),
);

adminRouter.post(
  '/users/:id/admin',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = userIdSchema.parse(req.params.id);
    const { grant } = z.object({ grant: z.boolean() }).parse(req.body);
    const target = await loadUser(id);

    if (target.is_owner) {
      throw ApiError.forbidden('The owner account’s role cannot be changed.');
    }
    if (target.id === req.user!.id) {
      throw ApiError.forbidden('You cannot change your own admin role.');
    }
    if (target.is_admin === grant) {
      res.json({ ok: true, changed: false });
      return;
    }

    await query('UPDATE users SET is_admin = $2 WHERE id = $1', [id, grant]);

    // Dropping admin invalidates that user's sessions so any open admin UI
    // stops working immediately rather than at the next page load.
    if (!grant) await revokeAllSessionsForUser(id, req.user!.id);

    await audit(req, {
      action: grant ? 'user.admin_granted' : 'user.admin_revoked',
      targetType: 'user',
      targetId: id,
      detail: { target_username: target.discord_username, target_discord_id: target.discord_id },
    });

    res.json({ ok: true, changed: true });
  }),
);

adminRouter.post(
  '/users/:id/ban',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = userIdSchema.parse(req.params.id);
    const { reason } = reasonSchema.parse(req.body ?? {});
    const target = await loadUser(id);

    if (target.is_owner) throw ApiError.forbidden('The owner account cannot be banned.');
    if (target.id === req.user!.id) throw ApiError.forbidden('You cannot ban yourself.');

    const unpublished = await transaction(async (client) => {
      await client.query(
        `UPDATE users
            SET is_banned = TRUE, ban_reason = NULLIF($2, ''), banned_at = now(), banned_by = $3
          WHERE id = $1`,
        [id, reason, req.user!.id],
      );
      // Content from a banned account comes down with them.
      const result = await client.query(
        `UPDATE assets
            SET status = 'unpublished',
                status_reason = 'Uploader banned',
                updated_at = now()
          WHERE uploader_id = $1 AND deleted_at IS NULL AND status <> 'unpublished'`,
        [id],
      );
      return result.rowCount ?? 0;
    });

    const revoked = await revokeAllSessionsForUser(id, req.user!.id);

    await audit(req, {
      action: 'user.banned',
      targetType: 'user',
      targetId: id,
      detail: {
        target_username: target.discord_username,
        target_discord_id: target.discord_id,
        reason: reason || null,
        assets_unpublished: unpublished,
        sessions_revoked: revoked,
      },
    });

    res.json({ ok: true, assetsUnpublished: unpublished, sessionsRevoked: revoked });
  }),
);

adminRouter.post(
  '/users/:id/unban',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = userIdSchema.parse(req.params.id);
    const target = await loadUser(id);

    await query(
      `UPDATE users SET is_banned = FALSE, ban_reason = NULL, banned_at = NULL, banned_by = NULL
        WHERE id = $1`,
      [id],
    );

    // Their uploads stay unpublished until an admin re-approves each one.
    await audit(req, {
      action: 'user.unbanned',
      targetType: 'user',
      targetId: id,
      detail: { target_username: target.discord_username },
    });

    res.json({ ok: true });
  }),
);

// ═══ Live sessions ═════════════════════════════════════════

adminRouter.get(
  '/sessions',
  asyncHandler(async (req, res) => {
    res.json({ sessions: await listActiveSessions(req.session?.id ?? null) });
  }),
);

adminRouter.delete(
  '/sessions/:id',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = uuidSchema.parse(req.params.id);
    const { rows } = await query<{ user_id: number; is_owner: boolean; discord_username: string }>(
      `SELECT s.user_id, u.is_owner, u.discord_username
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) throw ApiError.notFound('That session does not exist.');
    if (row.is_owner && !req.user!.isOwner) {
      throw ApiError.forbidden('Only the owner can revoke the owner’s sessions.');
    }

    await revokeSession(id, req.user!.id);
    await audit(req, {
      action: 'session.revoked_by_admin',
      targetType: 'session',
      targetId: id,
      detail: { target_user_id: row.user_id, target_username: row.discord_username },
    });
    res.status(204).end();
  }),
);

adminRouter.delete(
  '/users/:id/sessions',
  csrfProtection,
  asyncHandler(async (req, res) => {
    const id = userIdSchema.parse(req.params.id);
    const target = await loadUser(id);
    if (target.is_owner && !req.user!.isOwner) {
      throw ApiError.forbidden('Only the owner can revoke the owner’s sessions.');
    }

    const revoked = await revokeAllSessionsForUser(id, req.user!.id);
    await audit(req, {
      action: 'session.revoked_all_by_admin',
      targetType: 'user',
      targetId: id,
      detail: { target_username: target.discord_username, sessions_revoked: revoked },
    });
    res.json({ ok: true, sessionsRevoked: revoked });
  }),
);

// ═══ Audit log ═════════════════════════════════════════════

const AUDIT_PAGE_SIZE = 50;

const auditQuery = z.object({
  action: z.string().trim().max(64).optional(),
  actorId: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(80).optional(),
  ip: z.string().trim().max(64).optional(),
  outcome: z.enum(['success', 'failure', 'any']).default('any'),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

adminRouter.get(
  '/audit',
  asyncHandler(async (req, res) => {
    const q = auditQuery.parse(req.query);
    const where: string[] = ['TRUE'];
    const values: unknown[] = [];

    const add = (clause: (n: number) => string, value: unknown) => {
      values.push(value);
      where.push(clause(values.length));
    };

    if (q.action) add((n) => `action = $${n}`, q.action);
    if (q.actorId) add((n) => `actor_user_id = $${n}`, q.actorId);
    if (q.q) add((n) => `lower(actor_username) LIKE $${n}`, `%${q.q.toLowerCase()}%`);
    if (q.ip) add((n) => `host(ip) = $${n}`, q.ip);
    if (q.outcome !== 'any') add((n) => `outcome = $${n}`, q.outcome);
    if (q.from) add((n) => `created_at >= $${n}`, q.from);
    if (q.to) add((n) => `created_at <= $${n}`, q.to);

    const whereSql = `WHERE ${where.join(' AND ')}`;

    const countRes = await query<{ count: number }>(
      `SELECT count(*)::bigint AS count FROM audit_log ${whereSql}`,
      values,
    );
    const total = countRes.rows[0]?.count ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
    const page = Math.min(q.page, totalPages);

    const { rows } = await query(
      `SELECT id, created_at, actor_user_id, actor_discord_id, actor_username, action,
              outcome, target_type, target_id, host(ip) AS ip, user_agent, method, path, detail
         FROM audit_log
         ${whereSql}
        ORDER BY created_at DESC, id DESC
        LIMIT ${AUDIT_PAGE_SIZE} OFFSET $${values.length + 1}`,
      [...values, (page - 1) * AUDIT_PAGE_SIZE],
    );

    res.json({
      items: rows.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        actorUserId: r.actor_user_id,
        actorDiscordId: r.actor_discord_id,
        actorUsername: r.actor_username,
        action: r.action,
        outcome: r.outcome,
        targetType: r.target_type,
        targetId: r.target_id,
        ip: r.ip,
        userAgent: r.user_agent,
        method: r.method,
        path: r.path,
        detail: r.detail,
      })),
      page,
      pageSize: AUDIT_PAGE_SIZE,
      total,
      totalPages,
    });
  }),
);

adminRouter.get(
  '/audit/actions',
  asyncHandler(async (_req, res) => {
    const { rows } = await query<{ action: string }>(
      'SELECT DISTINCT action FROM audit_log ORDER BY action',
    );
    res.json({ actions: rows.map((r) => r.action) });
  }),
);
