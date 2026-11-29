import { isIP } from 'node:net';
import type { Role } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';

export interface SessionRecord {
  /** SHA-256 of the cookie token. */
  id: string;
  userId: string;
  lastSeenAt: Date;
  absoluteExpiresAt: Date;
}

export interface ActiveSession {
  session: SessionRecord;
  user: { id: string; email: string; fullName: string; role: Role };
}

/** Only well-formed IPs reach the `inet` column. */
export function cleanIp(ip: string | undefined | null): string | null {
  return ip && isIP(ip) ? ip : null;
}

export async function insertSession(
  db: Queryable,
  input: { tokenHash: string; userId: string; idleHours: number; maxDays: number; ip: string | null; userAgent: string | null },
): Promise<SessionRecord> {
  const { rows } = await db.query<{ id: string; user_id: string; last_seen_at: Date; absolute_expires_at: Date }>(
    `INSERT INTO sessions (id, user_id, idle_expires_at, absolute_expires_at, ip, user_agent)
     VALUES ($1, $2,
             LEAST(now() + make_interval(hours => $3), now() + make_interval(days => $4)),
             now() + make_interval(days => $4),
             $5::inet, $6)
     RETURNING id, user_id, last_seen_at, absolute_expires_at`,
    [input.tokenHash, input.userId, input.idleHours, input.maxDays, cleanIp(input.ip), input.userAgent?.slice(0, 300) ?? null],
  );
  const r = rows[0]!;
  return { id: r.id, userId: r.user_id, lastSeenAt: r.last_seen_at, absoluteExpiresAt: r.absolute_expires_at };
}

/**
 * The session and its user, if the session is unexpired and the user is
 * active. Reading the user on every request makes role changes and
 * disabling take effect immediately.
 */
export async function findActiveSession(db: Queryable, tokenHash: string): Promise<ActiveSession | null> {
  const { rows } = await db.query<{
    id: string;
    user_id: string;
    last_seen_at: Date;
    absolute_expires_at: Date;
    email: string;
    full_name: string;
    role: Role;
  }>(
    `SELECT s.id, s.user_id, s.last_seen_at, s.absolute_expires_at, u.email, u.full_name, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.idle_expires_at > now() AND s.absolute_expires_at > now() AND u.status = 'active'`,
    [tokenHash],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    session: { id: r.id, userId: r.user_id, lastSeenAt: r.last_seen_at, absoluteExpiresAt: r.absolute_expires_at },
    user: { id: r.user_id, email: r.email, fullName: r.full_name, role: r.role },
  };
}

/** Extends the idle window (never beyond the absolute expiry). */
export async function touchSession(db: Queryable, id: string, idleHours: number): Promise<void> {
  await db.query(
    `UPDATE sessions SET last_seen_at = now(),
            idle_expires_at = LEAST(now() + make_interval(hours => $2), absolute_expires_at)
      WHERE id = $1`,
    [id, idleHours],
  );
}

export async function deleteSession(db: Queryable, id: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE id = $1', [id]);
}

/** Ends all of a user's sessions, optionally keeping one (the caller's own). */
export async function deleteUserSessions(db: Queryable, userId: string, exceptId?: string): Promise<number> {
  const { rowCount } = await db.query('DELETE FROM sessions WHERE user_id = $1 AND id IS DISTINCT FROM $2', [userId, exceptId ?? null]);
  return rowCount ?? 0;
}

export async function purgeExpiredSessions(db: Queryable): Promise<number> {
  const { rowCount } = await db.query('DELETE FROM sessions WHERE idle_expires_at <= now() OR absolute_expires_at <= now()');
  return rowCount ?? 0;
}
