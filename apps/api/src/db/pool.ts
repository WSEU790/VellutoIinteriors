import { performance } from 'node:perf_hooks';
import pg from 'pg';
import type { DependencyCheck } from '@velluto/shared';
import type { Logger } from '../lib/logger.js';

export interface PoolOptions {
  connectionString: string;
  max?: number;
  applicationName?: string;
  /** Per-statement limit in ms. Omit for no limit (the migration CLI does this). */
  statementTimeoutMs?: number;
}

/**
 * Creates the PostgreSQL connection pool. One pool per process; repositories
 * receive it rather than creating their own.
 */
export function createPool(opts: PoolOptions, onIdleError: (err: Error) => void): pg.Pool {
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.max ?? 10,
    application_name: opts.applicationName ?? 'velluto-api',
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    ...(opts.statementTimeoutMs ? { statement_timeout: opts.statementTimeoutMs } : {}),
  });
  // An idle client can fail (for example, PostgreSQL restarts). Without this
  // listener the error would crash the process; the pool replaces the client.
  pool.on('error', onIdleError);
  return pool;
}

/** Returns a readiness probe: a timed `SELECT 1` that never throws. */
export function createDatabaseProbe(pool: pg.Pool, logger: Logger, timeoutMs = 2_000): () => Promise<DependencyCheck> {
  return async () => {
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`database probe timed out after ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
      return { status: 'up', latencyMs: Math.round(performance.now() - started) };
    } catch (err) {
      logger.warn({ err }, 'Database health probe failed');
      return { status: 'down', latencyMs: null };
    } finally {
      clearTimeout(timer);
    }
  };
}
