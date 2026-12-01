/**
 * Staff account administration from the server command line. Shell access to
 * the server is full trust, so this is how the first owner is created and how
 * a locked-out owner recovers.
 *
 *   npm run users -- create-owner --email you@example.com --name "Your Name"
 *   npm run users -- reset-link   --email you@example.com
 *   npm run users -- list
 *
 * Production (after `npm run build`): node apps/api/dist/users.js <command> …
 * Links point at --base-url, else SITE_URL in production, else the local
 * dashboard dev server.
 */
import { parseArgs } from 'node:util';
import { ROLE_INFO, type SetupLink } from '@velluto/shared';
import { config } from '../config/env.js';
import { createPool } from '../db/pool.js';
import { IdentityService } from '../identity/service.js';
import { HttpError } from '../middleware/errors.js';

const USAGE = `Usage:
  users create-owner --email <email> --name "<full name>" [--base-url <url>]
  users reset-link   --email <email> [--base-url <url>]
  users list`;

function linkFor(link: SetupLink, baseUrl: string | undefined): string {
  const base = (baseUrl ?? (config.isProd ? config.siteUrl : undefined) ?? 'http://localhost:5174').replace(/\/$/, '');
  return `${base}/admin/setup#token=${link.token}`;
}

function printLink(link: SetupLink, baseUrl: string | undefined) {
  const what = link.purpose === 'invite' ? 'set their password and sign in' : 'choose a new password';
  console.log(`\nOne-time link (expires ${new Date(link.expiresAt).toLocaleString()}). Open it to ${what}:\n\n  ${linkFor(link, baseUrl)}\n`);
  console.log('Share it privately. It works once, and creating another link cancels it.');
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: 'string' }, name: { type: 'string' }, 'base-url': { type: 'string' } },
  });
  const command = positionals[0];
  if (!command || !['create-owner', 'reset-link', 'list'].includes(command)) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (!config.databaseUrl) throw new Error('DATABASE_URL is not set. Add it to the .env file at the repository root.');

  const pool = createPool({ connectionString: config.databaseUrl, max: 2, applicationName: 'velluto-users-cli' }, (err) =>
    console.error(`PostgreSQL connection error: ${err.message}`),
  );
  const identity = new IdentityService(pool, {
    sessionIdleHours: config.session.idleHours,
    sessionMaxDays: config.session.maxDays,
    passwordParams: { logN: config.passwordHashLogN, r: 8, p: 3 },
    timeZone: config.businessTimeZone,
  });

  try {
    if (command === 'list') {
      const users = await identity.listUsers();
      if (!users.length) console.log('No staff accounts yet. Create the first owner with: users create-owner --email … --name "…"');
      for (const u of users) {
        console.log(`${u.status.padEnd(9)} ${ROLE_INFO[u.role].label.padEnd(16)} ${u.email.padEnd(36)} ${u.fullName}${u.locked ? '  (locked)' : ''}`);
      }
      return;
    }

    const email = values.email?.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Give a valid --email.');

    if (command === 'create-owner') {
      const name = values.name?.trim();
      if (!name) throw new Error('Give the owner\'s name with --name "Full Name".');
      const result = await identity.createOwnerFromCli(email, name);
      console.log(`Created owner account for ${result.user.fullName} <${result.user.email}>.`);
      if (result.otherActiveOwners) console.log(`Note: ${result.otherActiveOwners} other active owner(s) already exist.`);
      printLink(result.setupLink, values['base-url']);
    } else {
      const result = await identity.resetLinkFromCli(email);
      console.log(`${result.setupLink.purpose === 'invite' ? 'New invitation' : 'Password reset'} for ${result.user.fullName} <${result.user.email}>.`);
      printLink(result.setupLink, values['base-url']);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`✗ ${err instanceof HttpError || err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
