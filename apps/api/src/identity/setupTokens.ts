import type { SetupPurpose, UserStatus } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';

export interface UsableSetupToken {
  id: string;
  userId: string;
  purpose: SetupPurpose;
  expiresAt: Date;
  email: string;
  fullName: string;
  userStatus: UserStatus;
}

/**
 * Issues a new single-use token for the user, cancelling any earlier unused
 * one, so only the most recent link works.
 */
export async function replaceSetupToken(
  db: Queryable,
  input: { userId: string; purpose: SetupPurpose; tokenHash: string; ttlHours: number; createdBy: string | null },
): Promise<{ expiresAt: Date }> {
  await db.query('DELETE FROM user_tokens WHERE user_id = $1 AND used_at IS NULL', [input.userId]);
  const { rows } = await db.query<{ expires_at: Date }>(
    `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at, created_by)
     VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)
     RETURNING expires_at`,
    [input.userId, input.purpose, input.tokenHash, input.ttlHours, input.createdBy],
  );
  return { expiresAt: rows[0]!.expires_at };
}

/** An unused, unexpired token whose account is not disabled. */
export async function findUsableToken(db: Queryable, tokenHash: string, opts: { forUpdate?: boolean } = {}): Promise<UsableSetupToken | null> {
  const { rows } = await db.query<{
    id: string;
    user_id: string;
    purpose: SetupPurpose;
    expires_at: Date;
    email: string;
    full_name: string;
    status: UserStatus;
  }>(
    `SELECT t.id, t.user_id, t.purpose, t.expires_at, u.email, u.full_name, u.status
       FROM user_tokens t JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now() AND u.status <> 'disabled'
      ${opts.forUpdate ? 'FOR UPDATE OF t' : ''}`,
    [tokenHash],
  );
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, userId: r.user_id, purpose: r.purpose, expiresAt: r.expires_at, email: r.email, fullName: r.full_name, userStatus: r.status };
}

export async function markTokenUsed(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE user_tokens SET used_at = now() WHERE id = $1', [id]);
}

/** Removes expired unused tokens and used tokens older than 30 days. */
export async function purgeStaleTokens(db: Queryable): Promise<number> {
  const { rowCount } = await db.query(
    `DELETE FROM user_tokens WHERE (used_at IS NULL AND expires_at <= now()) OR used_at <= now() - interval '30 days'`,
  );
  return rowCount ?? 0;
}
