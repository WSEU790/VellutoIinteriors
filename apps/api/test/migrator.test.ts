import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MigrationError,
  checksumOf,
  createMigrationFile,
  getMigrationStatus,
  loadMigrations,
  migrate,
  plan,
  type AppliedMigration,
} from '../src/db/migrator.js';
import { projectRoot } from '../src/lib/paths.js';

const REPO_MIGRATIONS = path.join(projectRoot(), 'db', 'migrations');

async function tempDir(files: Record<string, string> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'velluto-migrations-'));
  for (const [name, sql] of Object.entries(files)) await writeFile(path.join(dir, name), sql);
  return dir;
}

describe('loading migration files', () => {
  it('loads files in version order and reads the no-transaction directive', async () => {
    const dir = await tempDir({
      '0002_add_index.sql': '-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY i ON t (a);',
      '0001_create_t.sql': 'CREATE TABLE t (a int);',
      'README.md': 'ignored: not SQL',
    });
    const migrations = await loadMigrations(dir);
    expect(migrations.map((m) => [m.version, m.name, m.useTransaction])).toEqual([
      ['0001', 'create_t', true],
      ['0002', 'add_index', false],
    ]);
    await rm(dir, { recursive: true });
  });

  it('gives CRLF (Windows) and LF checkouts the same checksum', () => {
    expect(checksumOf('CREATE TABLE t (a int);\r\nSELECT 1;\r\n')).toBe(checksumOf('CREATE TABLE t (a int);\nSELECT 1;\n'));
    expect(checksumOf('﻿SELECT 1;')).toBe(checksumOf('SELECT 1;'));
  });

  it.each([
    [{ '1_bad.sql': 'SELECT 1;' }, /Invalid migration filename/],
    [{ '0001_Bad-Name.sql': 'SELECT 1;' }, /Invalid migration filename/],
    [{ '0001_a.sql': 'SELECT 1;', '0001_b.sql': 'SELECT 1;' }, /share version 0001/],
    [{ '0001_empty.sql': '-- only a comment\n' }, /contains no SQL/],
  ])('rejects invalid migration sets (%#)', async (files, message) => {
    const dir = await tempDir(files);
    await expect(loadMigrations(dir)).rejects.toThrow(message);
    await rm(dir, { recursive: true });
  });

  it('reports a missing directory clearly', async () => {
    await expect(loadMigrations(path.join(tmpdir(), 'no-such-dir-velluto'))).rejects.toThrow(/Migrations directory not found/);
  });

  it('accepts the repository migrations, starting with the leads baseline', async () => {
    const migrations = await loadMigrations(REPO_MIGRATIONS);
    expect(migrations[0]).toMatchObject({ version: '0001', name: 'baseline_leads', useTransaction: true });
  });
});

describe('planning', () => {
  const file = (version: string, sql = `SELECT ${version};`) => ({
    version,
    name: `m${version}`,
    filename: `${version}_m${version}.sql`,
    sql,
    checksum: checksumOf(sql),
    useTransaction: true,
  });
  const applied = (version: string, sql = `SELECT ${version};`): AppliedMigration => ({
    version,
    name: `m${version}`,
    checksum: checksumOf(sql),
    appliedAt: new Date(),
    executionMs: 1,
  });

  it('lists unapplied files as pending', () => {
    expect(plan([file('0001'), file('0002')], [applied('0001')])).toEqual({ pending: [file('0002')], problems: [] });
  });

  it('flags edited, missing and out-of-order migrations', () => {
    const result = plan([file('0001', 'SELECT 1; -- edited'), file('0002'), file('0004')], [applied('0001'), applied('0003'), applied('0004')]);
    expect(result.problems).toHaveLength(3);
    expect(result.problems.join('\n')).toMatch(/0001_m0001\.sql was edited/);
    expect(result.problems.join('\n')).toMatch(/0003_m0003\.sql is recorded as applied but the file is missing/);
    expect(result.problems.join('\n')).toMatch(/0002_m0002\.sql is numbered below the latest applied migration \(0004\)/);
  });
});

