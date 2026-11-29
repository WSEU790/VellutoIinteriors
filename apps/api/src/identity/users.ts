import type { Role, UserStatus, UserSummary } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';

/** A row of `users`, including fields that never leave the server. */
export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  status: UserStatus;
  passwordHash: string | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const COLUMNS = 'id, email, full_name, role, status, password_hash, failed_login_count, locked_until, last_login_at, created_at, updated_at';

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  role: Role;
  status: UserStatus;
  password_hash: string | null;
  failed_login_count: number;
  locked_until: Date | null;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function fromRow(r: UserRow): UserRecord {
  return {
    id: r.id,
    email: r.email,
    fullName: r.full_name,
    role: r.role,
    status: r.status,
    passwordHash: r.password_hash,
    failedLoginCount: r.failed_login_count,
    lockedUntil: r.locked_until,
    lastLoginAt: r.last_login_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function isLocked(user: Pick<UserRecord, 'lockedUntil'>, now = new Date()): boolean {
  return !!user.lockedUntil && user.lockedUntil > now;
}

/** The safe, public shape of a user for API responses. */
export function toSummary(u: UserRecord): UserSummary {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    status: u.status,
    locked: isLocked(u),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

export async function findUserByEmail(db: Queryable, email: string): Promise<UserRecord | null> {
  const { rows } = await db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE email = $1`, [email.trim().toLowerCase()]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export async function findUserById(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<UserRecord | null> {
  const { rows } = await db.query<UserRow>(`SELECT ${COLUMNS} FROM users WHERE id = $1${opts.forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export async function listUsers(db: Queryable): Promise<UserRecord[]> {
  const { rows } = await db.query<UserRow>(
    `SELECT ${COLUMNS} FROM users ORDER BY (status = 'disabled'), lower(full_name), email`,
  );
  return rows.map(fromRow);
}

export async function insertUser(
  db: Queryable,
  input: { email: string; fullName: string; role: Role; createdBy: string | null },
): Promise<UserRecord> {
  const { rows } = await db.query<UserRow>(
    `INSERT INTO users (email, full_name, role, status, created_by) VALUES ($1, $2, $3, 'invited', $4) RETURNING ${COLUMNS}`,
    [input.email.trim().toLowerCase(), input.fullName.trim(), input.role, input.createdBy],
  );
  return fromRow(rows[0]!);
}

export async function updateUser(
  db: Queryable,
  id: string,
  fields: Partial<{ email: string; fullName: string; role: Role; status: UserStatus }>,
): Promise<UserRecord> {
  const sets: string[] = [];
  const values: unknown[] = [id];
  const add = (column: string, value: unknown) => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };
  if (fields.email !== undefined) add('email', fields.email.trim().toLowerCase());
  if (fields.fullName !== undefined) add('full_name', fields.fullName.trim());
  if (fields.role !== undefined) add('role', fields.role);
  if (fields.status !== undefined) add('status', fields.status);
  const { rows } = await db.query<UserRow>(
    `UPDATE users SET ${[...sets, 'updated_at = now()'].join(', ')} WHERE id = $1 RETURNING ${COLUMNS}`,
    values,
  );
  return fromRow(rows[0]!);
}

/**
 * Active owners, row-locked when called inside a transaction, so two
 * concurrent demotions cannot both remove "the last other owner".
 */
export async function lockActiveOwnerIds(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`SELECT id FROM users WHERE role = 'owner' AND status = 'active' ORDER BY id FOR UPDATE`);
  return rows.map((r) => r.id);
}

/** Counts a failed sign-in; locks the account when the limit is reached. */
export async function recordFailedLogin(db: Queryable, id: string, maxAttempts: number, lockMinutes: number): Promise<{ lockedNow: boolean }> {
  const { rows } = await db.query<{ locked_now: boolean }>(
    `UPDATE users
        SET failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
            locked_until       = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
      WHERE id = $1
      RETURNING failed_login_count = 0 AND locked_until > now() AS locked_now`,
    [id, maxAttempts, lockMinutes],
  );
  return { lockedNow: rows[0]?.locked_now ?? false };
}

export async function recordSuccessfulLogin(db: Queryable, id: string, upgradedHash?: string): Promise<void> {
  await db.query(
    `UPDATE users
        SET failed_login_count = 0, locked_until = NULL, last_login_at = now(),
            password_hash = COALESCE($2, password_hash)
      WHERE id = $1`,
    [id, upgradedHash ?? null],
  );
}

/** Sets a new password, activates an invited account and clears any lockout. */
export async function setPassword(db: Queryable, id: string, passwordHash: string): Promise<UserRecord> {
  const { rows } = await db.query<UserRow>(
    `UPDATE users
        SET password_hash = $2, status = 'active', failed_login_count = 0, locked_until = NULL,
            password_changed_at = now(), updated_at = now()
      WHERE id = $1
      RETURNING ${COLUMNS}`,
    [id, passwordHash],
  );
  return fromRow(rows[0]!);
}
