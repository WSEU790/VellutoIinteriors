/**
 * Lead administration from the server command line.
 *
 *   npm run leads -- import-json [--dir <folder>]
 *
 * Imports leads written by the retired LEAD_STORAGE=json store (default
 * folder: STORAGE_DIR/leads). Safe to run more than once.
 * Production (after `npm run build`): node apps/api/dist/leads.js import-json
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { config } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { importJsonLeads } from '../leads/importJson.js';

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { dir: { type: 'string' } } });
  if (positionals[0] !== 'import-json') {
    console.error('Usage: leads import-json [--dir <folder>]');
    process.exitCode = 1;
    return;
  }
  if (!config.databaseUrl) throw new Error('DATABASE_URL is not set. Add it to the .env file at the repository root.');
  const dir = path.resolve(values.dir ?? path.join(config.storageDir, 'leads'));
  const pool = createPool({ connectionString: config.databaseUrl, max: 2, applicationName: 'velluto-leads-cli' }, (err) =>
    console.error(`PostgreSQL connection error: ${err.message}`),
  );
  try {
    console.log(`Importing JSON leads from ${dir}`);
    const result = await importJsonLeads(pool, dir);
    console.log(`Imported ${result.imported}, already present ${result.skipped}, failed ${result.failed.length}.`);
    for (const f of result.failed) console.error(`  ✗ ${f.file}: ${f.reason}`);
    if (result.failed.length) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
