import type { AuditEvent, AuditEventsResponse } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import { cleanIp } from './sessions.js';

/** Who did something: a signed-in user, or the server command line. */
export type AuditActor = { id: string; email: string } | 'cli' | null;

export interface AuditInput {
  action: string;
  actor: AuditActor;
  targetType?: 'user';
  targetId?: string;
  ip?: string | null;
  userAgent?: string | null;
  details?: Record<string, unknown>;
}

/** Appends one event. Pass the transaction client so the record commits (or not) with the change. */
export async function recordAudit(db: Queryable, e: AuditInput): Promise<void> {
  const actor = e.actor === 'cli' ? { id: null, email: 'cli' } : e.actor ? e.actor : { id: null, email: null };
  await db.query(
    `INSERT INTO audit_events (actor_user_id, actor_email, action, target_type, target_id, ip, user_agent, details)
     VALUES ($1, $2, $3, $4, $5, $6::inet, $7, $8)`,
    [
      actor.id,
      actor.email,
      e.action,
      e.targetType ?? null,
      e.targetId ?? null,
      cleanIp(e.ip),
      e.userAgent?.slice(0, 300) ?? null,
      JSON.stringify(e.details ?? {}),
    ],
  );
}

/** Newest first, paged by id (pass the previous page's `nextCursor` as `before`). */
export async function listAuditEvents(db: Queryable, opts: { before?: string; limit: number }): Promise<AuditEventsResponse> {
  const { rows } = await db.query<{
    id: string;
    occurred_at: Date;
    actor_email: string | null;
    action: string;
    target_type: string | null;
    target_id: string | null;
    target_label: string | null;
    ip: string | null;
    details: Record<string, unknown>;
  }>(
    `SELECT a.id::text, a.occurred_at, a.actor_email, a.action, a.target_type, a.target_id,
            CASE WHEN a.target_type = 'user' THEN t.full_name || ' <' || t.email || '>' END AS target_label,
            host(a.ip) AS ip, a.details
       FROM audit_events a
       LEFT JOIN users t ON a.target_type = 'user' AND t.id::text = a.target_id
      WHERE ($1::bigint IS NULL OR a.id < $1::bigint)
      ORDER BY a.id DESC
      LIMIT $2`,
    [opts.before ?? null, opts.limit + 1],
  );
  const page = rows.slice(0, opts.limit);
  const items: AuditEvent[] = page.map((r) => ({
    id: r.id,
    occurredAt: r.occurred_at.toISOString(),
    actorEmail: r.actor_email,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    targetLabel: r.target_label,
    ip: r.ip,
    details: r.details,
  }));
  return { items, nextCursor: rows.length > opts.limit ? page.at(-1)!.id : null };
}
