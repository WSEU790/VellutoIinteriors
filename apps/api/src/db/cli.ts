/**
 * Database migration CLI.
 *
 *   npm run db:migrate            apply pending migrations
 *   npm run db:status             show applied and pending migrations
 *   npm run db:new -- <name>      create db/migrations/NNNN_<name>.sql
 *
 * Production (after `npm run build`): node apps/api/dist/migrate.js up|status
 */
import path from 'node:path';
import { config } from '../config/env.js';
import { projectRoot } from '../lib/paths.js';
import { createPool } from './pool.js';
import { MigrationError, createMigrationFile, getMigrationStatus, migrate } from './migrator.js';

const USAGE = `Usage: migrate <up|status|new <name>>`;

function requirePool() {
  if (!config.databaseUrl) {
    throw new MigrationError('DATABASE_URL is not set. Add it to the .env file at the repository root (see .env.example).');
  }
  return createPool({ connectionString: config.databaseUrl, max: 1, applicationName: 'velluto-migrate' }, (err) =>
    console.error(`PostgreSQL connection error: ${err.message}`),
  );
}

async function up() {
  const pool = requirePool();
  try {
    console.log(`Migrating database from ${path.relative(projectRoot(), config.migrationsDir) || config.migrationsDir}`);
    const result = await migrate(pool, config.migrationsDir, { log: (m) => console.log(`  ${m}`) });
    console.log(
      result.applied.length
        ? `Done: applied ${result.applied.length} migration(s); ${result.previouslyApplied + result.applied.length} in total.`
        : `Already up to date (${result.previouslyApplied} migration(s) applied).`,
    );
  } finally {
    await pool.end();
  }
}

async function status() {
  const pool = requirePool();
  try {
    const s = await getMigrationStatus(pool, config.migrationsDir);
    console.log('Applied:');
    if (!s.applied.length) console.log('  (none)');
    for (const a of s.applied) console.log(`  ✓ ${a.version}_${a.name}  ${a.appliedAt.toISOString()}  ${a.executionMs} ms`);
    console.log('Pending:');
    if (!s.pending.length) console.log('  (none)');
    for (const p of s.pending) console.log(`  • ${p.filename}${p.useTransaction ? '' : '  [no-transaction]'}`);
    if (s.problems.length) {
      console.error(`Problems:\n  ✗ ${s.problems.join('\n  ✗ ')}`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

async function create(name: string | undefined) {
  const file = await createMigrationFile(config.migrationsDir, name ?? '');
  console.log(`Created ${path.relative(projectRoot(), file)}`);
  console.log('Next: write the SQL, add an entry to db/SCHEMA_CHANGELOG.md, then run npm run db:migrate.');
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'up':
      return up();
    case 'status':
      return status();
    case 'new':
      return create(args.join('_'));
    default:
      console.error(USAGE);
      process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  if (err instanceof MigrationError) console.error(`✗ ${err.message}`);
  else console.error('✗ Migration command failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
