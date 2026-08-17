import type { Request } from 'express';
import { query } from '../db/pool.js';
import { clientIp, userAgent } from '../lib/ip.js';

export interface AuditEntry {
  action: string;
  outcome?: 'success' | 'failure';
  targetType?: string | null;
  targetId?: string | number | null;
  detail?: Record<string, unknown>;
  /** Override the actor when req.user is not populated yet (e.g. login). */
  actor?: {
    id: number | null;
    discordId: string | null;
    username: string | null;
  };
}

const REDACTED = '[redacted]';
// Matches credential-bearing keys without swallowing ordinary fields named
// "code" (our own error codes), while still catching OAuth's code_verifier
// and any *_code / code_* variant.
const SENSITIVE_KEYS = /(secret|token|password|authorization|cookie|verifier|^code_|_code$)/i;

function scrub(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (SENSITIVE_KEYS.test(key)) {
      out[key] = REDACTED;
    } else if (typeof value === 'string') {
      out[key] = value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = scrub(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Writes an audit record. Auditing must never take down a request, so failures
 * are logged to stderr instead of propagating.
 */
export async function audit(req: Request, entry: AuditEntry): Promise<void> {
  const actor = entry.actor ?? {
    id: req.user?.id ?? null,
    discordId: req.user?.discordId ?? null,
    username: req.user?.username ?? null,
  };

  try {
    await query(
      `INSERT INTO audit_log
         (actor_user_id, actor_discord_id, actor_username, action, outcome,
          target_type, target_id, ip, user_agent, method, path, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        actor.id,
        actor.discordId,
        actor.username,
        entry.action,
        entry.outcome ?? 'success',
        entry.targetType ?? null,
        entry.targetId != null ? String(entry.targetId) : null,
        clientIp(req),
        userAgent(req),
        req.method,
        req.originalUrl.split('?')[0]?.slice(0, 512) ?? null,
        JSON.stringify(scrub(entry.detail ?? {})),
      ],
    );
  } catch (err) {
    console.error('[audit] failed to record entry', entry.action, err);
  }
}
