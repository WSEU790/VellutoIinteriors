import pg from 'pg';

/** Anything that can run a query: the pool, or a client inside a transaction. */
export type Queryable = pg.Pool | pg.PoolClient;

/**
 * Runs independent reads and returns their results in order, like
 * `Promise.all`. On the pool they run concurrently, each on its own
 * connection. A single client (inside a transaction) runs one query at a
 * time, and pg deprecates overlapping `client.query()` calls (pg 9 removes
 * them), so there they run one after another. Use `Promise.all` directly
 * only where the argument is always the pool.
 */
export async function queryAll<T extends readonly (() => Promise<unknown>)[] | []>(
  db: Queryable,
  tasks: T,
): Promise<{ -readonly [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never }> {
  type Results = { -readonly [K in keyof T]: T[K] extends () => Promise<infer R> ? R : never };
  if (db instanceof pg.Pool) return (await Promise.all(tasks.map((task) => task()))) as Results;
  const results: unknown[] = [];
  for (const task of tasks) results.push(await task());
  return results as Results;
}

/**
 * Runs `fn` inside a transaction on one pooled connection, committing on
 * success and rolling back if it throws.
 */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw err;
  } finally {
    client.release(broken || undefined);
  }
}
