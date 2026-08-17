import { config } from '../config.js';
import { transaction } from '../db/pool.js';
import type { AuthUser } from '../types.js';

export interface DiscordProfile {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

interface UserRow {
  id: number;
  discord_id: string;
  discord_username: string;
  discord_global_name: string | null;
  discord_avatar: string | null;
  is_admin: boolean;
  is_owner: boolean;
  is_banned: boolean;
}

function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    discordId: row.discord_id,
    username: row.discord_username,
    globalName: row.discord_global_name,
    avatar: row.discord_avatar,
    isAdmin: row.is_admin,
    isOwner: row.is_owner,
    isBanned: row.is_banned,
  };
}

export interface UpsertResult {
  user: AuthUser;
  created: boolean;
  promotedToOwner: boolean;
}

/**
 * Creates or refreshes the local account for a Discord identity. Roles are
 * never taken from the OAuth response — they live only in our database.
 */
export async function upsertDiscordUser(
  profile: DiscordProfile,
  ip: string | null,
): Promise<UpsertResult> {
  return transaction(async (client) => {
    const existing = await client.query<UserRow>(
      'SELECT * FROM users WHERE discord_id = $1',
      [profile.id],
    );

    let row: UserRow;
    let created = false;

    if (existing.rows[0]) {
      const updated = await client.query<UserRow>(
        `UPDATE users
            SET discord_username    = $2,
                discord_global_name = $3,
                discord_avatar      = $4,
                last_login_at       = now(),
                last_login_ip       = $5
          WHERE discord_id = $1
          RETURNING *`,
        [profile.id, profile.username, profile.global_name ?? null, profile.avatar ?? null, ip],
      );
      row = updated.rows[0]!;
    } else {
      const inserted = await client.query<UserRow>(
        `INSERT INTO users
           (discord_id, discord_username, discord_global_name, discord_avatar,
            last_login_at, last_login_ip)
         VALUES ($1,$2,$3,$4, now(), $5)
         RETURNING *`,
        [profile.id, profile.username, profile.global_name ?? null, profile.avatar ?? null, ip],
      );
      row = inserted.rows[0]!;
      created = true;
    }

    // Bootstrap the single owner account on its first login. Once an owner
    // exists this is a no-op, so changing the env var later cannot hijack it.
    let promotedToOwner = false;
    if (
      config.BOOTSTRAP_OWNER_DISCORD_ID &&
      profile.id === config.BOOTSTRAP_OWNER_DISCORD_ID &&
      !row.is_owner
    ) {
      const ownerExists = await client.query('SELECT 1 FROM users WHERE is_owner LIMIT 1');
      if (ownerExists.rowCount === 0) {
        const promoted = await client.query<UserRow>(
          `UPDATE users SET is_owner = TRUE, is_admin = TRUE, is_banned = FALSE
            WHERE id = $1 RETURNING *`,
          [row.id],
        );
        row = promoted.rows[0]!;
        promotedToOwner = true;
      }
    }

    return { user: toAuthUser(row), created, promotedToOwner };
  });
}
