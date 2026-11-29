import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type pg from 'pg';

/**
 * Forward-only SQL migration runner.
 *
 * - Files live in db/migrations and are named NNNN_lowercase_words.sql.
 * - Each file runs once, in version order, inside its own transaction, and is
 *   recorded in `schema_migrations` with a SHA-256 checksum.
 * - Editing an applied file, deleting one, or adding one numbered below the
 *   latest applied version is refused, so every environment has the same history.
 * - A PostgreSQL advisory lock stops concurrent runs (for example, two deploys).
 * - A file whose header contains `-- migrate:no-transaction` runs outside a
 *   transaction (needed for CREATE INDEX CONCURRENTLY). It must hold exactly one
 *   statement.
 */

export const MIGRATION_FILENAME = /^(\d{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;
const NO_TRANSACTION = /^--\s*migrate:no-transaction\s*$/m;
/** Arbitrary constant identifying this application's migration lock. */
export const MIGRATION_LOCK_ID = 741_392_261;

export interface Migration {
  version: string;
  name: string;
  filename: string;
  sql: string;
  checksum: string;
  useTransaction: boolean;
}

export interface AppliedMigration {
  version: string;
  name: string;
  checksum: string;
  appliedAt: Date;
  executionMs: number;
}

export interface MigrationStatus {
  applied: AppliedMigration[];
  pending: Migration[];
  /** Integrity problems. When non-empty, `migrate()` refuses to run. */
  problems: string[];
}

export interface MigrateResult {
  applied: (Migration & { executionMs: number })[];
  previouslyApplied: number;
}

export class MigrationError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

/** Normalises line endings and BOMs so a Windows checkout yields the same checksum. */
export function normalizeSql(sql: string): string {
  return sql.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

export function checksumOf(sql: string): string {
  return createHash('sha256').update(normalizeSql(sql)).digest('hex');
}

export async function loadMigrations(dir: string): Promise<Migration[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    throw new MigrationError(`Migrations directory not found: ${dir}`);
  }
  const seen = new Map<string, string>();
  const migrations: Migration[] = [];
  for (const filename of entries.filter((f) => f.toLowerCase().endsWith('.sql')).sort()) {
    const match = MIGRATION_FILENAME.exec(filename);
    if (!match) {
      throw new MigrationError(`Invalid migration filename "${filename}". Use NNNN_lowercase_words.sql, for example 0002_create_customers.sql.`);
    }
    const [, version, name] = match as unknown as [string, string, string];
    const clash = seen.get(version);
    if (clash) throw new MigrationError(`Two migrations share version ${version}: ${clash} and ${filename}. Renumber one of them.`);
    seen.set(version, filename);

    const sql = normalizeSql(await readFile(path.join(dir, filename), 'utf8'));
    if (!sql.replace(/--.*$/gm, '').trim()) throw new MigrationError(`Migration ${filename} contains no SQL.`);
    migrations.push({ version, name, filename, sql, checksum: checksumOf(sql), useTransaction: !NO_TRANSACTION.test(sql) });
  }
  return migrations;
}

async function readApplied(client: pg.ClientBase): Promise<AppliedMigration[]> {
  const exists = await client.query<{ t: string | null }>(`SELECT to_regclass('schema_migrations') AS t`);
  if (!exists.rows[0]?.t) return [];
  const { rows } = await client.query<{ version: string; name: string; checksum: string; applied_at: Date; execution_ms: number }>(
    'SELECT version, name, checksum, applied_at, execution_ms FROM schema_migrations ORDER BY version',
  );
  return rows.map((r) => ({ version: r.version, name: r.name, checksum: r.checksum, appliedAt: r.applied_at, executionMs: r.execution_ms }));
}

/** Compares files on disk with the applied history. Pure; exported for tests. */
export function plan(files: Migration[], applied: AppliedMigration[]): Pick<MigrationStatus, 'pending' | 'problems'> {
  const problems: string[] = [];
  const byVersion = new Map(files.map((f) => [f.version, f]));
  for (const a of applied) {
    const file = byVersion.get(a.version);
    if (!file) {
      problems.push(`${a.version}_${a.name}.sql is recorded as applied but the file is missing. Is this an older checkout of the code?`);
    } else if (file.checksum !== a.checksum) {
      problems.push(`${file.filename} was edited after it was applied (checksum mismatch). Restore the original and put the change in a new migration.`);
    }
  }
  const appliedVersions = new Set(applied.map((a) => a.version));
  const pending = files.filter((f) => !appliedVersions.has(f.version));
  const latest = applied.at(-1)?.version;
  for (const p of pending) {
    if (latest && p.version < latest) problems.push(`${p.filename} is numbered below the latest applied migration (${latest}). Renumber it above ${latest}.`);
  }
  return { pending, problems };
}

export async function getMigrationStatus(pool: pg.Pool, dir: string): Promise<MigrationStatus> {
  const files = await loadMigrations(dir);
  const client = await pool.connect();
  try {
    const applied = await readApplied(client);
    return { applied, ...plan(files, applied) };
  } finally {
    client.release();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function acquireLock(client: pg.ClientBase, timeoutMs: number, log: (msg: string) => void) {
  const deadline = Date.now() + timeoutMs;
  let announced = false;
  for (;;) {
    const { rows } = await client.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [MIGRATION_LOCK_ID]);
    if (rows[0]?.ok) return;
    if (Date.now() >= deadline) {
      throw new MigrationError(`Another migration run still holds the lock after ${Math.round(timeoutMs / 1000)} s. Try again when it finishes.`);
    }
    if (!announced) {
      log('Waiting for another migration run to finish…');
      announced = true;
    }
    await sleep(250);
  }
}

export interface MigrateOptions {
  log?: (message: string) => void;
  /** How long to wait for another run's lock before giving up. */
  lockTimeoutMs?: number;
}

/** Applies all pending migrations. Safe to run repeatedly and concurrently. */
export async function migrate(pool: pg.Pool, dir: string, opts: MigrateOptions = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => {});
  const files = await loadMigrations(dir);
  const client = await pool.connect();
  let locked = false;
  let broken = false;
  try {
    await acquireLock(client, opts.lockTimeoutMs ?? 60_000, log);
    locked = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version       text        PRIMARY KEY,
        name          text        NOT NULL,
        checksum      char(64)    NOT NULL,
        applied_at    timestamptz NOT NULL DEFAULT now(),
        execution_ms  integer     NOT NULL
      )`);
    const applied = await readApplied(client);
    const { pending, problems } = plan(files, applied);
    if (problems.length) throw new MigrationError(`Refusing to migrate:\n  - ${problems.join('\n  - ')}`);

    const done: MigrateResult['applied'] = [];
    for (const m of pending) {
      const started = performance.now();
      try {
        if (m.useTransaction) await client.query('BEGIN');
        await client.query(m.sql);
        const executionMs = Math.round(performance.now() - started);
        await client.query('INSERT INTO schema_migrations (version, name, checksum, execution_ms) VALUES ($1, $2, $3, $4)', [
          m.version,
          m.name,
          m.checksum,
          executionMs,
        ]);
        if (m.useTransaction) await client.query('COMMIT');
        done.push({ ...m, executionMs });
        log(`Applied ${m.filename} (${executionMs} ms)`);
      } catch (err) {
        if (m.useTransaction) {
          await client.query('ROLLBACK').catch(() => {
            broken = true;
          });
        }
        const reason = err instanceof Error ? err.message : String(err);
        const outcome = m.useTransaction ? 'failed and was rolled back' : 'failed (it ran without a transaction, so check what it changed)';
        throw new MigrationError(`Migration ${m.filename} ${outcome}: ${reason}`, { cause: err });
      }
    }
    return { applied: done, previouslyApplied: applied.length };
  } finally {
    if (locked) {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {
        broken = true;
      });
    }
    client.release(broken || undefined);
  }
}

/** Creates the next numbered migration file from a template. Returns its path. */
export async function createMigrationFile(dir: string, rawName: string): Promise<string> {
  const name = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!name) throw new MigrationError('Give the migration a descriptive name, for example: npm run db:new -- create_customers');
  const files = await loadMigrations(dir);
  const next = String(Number(files.at(-1)?.version ?? '0') + 1).padStart(4, '0');
  if (next.length > 4) throw new MigrationError('Migration numbers are exhausted (9999).');
  const filename = `${next}_${name}.sql`;
  const target = path.join(dir, filename);
  await writeFile(
    target,
    `-- ${filename}
-- Purpose: <describe the change in one sentence>
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

`,
    { flag: 'wx' },
  );
  return target;
}