describe('creating migration files', () => {
  it('numbers the next file and slugifies the name', async () => {
    const dir = await tempDir({ '0001_first.sql': 'SELECT 1;', '0007_seventh.sql': 'SELECT 7;' });
    const created = await createMigrationFile(dir, 'Create Customers & Properties');
    expect(path.basename(created)).toBe('0008_create_customers_properties.sql');
    expect(await readFile(created, 'utf8')).toMatch(/Record the change in db\/SCHEMA_CHANGELOG\.md/);
    // The template alone has no SQL, so it cannot be applied by accident.
    await expect(loadMigrations(dir)).rejects.toThrow(/contains no SQL/);
    await rm(dir, { recursive: true });
  });

  it('requires a name', async () => {
    const dir = await tempDir();
    await expect(createMigrationFile(dir, '  !!  ')).rejects.toBeInstanceOf(MigrationError);
    expect(await readdir(dir)).toEqual([]);
    await rm(dir, { recursive: true });
  });
});

// ---------------------------------------------------------------------------
// Integration tests against a real PostgreSQL. Each test runs in a throwaway
// schema, so they never touch application data and can share one database.
// Set TEST_DATABASE_URL (in the root .env or the environment) to enable them.
// ---------------------------------------------------------------------------
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (!TEST_DATABASE_URL) console.warn('[migrator.test] TEST_DATABASE_URL is not set: skipping PostgreSQL integration tests.');

