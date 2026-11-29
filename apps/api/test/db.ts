import { randomBytes } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';
import { migrate } from '../src/db/migrator.js';
import { projectRoot } from '../src/lib/paths.js';

/**
 * Real-PostgreSQL integration testing. Each call creates a throwaway schema,
 * applies the repository's migrations to it, and drops it on cleanup, so
 * tests never touch application data and can share one database.
 * Requires TEST_DATABASE_URL (root .env or environment).
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export interface TestDatabase {
  pool: pg.Pool;
  schema: string;
  /** Run SQL directly, e.g. to simulate the passage of time. */
  sql: <T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: unknown[]) => Promise<T[]>;
  cleanup: () => Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set');
  const schema = `it_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 6, options: `-c search_path=${schema}` });
  await migrate(pool, path.join(projectRoot(), 'db', 'migrations'));
  return {
    pool,
    schema,
    sql: async (text, values) => (await pool.query(text, values)).rows,
    cleanup: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
