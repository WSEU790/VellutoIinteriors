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
        ('11111111-1111-4111-8111-111111111111', '2026-11-10T09:00:00Z', 'estimate_sent', 'Ana Lopez', 'ana@example.com', '(561) 555-0101',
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

  it('upgrades a Milestone 5 database through 0006 and freezes issued estimate versions in the database itself', async () => {
    const pool = poolFor();
    const m5 = await fixtures({});
    for (const f of ['0001_baseline_leads.sql', '0002_identity_access.sql', '0003_leads_and_sources.sql', '0004_customers.sql', '0005_pipeline.sql']) {
      await writeFile(path.join(m5, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m5);
    const { rows: [c] } = await pool.query(`INSERT INTO customers (name, email) VALUES ('Ana Lopez', 'ana@example.com') RETURNING id`);
    const { rows: [o] } = await pool.query(`INSERT INTO opportunities (customer_id, title, stage_id) VALUES ($1, 'Kitchen', (SELECT id FROM pipeline_stages ORDER BY position LIMIT 1)) RETURNING id`, [c.id]);
    await pool.query(`INSERT INTO opportunity_activities (opportunity_id, kind) VALUES ($1, 'created')`, [o.id]);
    await expect(pool.query(`INSERT INTO opportunity_activities (opportunity_id, kind) VALUES ($1, 'estimate_issued')`, [o.id])).rejects.toThrow(/kind_check/);

    await migrate(pool, REPO_MIGRATIONS);
    expect((await pool.query(`SELECT count(*)::int AS n FROM opportunity_activities`)).rows[0].n).toBe(1);
    await pool.query(`INSERT INTO opportunity_activities (opportunity_id, kind) VALUES ($1, 'estimate_issued')`, [o.id]);
    const { rows: [settings] } = await pool.query(`SELECT business_name, default_tax_rate_bp, default_payment_schedule FROM estimate_settings`);
    expect(settings).toMatchObject({ business_name: 'Velluto Interiors LLC', default_tax_rate_bp: 0 });
    expect(settings.default_payment_schedule.map((p: { kind: string }) => p.kind)).toEqual(['deposit', 'progress', 'final']);

    // A draft version with one line, then issued.
    const { rows: [e] } = await pool.query(`INSERT INTO estimates (opportunity_id, customer_id, title) VALUES ($1, $2, 'Kitchen') RETURNING id, number`, [o.id, c.id]);
    expect(e.number).toBe(1001);
    const { rows: [v] } = await pool.query(`INSERT INTO estimate_versions (estimate_id, version, title) VALUES ($1, 1, 'Kitchen') RETURNING id`, [e.id]);
    const { rows: [s] } = await pool.query(`INSERT INTO estimate_sections (version_id, position, kind, title) VALUES ($1, 0, 'included', 'Cabinetry') RETURNING id`, [v.id]);
    await pool.query(`INSERT INTO estimate_items (version_id, section_id, position, kind, name, quantity, unit, unit_price_cents) VALUES ($1, $2, 0, 'custom', 'Cabinets', 1, 'lot', 2000000)`, [v.id, s.id]);
    await expect(pool.query(`INSERT INTO estimate_versions (estimate_id, version, title) VALUES ($1, 2, 'Second draft')`, [e.id])).rejects.toThrow(/one_draft/);
    await expect(pool.query(`UPDATE estimate_versions SET status = 'accepted' WHERE id = $1`, [v.id])).rejects.toThrow(/can only be issued/);
    await pool.query(
      `UPDATE estimate_versions SET status = 'issued', issued_at = now(), valid_until = current_date + 30,
              subtotal_cents = 2000000, discount_cents = 0, tax_cents = 0, total_cents = 2000000, snapshot = '{}' WHERE id = $1`,
      [v.id],
    );

    // Frozen: content, lines and deletion are refused; only lifecycle status changes pass.
    await expect(pool.query(`UPDATE estimate_versions SET total_cents = 1 WHERE id = $1`, [v.id])).rejects.toThrow(/was issued and cannot be changed/);
    await expect(pool.query(`UPDATE estimate_items SET unit_price_cents = 1 WHERE version_id = $1`, [v.id])).rejects.toThrow(/cannot be changed/);
    await expect(pool.query(`INSERT INTO estimate_items (version_id, section_id, position, kind, name, quantity, unit, unit_price_cents) VALUES ($1, $2, 1, 'custom', 'Extra', 1, 'each', 5)`, [v.id, s.id])).rejects.toThrow(/only be added to a draft/);
    await expect(pool.query(`DELETE FROM estimate_sections WHERE version_id = $1`, [v.id])).rejects.toThrow(/cannot be changed/);
    await expect(pool.query(`DELETE FROM estimate_versions WHERE id = $1`, [v.id])).rejects.toThrow(/cannot be deleted/);
    await expect(pool.query(`UPDATE estimate_versions SET status = 'draft', issued_at = NULL WHERE id = $1`, [v.id])).rejects.toThrow(/cannot be changed|cannot go from/);
    await pool.query(`UPDATE estimate_versions SET status = 'superseded', superseded_at = now() WHERE id = $1`, [v.id]);
    await expect(pool.query(`UPDATE estimate_versions SET status = 'accepted', superseded_at = NULL WHERE id = $1`, [v.id])).rejects.toThrow(/cannot go from superseded to accepted/);

    // A revision draft can be discarded, children and all.
    const { rows: [v2] } = await pool.query(`INSERT INTO estimate_versions (estimate_id, version, title) VALUES ($1, 2, 'Revision') RETURNING id`, [e.id]);
    const { rows: [s2] } = await pool.query(`INSERT INTO estimate_sections (version_id, position, kind, title) VALUES ($1, 0, 'included', 'Cabinetry') RETURNING id`, [v2.id]);
    await pool.query(`INSERT INTO estimate_items (version_id, section_id, position, kind, name, quantity, unit, unit_price_cents) VALUES ($1, $2, 0, 'custom', 'Cabinets', 1, 'lot', 2100000)`, [v2.id, s2.id]);
    await pool.query(`DELETE FROM estimate_versions WHERE id = $1`, [v2.id]);
    expect((await pool.query(`SELECT count(*)::int AS n FROM estimate_items`)).rows[0].n).toBe(1);

    // The trail is append-only.
    await pool.query(`INSERT INTO estimate_events (estimate_id, version, kind) VALUES ($1, 1, 'created')`, [e.id]);
    await expect(pool.query(`DELETE FROM estimate_events`)).rejects.toThrow(/append-only/);
  });

  it('upgrades a Milestone 6 database with an accepted estimate through 0007 and guards projects and money records', async () => {
    const pool = poolFor();
    const m6 = await fixtures({});
    for (const f of ['0001_baseline_leads.sql', '0002_identity_access.sql', '0003_leads_and_sources.sql', '0004_customers.sql', '0005_pipeline.sql', '0006_estimates.sql']) {
      await writeFile(path.join(m6, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m6);
    const { rows: [u] } = await pool.query(`INSERT INTO users (email, full_name, role) VALUES ('pm@example.com', 'Pat Manager', 'project_manager') RETURNING id`);
    const { rows: [c] } = await pool.query(`INSERT INTO customers (name, email) VALUES ('Ana Lopez', 'ana@example.com') RETURNING id`);
    const { rows: [o] } = await pool.query(
      `INSERT INTO opportunities (customer_id, title, stage_id, status, value_cents, closed_at)
       VALUES ($1, 'Kitchen', (SELECT id FROM pipeline_stages ORDER BY position LIMIT 1), 'won', 2140000, now()) RETURNING id`,
      [c.id],
    );
    const { rows: [e] } = await pool.query(`INSERT INTO estimates (opportunity_id, customer_id, title) VALUES ($1, $2, 'Kitchen') RETURNING id`, [o.id, c.id]);
    const { rows: [v] } = await pool.query(`INSERT INTO estimate_versions (estimate_id, version, title, tax_rate_bp) VALUES ($1, 1, 'Kitchen', 700) RETURNING id`, [e.id]);
    const { rows: [s] } = await pool.query(`INSERT INTO estimate_sections (version_id, position, kind, title) VALUES ($1, 0, 'included', 'Cabinetry') RETURNING id`, [v.id]);
    const { rows: [item] } = await pool.query(
      `INSERT INTO estimate_items (version_id, section_id, position, kind, name, quantity, unit, unit_price_cents, taxable)
       VALUES ($1, $2, 0, 'material', 'Cabinets', 1, 'lot', 2000000, true) RETURNING id`,
      [v.id, s.id],
    );
    await pool.query(
      `UPDATE estimate_versions SET status = 'issued', issued_at = now(), valid_until = current_date + 30,
              subtotal_cents = 2000000, discount_cents = 0, tax_cents = 140000, total_cents = 2140000, snapshot = '{}' WHERE id = $1`,
      [v.id],
    );
    await pool.query(`UPDATE estimate_versions SET status = 'accepted' WHERE id = $1`, [v.id]);
    await pool.query(
      `INSERT INTO estimate_acceptances (version_id, accepted_at, signer_name, method, selected_item_ids, subtotal_cents, discount_cents, tax_cents, total_cents, payments, recorded_by)
       VALUES ($1, now(), 'Ana Lopez', 'signed_proposal', ARRAY[$2::uuid], 2000000, 0, 140000, 2140000, '[]', $3)`,
      [v.id, item.id, u.id],
    );
    await expect(pool.query(`INSERT INTO opportunity_activities (opportunity_id, kind) VALUES ($1, 'project_created')`, [o.id])).rejects.toThrow(/kind_check/);
    const before = await pool.query(`SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM (SELECT * FROM estimate_versions) t`);

    await migrate(pool, REPO_MIGRATIONS);
    const after = await pool.query(`SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS h FROM (SELECT * FROM estimate_versions) t`);
    expect(after.rows[0].h).toBe(before.rows[0].h);
    await pool.query(`INSERT INTO opportunity_activities (opportunity_id, kind) VALUES ($1, 'project_created')`, [o.id]);

    // A project must match its accepted version, customer, opportunity and accepted total.
    const project = (contract: number, extra = `NULL, NULL`) =>
      pool.query(
        `INSERT INTO projects (customer_id, opportunity_id, estimate_id, estimate_version_id, title,
                               original_contract_cents, original_tax_cents, original_revenue_cents, duplicate_reason, duplicate_authorized_by)
         VALUES ($1, $2, $3, $4, 'Kitchen', $5::bigint, 140000, $5::bigint - 140000, ${extra}) RETURNING id, number`,
        [c.id, o.id, e.id, v.id, contract],
      );
    await expect(project(2000000)).rejects.toThrow(/original contract is the accepted total/);
    const { rows: [p] } = await project(2140000);
    expect(p.number).toBeGreaterThanOrEqual(1001); // a refused insert still uses up a number
    await expect(project(2140000)).rejects.toThrow(/projects_one_per_estimate/);
    await expect(project(2140000, `'Second phase', NULL`)).rejects.toThrow(/projects_duplicate/);
    await project(2140000, `'Second phase billed separately', '${u.id}'`);

    // Frozen links and contract; only working fields change; no deletes.
    await expect(pool.query(`UPDATE projects SET original_contract_cents = 1 WHERE id = $1`, [p.id])).rejects.toThrow(/keeps its original record/);
    await expect(pool.query(`UPDATE projects SET estimate_id = estimate_id, customer_id = gen_random_uuid() WHERE id = $1`, [p.id])).rejects.toThrow(/keeps its original record/);
    await pool.query(`UPDATE projects SET status = 'in_progress', title = 'Kitchen, Lopez', updated_at = now() WHERE id = $1`, [p.id]);
    await expect(pool.query(`UPDATE projects SET status = 'completed' WHERE id = $1`, [p.id])).rejects.toThrow(/projects_completed/);
    await expect(pool.query(`DELETE FROM projects WHERE id = $1`, [p.id])).rejects.toThrow(/cannot be deleted/);

    // Scope is append-only.
    await pool.query(
      `INSERT INTO project_scope_items (project_id, position, source, estimate_item_id, section_title, section_kind, kind, name, quantity, unit, unit_price_cents, amount_cents, taxable)
       VALUES ($1, 0, 'estimate', $2, 'Cabinetry', 'included', 'material', 'Cabinets', 1, 'lot', 2000000, 2000000, true)`,
      [p.id, item.id],
    );
    await expect(pool.query(`UPDATE project_scope_items SET amount_cents = 1`)).rejects.toThrow(/append-only/);

    // Change orders: lines editable while draft, frozen once sent; status moves forward only.
    const { rows: [co] } = await pool.query(`INSERT INTO change_orders (project_id, number, title) VALUES ($1, 1, 'Pantry shelving') RETURNING id`, [p.id]);
    const line = `INSERT INTO change_order_lines (change_order_id, position, kind, name, quantity, unit, unit_price_cents) VALUES ($1, $2, 'custom', 'Shelving', 1, 'lot', $3)`;
    await pool.query(line, [co.id, 0, 150000]);
    await pool.query(line, [co.id, 1, -20000]);
    await pool.query(`DELETE FROM change_order_lines WHERE change_order_id = $1 AND position = 1`, [co.id]);
    await expect(pool.query(`UPDATE change_orders SET status = 'approved', decided_at = now() WHERE id = $1`, [co.id])).rejects.toThrow(/cannot go from draft to approved/);
    await pool.query(`UPDATE change_orders SET status = 'sent', sent_at = now(), subtotal_cents = 150000, total_cents = 150000 WHERE id = $1`, [co.id]);
    await expect(pool.query(`UPDATE change_orders SET total_cents = 1 WHERE id = $1`, [co.id])).rejects.toThrow(/was sent to the customer/);
    await expect(pool.query(line, [co.id, 2, 100])).rejects.toThrow(/cannot be changed/);
    await expect(pool.query(`UPDATE change_order_lines SET unit_price_cents = 1 WHERE change_order_id = $1`, [co.id])).rejects.toThrow(/cannot be changed/);
    await expect(pool.query(`DELETE FROM change_orders WHERE id = $1`, [co.id])).rejects.toThrow(/cannot be deleted/);
    await pool.query(`UPDATE change_orders SET status = 'approved', decided_at = now() WHERE id = $1`, [co.id]);
    await expect(pool.query(`UPDATE change_orders SET status = 'void', voided_at = now(), void_reason = 'x' WHERE id = $1`, [co.id])).rejects.toThrow(/cannot go from approved to void/);
    await expect(
      pool.query(`INSERT INTO change_order_approvals (change_order_id, decision, decided_at, recorded_by) VALUES ($1, 'approved', now(), $2)`, [co.id, u.id]),
    ).rejects.toThrow(/change_order_approvals_shape/);
    await pool.query(
      `INSERT INTO change_order_approvals (change_order_id, decision, signer_name, method, decided_at, recorded_by) VALUES ($1, 'approved', 'Ana Lopez', 'email', now(), $2)`,
      [co.id, u.id],
    );
    await expect(pool.query(`DELETE FROM change_order_approvals`)).rejects.toThrow(/append-only/);

    // Payment schedule: amounts never change; payments and costs are void-only.
    const { rows: [pi] } = await pool.query(
      `INSERT INTO project_payment_items (project_id, position, kind, label, amount_cents, source) VALUES ($1, 0, 'deposit', 'Deposit', 642000, 'estimate') RETURNING id`,
      [p.id],
    );
    await pool.query(`UPDATE project_payment_items SET due_on = current_date + 7 WHERE id = $1`, [pi.id]);
    await expect(pool.query(`UPDATE project_payment_items SET amount_cents = 1 WHERE id = $1`, [pi.id])).rejects.toThrow(/keeps its original record/);
    await expect(pool.query(`DELETE FROM project_payment_items WHERE id = $1`, [pi.id])).rejects.toThrow(/cannot be deleted/);
    const { rows: [pay] } = await pool.query(
      `INSERT INTO project_payments (project_id, payment_item_id, received_on, amount_cents, method, recorded_by) VALUES ($1, $2, current_date, 642000, 'check', $3) RETURNING id`,
      [p.id, pi.id, u.id],
    );
    await expect(pool.query(`UPDATE project_payments SET amount_cents = 1 WHERE id = $1`, [pay.id])).rejects.toThrow(/can only be voided/);
    await expect(pool.query(`DELETE FROM project_payments WHERE id = $1`, [pay.id])).rejects.toThrow(/void them instead/);
    await expect(pool.query(`UPDATE project_payments SET voided_at = now() WHERE id = $1`, [pay.id])).rejects.toThrow(/project_payments_void/);
    await pool.query(`UPDATE project_payments SET voided_at = now(), voided_by = $2, void_reason = 'Bounced' WHERE id = $1`, [pay.id, u.id]);
    await expect(pool.query(`UPDATE project_payments SET void_reason = 'Changed' WHERE id = $1`, [pay.id])).rejects.toThrow(/already void/);
    const { rows: [cost] } = await pool.query(
      `INSERT INTO project_costs (project_id, category, incurred_on, description, amount_cents, recorded_by) VALUES ($1, 'materials', current_date, 'Cabinet boxes', 900000, $2) RETURNING id`,
      [p.id, u.id],
    );
    await expect(pool.query(`UPDATE project_costs SET amount_cents = 2 WHERE id = $1`, [cost.id])).rejects.toThrow(/can only be voided/);
    await expect(pool.query(`DELETE FROM project_costs`)).rejects.toThrow(/void them instead/);

    // The trail is append-only.
    await pool.query(`INSERT INTO project_events (project_id, kind, actor_user_id) VALUES ($1, 'created', $2)`, [p.id, u.id]);
    await expect(pool.query(`UPDATE project_events SET kind = 'updated'`)).rejects.toThrow(/append-only/);
  });

  it('upgrades a Milestone 7 database through 0008, letting only punch items await approval', async () => {
    const pool = poolFor();
    const m7 = await fixtures({});
    for (const f of (await readdir(REPO_MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < '0008')) {
      await writeFile(path.join(m7, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m7);
    const { rows: [u] } = await pool.query(`INSERT INTO users (email, full_name, role) VALUES ('pm@example.com', 'Pat', 'project_manager') RETURNING id`);
    const { rows: [c] } = await pool.query(`INSERT INTO customers (name, email) VALUES ('Ana', 'ana@example.com') RETURNING id`);
    const { rows: [o] } = await pool.query(`INSERT INTO opportunities (customer_id, title, stage_id, status, closed_at) VALUES ($1, 'K', (SELECT id FROM pipeline_stages LIMIT 1), 'won', now()) RETURNING id`, [c.id]);
    const { rows: [e] } = await pool.query(`INSERT INTO estimates (opportunity_id, customer_id, title) VALUES ($1, $2, 'K') RETURNING id`, [o.id, c.id]);
    const { rows: [v] } = await pool.query(`INSERT INTO estimate_versions (estimate_id, version, title) VALUES ($1, 1, 'K') RETURNING id`, [e.id]);
    await pool.query(`UPDATE estimate_versions SET status = 'issued', issued_at = now(), valid_until = current_date, subtotal_cents = 100, discount_cents = 0, tax_cents = 0, total_cents = 100, snapshot = '{}' WHERE id = $1`, [v.id]);
    await pool.query(`UPDATE estimate_versions SET status = 'accepted' WHERE id = $1`, [v.id]);
    await pool.query(
      `INSERT INTO estimate_acceptances (version_id, accepted_at, signer_name, method, selected_item_ids, subtotal_cents, discount_cents, tax_cents, total_cents, payments, recorded_by)
       VALUES ($1, now(), 'Ana', 'email', '{}', 100, 0, 0, 100, '[]', $2)`,
      [v.id, u.id],
    );
    const { rows: [p] } = await pool.query(
      `INSERT INTO projects (customer_id, opportunity_id, estimate_id, estimate_version_id, title, original_contract_cents, original_tax_cents, original_revenue_cents)
       VALUES ($1, $2, $3, $4, 'K', 100, 0, 100) RETURNING id`,
      [c.id, o.id, e.id, v.id],
    );
    await pool.query(`INSERT INTO project_tasks (project_id, kind, title) VALUES ($1, 'punch', 'Door')`, [p.id]);
    await expect(pool.query(`INSERT INTO project_tasks (project_id, kind, title, status) VALUES ($1, 'punch', 'Gap', 'submitted')`, [p.id])).rejects.toThrow(/status_check/);

    await migrate(pool, REPO_MIGRATIONS);
    expect((await pool.query(`SELECT title, status FROM project_tasks`)).rows).toEqual([{ title: 'Door', status: 'open' }]);
    await pool.query(`INSERT INTO project_tasks (project_id, kind, title, status) VALUES ($1, 'punch', 'Gap', 'submitted')`, [p.id]);
    await expect(pool.query(`INSERT INTO project_tasks (project_id, kind, title, status) VALUES ($1, 'task', 'Order', 'submitted')`, [p.id])).rejects.toThrow(/project_tasks_submitted_punch/);
  });

  it('upgrades a Milestone 7 database through 0009: numbers existing payments, and guards invoices and allocations', async () => {
    const pool = poolFor();
    const m7 = await fixtures({});
    for (const f of (await readdir(REPO_MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < '0009')) {
      await writeFile(path.join(m7, f), await readFile(path.join(REPO_MIGRATIONS, f), 'utf8'));
    }
    await migrate(pool, m7);
    const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);
    const { rows: [u] } = await q(`INSERT INTO users (email, full_name, role) VALUES ('bea@example.com', 'Bea', 'bookkeeper') RETURNING id`);
    const { rows: [c] } = await q(`INSERT INTO customers (name, email) VALUES ('Ana', 'ana@example.com') RETURNING id`);
    const { rows: [c2] } = await q(`INSERT INTO customers (name, email) VALUES ('Ben', 'ben@example.com') RETURNING id`);
    const { rows: [o] } = await q(`INSERT INTO opportunities (customer_id, title, stage_id, status, closed_at) VALUES ($1, 'K', (SELECT id FROM pipeline_stages LIMIT 1), 'won', now()) RETURNING id`, [c.id]);
    const { rows: [e] } = await q(`INSERT INTO estimates (opportunity_id, customer_id, title) VALUES ($1, $2, 'K') RETURNING id`, [o.id, c.id]);
    const { rows: [v] } = await q(`INSERT INTO estimate_versions (estimate_id, version, title) VALUES ($1, 1, 'K') RETURNING id`, [e.id]);
    await q(`UPDATE estimate_versions SET status = 'issued', issued_at = now(), valid_until = current_date, subtotal_cents = 10000, discount_cents = 0, tax_cents = 0, total_cents = 10000, snapshot = '{}' WHERE id = $1`, [v.id]);
    await q(`UPDATE estimate_versions SET status = 'accepted' WHERE id = $1`, [v.id]);
    await q(
      `INSERT INTO estimate_acceptances (version_id, accepted_at, signer_name, method, selected_item_ids, subtotal_cents, discount_cents, tax_cents, total_cents, payments, recorded_by)
       VALUES ($1, now(), 'Ana', 'email', '{}', 10000, 0, 0, 10000, '[]', $2)`,
      [v.id, u.id],
    );
    const { rows: [p] } = await q(
      `INSERT INTO projects (customer_id, opportunity_id, estimate_id, estimate_version_id, title, original_contract_cents, original_tax_cents, original_revenue_cents)
       VALUES ($1, $2, $3, $4, 'K', 10000, 0, 10000) RETURNING id`,
      [c.id, o.id, e.id, v.id],
    );
    const item = async (pos: number, kind: string, amount: number) =>
      (await q(`INSERT INTO project_payment_items (project_id, position, kind, label, amount_cents, source) VALUES ($1, $2, $3, $4, $5, 'estimate') RETURNING id`, [p.id, pos, kind, kind, amount])).rows[0].id as string;
    const deposit = await item(0, 'deposit', 3000);
    const final = await item(1, 'final', 7000);
    const pay = async (amount: number, at: string) =>
      (await q(`INSERT INTO project_payments (project_id, received_on, amount_cents, method, recorded_by, recorded_at) VALUES ($1, current_date, $2, 'check', $3, $4) RETURNING id`, [p.id, amount, u.id, at])).rows[0].id as string;
    const second = await pay(1000, '2026-11-02T10:00:00Z');
    const first = await pay(3000, '2026-11-01T10:00:00Z');

    await migrate(pool, REPO_MIGRATIONS);
    // Existing payments are numbered in the order they were recorded; the next receipt follows.
    expect((await q(`SELECT payment_id, number FROM payment_receipts ORDER BY number`)).rows).toEqual([
      { payment_id: first, number: 1001 },
      { payment_id: second, number: 1002 },
    ]);
    expect((await q(`SELECT kind, next_number FROM document_counters ORDER BY kind`)).rows).toEqual([
      { kind: 'invoice', next_number: 1001 },
      { kind: 'receipt', next_number: 1003 },
    ]);
    expect((await q(`SELECT default_due_days, invoice_notes FROM billing_settings`)).rows).toEqual([{ default_due_days: null, invoice_notes: null }]);

    const draft = async (customer = c.id) => (await q(`INSERT INTO invoices (project_id, customer_id, kind) VALUES ($1, $2, 'deposit') RETURNING id`, [p.id, customer])).rows[0].id as string;
    await expect(draft(c2.id)).rejects.toThrow(/belongs to its project's customer/);
    const inv = await draft();
    const line = (invoice: string, itemId: string, amount: number) => q(`INSERT INTO invoice_lines (invoice_id, position, payment_item_id, description, amount_cents) VALUES ($1, 0, $2, 'Deposit', $3)`, [invoice, itemId, amount]);
    await expect(line(inv, deposit, 3001)).rejects.toThrow(/cannot exceed its billing item/);
    await expect(line(inv, deposit, -100)).rejects.toThrow(/cannot exceed its billing item/);
    await line(inv, deposit, 3000);
    const issue = (invoice: string, number: number, total: number) =>
      q(`UPDATE invoices SET status = 'issued', number = $2, total_cents = $3, issue_date = current_date, due_date = current_date, bill_to = '{}', business = '{}', issued_at = now(), issued_by = $4 WHERE id = $1`, [invoice, number, total, u.id]);
    await expect(issue(inv, 1001, 2999)).rejects.toThrow(/total must equal its lines/);
    await issue(inv, 1001, 3000);

    // Frozen once issued; never deleted; a second invoice can't bill the deposit again.
    await expect(q(`UPDATE invoices SET notes = 'x' WHERE id = $1`, [inv])).rejects.toThrow(/was issued and cannot be changed/);
    await expect(q(`UPDATE invoice_lines SET amount_cents = 1 WHERE invoice_id = $1`, [inv])).rejects.toThrow(/cannot change/);
    await expect(q(`DELETE FROM invoices WHERE id = $1`, [inv])).rejects.toThrow(/kept on record/);
    const again = await draft();
    await line(again, deposit, 500);
    await expect(issue(again, 1002, 500)).rejects.toThrow(/invoiced beyond its amount/);
    await q(`UPDATE invoices SET status = 'void', voided_at = now(), voided_by = $2, void_reason = 'Duplicate' WHERE id = $1`, [again, u.id]);

    // Allocations: within the payment and the invoice; a paid invoice or payment can't be voided.
    const allocate = (payment: string, invoice: string, amount: number) => q(`INSERT INTO payment_allocations (payment_id, invoice_id, amount_cents, created_by) VALUES ($1, $2, $3, $4)`, [payment, invoice, amount, u.id]);
    await expect(allocate(second, inv, 1001)).rejects.toThrow(/beyond its amount/);
    await allocate(first, inv, 2500);
    await expect(allocate(second, inv, 600)).rejects.toThrow(/cannot be paid beyond its total/);
    await allocate(second, inv, 500);
    const finalInv = await draft();
    await expect(allocate(second, finalInv, 100)).rejects.toThrow(/issued invoices only/);
    await expect(q(`UPDATE invoices SET status = 'void', voided_at = now(), voided_by = $2, void_reason = 'x' WHERE id = $1`, [inv, u.id])).rejects.toThrow(/remove the payments applied/);
    await expect(q(`UPDATE project_payments SET voided_at = now(), voided_by = $2, void_reason = 'Bounced' WHERE id = $1`, [second, u.id])).rejects.toThrow(/remove this payment's allocations/);
    await q(`UPDATE payment_allocations SET voided_at = now(), voided_by = $2, void_reason = 'Bounced' WHERE payment_id = $1`, [second, u.id]);
    await q(`UPDATE project_payments SET voided_at = now(), voided_by = $2, void_reason = 'Bounced' WHERE id = $1`, [second, u.id]);
    await expect(q(`UPDATE payment_allocations SET amount_cents = 1 WHERE payment_id = $1`, [first])).rejects.toThrow(/can only be voided/);
    await expect(allocate(second, inv, 100)).rejects.toThrow(/void payment cannot be applied/);

    await expect(q(`UPDATE payment_receipts SET number = 1 WHERE payment_id = $1`, [first])).rejects.toThrow(/append-only/);
    await q(`INSERT INTO invoice_events (invoice_id, kind, actor_user_id) VALUES ($1, 'issued', $2)`, [inv, u.id]);
    await expect(q(`DELETE FROM invoice_events`)).rejects.toThrow(/append-only/);
    await expect(q(`INSERT INTO invoices (project_id, customer_id, kind, number) VALUES ($1, $2, 'final', 1009)`, [p.id, c.id])).rejects.toThrow(/invoices_numbered|invoices_issued/);
    await line(finalInv, final, 7000);
    await expect(issue(finalInv, 1001, 7000)).rejects.toThrow(/invoices_number_key/);
    await issue(finalInv, 1002, 7000);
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