describe.skipIf(!TEST_DATABASE_URL)('migrating a real PostgreSQL database', () => {
  let schema: string;
  let admin: pg.Pool;
  const pools: pg.Pool[] = [];
  const dirs: string[] = [];

  const poolFor = () => {
    const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 2, options: `-c search_path=${schema}` });
    pools.push(pool);
    return pool;
  };
  const fixtures = async (files: Record<string, string>) => {
    const dir = await tempDir(files);
    dirs.push(dir);
    return dir;
  };
  const tables = async () =>
    (await admin.query<{ t: string }>('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1', [schema])).rows.map(
      (r) => r.t,
    );

  beforeEach(async () => {
    schema = `mig_test_${randomBytes(6).toString('hex')}`;
    admin = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
    await admin.query(`CREATE SCHEMA ${schema}`);
  });

  afterEach(async () => {
    await Promise.all(pools.splice(0).map((p) => p.end()));
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  it('applies the repository migrations to an empty database, then is a no-op', async () => {
    const pool = poolFor();
    const first = await migrate(pool, REPO_MIGRATIONS);
    expect(first.applied.map((m) => m.filename)).toContain('0001_baseline_leads.sql');
    expect(await tables()).toEqual(expect.arrayContaining(['leads', 'schema_migrations']));

    const second = await migrate(pool, REPO_MIGRATIONS);
    expect(second.applied).toEqual([]);
    expect(second.previouslyApplied).toBe(first.applied.length);

    const status = await getMigrationStatus(pool, REPO_MIGRATIONS);
    expect(status.pending).toEqual([]);
    expect(status.problems).toEqual([]);
    expect(status.applied[0]).toMatchObject({ version: '0001', name: 'baseline_leads' });
  });

  it('adopts a database created by the old db/schema.sql without touching its data', async () => {
    const pool = poolFor();
    // Simulate a production database set up before migrations existed.
    const baseline = await readFile(path.join(REPO_MIGRATIONS, '0001_baseline_leads.sql'), 'utf8');
    await pool.query(baseline);
    await pool.query(
      `INSERT INTO leads (id, name, email, phone, location, renovation_type, budget, timeline, description, consent_at)
       VALUES (gen_random_uuid(), 'Existing Lead', 'a@example.com', '5615550100', 'Boca Raton', 'Kitchen', '$50k', 'Soon', 'Kept', now())`,
    );

    const result = await migrate(pool, REPO_MIGRATIONS);
    expect(result.applied[0]?.filename).toBe('0001_baseline_leads.sql');
    const { rows } = await pool.query('SELECT name FROM leads');
    expect(rows).toEqual([{ name: 'Existing Lead' }]);
  });

  it('upgrades a Milestone 2 database with legacy leads through 0003 without losing data', async () => {
    const pool = poolFor();
    // Bring the database to the Milestone 2 schema only.
    const m2 = await fixtures({});
    for (const f of ['0001_baseline_leads.sql', '0002_identity_access.sql']) {
      await writeFile(path.join(m2, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m2);
    await pool.query(`
      INSERT INTO leads (id, created_at, status, name, email, phone, location, renovation_type, budget, timeline, description, consent_at, estimate_amount, notes)
      VALUES
        ('11111111-1111-4111-8111-111111111111', now() - interval '10 days', 'estimate_sent', 'Ana Lopez', 'ana@example.com', '(561) 555-0101',
         'Boca Raton', 'Kitchen', '$50k', 'Soon', 'Full kitchen', now(), 84500.50,
         '[{"at":"2026-11-20T15:00:00Z","text":"Called, site visit booked"},{"at":"2026-11-22T10:30:00Z","text":"Estimate emailed"},{"at":"2026-11-23T10:30:00Z","text":"  "}]'),
        ('22222222-2222-4222-8222-222222222222', now() - interval '3 days', 'lost', 'Ben Ortiz', 'ben@example.com', '954-555-0102',
         'Fort Lauderdale', 'Bath', '$20k', 'Now', 'Bath', now(), NULL, '[]')`);

    // The real repository migrations bring it the rest of the way.
    const result = await migrate(pool, REPO_MIGRATIONS);
    expect(result.applied.map((m) => m.version)).toContain('0003');

    const { rows: leads } = await pool.query(
      `SELECT l.name, s.key AS source, l.estimated_value_cents::int AS cents, l.lost_reason, l.phone_digits
         FROM leads l JOIN lead_sources s ON s.id = l.source_id ORDER BY l.name`,
    );
    expect(leads).toEqual([
      { name: 'Ana Lopez', source: 'website', cents: 8450050, lost_reason: null, phone_digits: '5615550101' },
      { name: 'Ben Ortiz', source: 'website', cents: null, lost_reason: 'other', phone_digits: '9545550102' },
    ]);
    const { rows: timeline } = await pool.query(
      `SELECT kind, body, occurred_at FROM lead_activities WHERE lead_id = '11111111-1111-4111-8111-111111111111' ORDER BY occurred_at`,
    );
    expect(timeline.map((a) => [a.kind, a.body])).toEqual([
      ['created', null],
      ['note', 'Called, site visit booked'],
      ['note', 'Estimate emailed'],
    ]);
    expect(timeline[1].occurred_at.toISOString()).toBe('2026-11-20T15:00:00.000Z');
    const { rows: cols } = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'leads' AND column_name IN ('notes', 'source', 'estimate_amount')`,
      [schema],
    );
    expect(cols).toEqual([]);
  });

  it('upgrades a Milestone 3 database with leads through 0004, keeping leads and allowing conversion entries', async () => {
    const pool = poolFor();
    const m3 = await fixtures({});
    for (const f of ['0001_baseline_leads.sql', '0002_identity_access.sql', '0003_leads_and_sources.sql']) {
      await writeFile(path.join(m3, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m3);
    await pool.query(`
      INSERT INTO leads (id, name, email, source_id, status)
      VALUES ('11111111-1111-4111-8111-111111111111', 'Ana Lopez', 'ana@example.com', (SELECT id FROM lead_sources WHERE key = 'referral'), 'won')`);
    await pool.query(`INSERT INTO lead_activities (lead_id, kind) VALUES ('11111111-1111-4111-8111-111111111111', 'created')`);
    await expect(pool.query(`INSERT INTO lead_activities (lead_id, kind) VALUES ('11111111-1111-4111-8111-111111111111', 'converted')`)).rejects.toThrow(
      /lead_activities_kind_check/,
    );

    await migrate(pool, REPO_MIGRATIONS);
    const { rows } = await pool.query(`SELECT name, status, customer_id FROM leads`);
    expect(rows).toEqual([{ name: 'Ana Lopez', status: 'won', customer_id: null }]);
    await pool.query(`INSERT INTO lead_activities (lead_id, kind) VALUES ('11111111-1111-4111-8111-111111111111', 'converted')`);
    const { rows: customer } = await pool.query(`INSERT INTO customers (name, email) VALUES ('Ana Lopez', 'ana@example.com') RETURNING number`);
    expect(customer[0].number).toBe(1001);
  });

  it('upgrades a Milestone 4 database with a converted lead through 0005, seeding stages and keeping data', async () => {
    const pool = poolFor();
    const m4 = await fixtures({});
    for (const f of ['0001_baseline_leads.sql', '0002_identity_access.sql', '0003_leads_and_sources.sql', '0004_customers.sql']) {
      await writeFile(path.join(m4, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m4);
    const { rows: [customer] } = await pool.query(`INSERT INTO customers (name, email) VALUES ('Ana Lopez', 'ana@example.com') RETURNING id`);
    await pool.query(
      `INSERT INTO leads (id, name, email, source_id, status, customer_id)
       VALUES ('11111111-1111-4111-8111-111111111111', 'Ana Lopez', 'ana@example.com', (SELECT id FROM lead_sources WHERE key = 'referral'), 'won', $1)`,
      [customer.id],
    );

    await migrate(pool, REPO_MIGRATIONS);
    const { rows: leads } = await pool.query(`SELECT name, status, customer_id FROM leads`);
    expect(leads).toEqual([{ name: 'Ana Lopez', status: 'won', customer_id: customer.id }]);
    const { rows: stages } = await pool.query(`SELECT name, probability FROM pipeline_stages WHERE active ORDER BY position`);
    expect(stages.map((s) => `${s.name} ${s.probability}`)).toEqual(['Qualified 10', 'Consultation 25', 'Design & measure 40', 'Estimate sent 60', 'Negotiation 80']);

    // The outcome rules hold: a lost opportunity needs a reason, an open one has no close time.
    const insert = (extra: string) =>
      pool.query(
        `INSERT INTO opportunities (customer_id, title, stage_id, status, lost_reason, closed_at)
         VALUES ($1, 'Kitchen', (SELECT id FROM pipeline_stages ORDER BY position LIMIT 1), ${extra})`,
        [customer.id],
      );
    await expect(insert(`'lost', NULL, now()`)).rejects.toThrow(/opportunities_lost_reason/);
    await expect(insert(`'open', NULL, now()`)).rejects.toThrow(/opportunities_closed_at/);
    await insert(`'lost', 'price', now()`);
    await expect(pool.query(`INSERT INTO pipeline_stages (name, position, probability) VALUES (' qualified', 60, 10)`)).rejects.toThrow(/pipeline_stages_active_name/);
  });

  it('rolls back a failing migration completely and keeps earlier ones', async () => {
    const pool = poolFor();
    const dir = await fixtures({
      '0001_create_a.sql': 'CREATE TABLE a (id int);',
      '0002_broken.sql': 'CREATE TABLE b (id int);\nINSERT INTO b VALUES (1);\nSELECT * FROM table_that_does_not_exist;',
    });
    await expect(migrate(pool, dir)).rejects.toThrow(/0002_broken\.sql failed and was rolled back: .*table_that_does_not_exist/);
    expect(await tables()).toEqual(['a', 'schema_migrations']);
    expect((await getMigrationStatus(pool, dir)).pending.map((m) => m.version)).toEqual(['0002']);
  });

  it('refuses to run when an applied migration was edited', async () => {
    const pool = poolFor();
    const dir = await fixtures({ '0001_create_a.sql': 'CREATE TABLE a (id int);' });
    await migrate(pool, dir);
    await writeFile(path.join(dir, '0001_create_a.sql'), 'CREATE TABLE a (id bigint);');
    await writeFile(path.join(dir, '0002_create_b.sql'), 'CREATE TABLE b (id int);');

    await expect(migrate(pool, dir)).rejects.toThrow(/Refusing to migrate:[\s\S]*0001_create_a\.sql was edited/);
    expect(await tables()).not.toContain('b');
    expect((await getMigrationStatus(pool, dir)).problems).toHaveLength(1);
  });

  it('runs no-transaction migrations (CREATE INDEX CONCURRENTLY)', async () => {
    const pool = poolFor();
    const dir = await fixtures({
      '0001_create_a.sql': 'CREATE TABLE a (id int);',
      '0002_index_a.sql': '-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY a_id_idx ON a (id);',
    });
    const result = await migrate(pool, dir);
    expect(result.applied.map((m) => m.version)).toEqual(['0001', '0002']);
    const { rows } = await admin.query('SELECT indexname FROM pg_indexes WHERE schemaname = $1', [schema]);
    expect(rows).toContainEqual({ indexname: 'a_id_idx' });
  });

  it('serialises concurrent runs so each migration is applied exactly once', async () => {
    const dir = await fixtures({
      '0001_create_a.sql': 'CREATE TABLE a (id int);',
      '0002_slow.sql': 'SELECT pg_sleep(0.3);\nCREATE TABLE b (id int);',
    });
    const results = await Promise.all([migrate(poolFor(), dir), migrate(poolFor(), dir)]);
    expect(results.map((r) => r.applied.length).sort()).toEqual([0, 2]);
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM ${schema}.schema_migrations`);
    expect(rows[0].n).toBe(2);
  });
});
