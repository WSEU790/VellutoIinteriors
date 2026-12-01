/**
 * Process entry point: validates configuration, connects to PostgreSQL,
 * starts the HTTP server and shuts down gracefully on SIGTERM/SIGINT.
 */
import type { Server } from 'node:http';
import type pg from 'pg';
import { config } from './config/env.js';
import { logger } from './lib/logger.js';
import { apiPackage } from './lib/paths.js';
import { createDatabaseProbe, createPool } from './db/pool.js';
import { getMigrationStatus } from './db/migrator.js';
import { CustomerService } from './customers/service.js';
import { PipelineService } from './pipeline/service.js';
import { EstimateService } from './estimates/service.js';
import { ProjectService } from './projects/service.js';
import { InvoiceService } from './invoices/service.js';
import { LeadService } from './leads/service.js';
import { MarketingService } from './marketing/service.js';
import { createNotifiers } from './notifications/notifier.js';
import { createApp } from './app.js';
import { IdentityService } from './identity/service.js';

const SHUTDOWN_GRACE_MS = 10_000;
const HOUSEKEEPING_INTERVAL_MS = 60 * 60 * 1000;

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

/** Logs whether the schema is current. Never throws: a down database must not stop start-up. */
async function reportSchemaStatus(pool: pg.Pool) {
  try {
    const status = await getMigrationStatus(pool, config.migrationsDir);
    if (status.problems.length) {
      logger.error({ problems: status.problems }, 'Database migration history has problems; run "npm run db:status" for details');
    } else if (status.pending.length) {
      logger.warn(
        { pending: status.pending.map((m) => m.filename) },
        `${status.pending.length} pending database migration(s). Run "npm run db:migrate".`,
      );
    } else {
      logger.info(`Database schema is up to date (${status.applied.length} migration(s) applied)`);
    }
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : err },
      'Could not reach PostgreSQL to check migrations. The API will start; /api/health reports the database as down until it is reachable.',
    );
  }
}

function listen(server: Server): Promise<Server> {
  return new Promise((resolve, reject) => {
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

async function main() {
  for (const warning of config.warnings) logger.warn(warning);
  if (!config.databaseUrl) {
    logger.fatal('DATABASE_URL is not set. Copy .env.example to .env at the repository root and set it (see README, "Set up PostgreSQL").');
    process.exit(1);
  }

  const pool = createPool(
    { connectionString: config.databaseUrl, max: config.databasePoolMax, statementTimeoutMs: 30_000 },
    (err) => logger.error({ err }, 'PostgreSQL idle client error'),
  );
  await reportSchemaStatus(pool);

  const identity = new IdentityService(pool, {
    sessionIdleHours: config.session.idleHours,
    sessionMaxDays: config.session.maxDays,
    passwordParams: { logN: config.passwordHashLogN, r: 8, p: 3 },
    timeZone: config.businessTimeZone,
  });

  const { version } = apiPackage();
  const leads = new LeadService(pool, { storageDir: config.storageDir, timeZone: config.businessTimeZone });
  const pipeline = new PipelineService(pool, { timeZone: config.businessTimeZone });
  const app = createApp({
    config,
    logger,
    probeDatabase: createDatabaseProbe(pool, logger),
    leads,
    marketing: new MarketingService(pool, { timeZone: config.businessTimeZone }),
    customers: new CustomerService(pool, leads, pipeline),
    pipeline,
    estimates: new EstimateService(pool, { timeZone: config.businessTimeZone }, pipeline),
    projects: new ProjectService(pool, { timeZone: config.businessTimeZone }),
    invoices: new InvoiceService(pool, { timeZone: config.businessTimeZone }),
    notifiers: createNotifiers(),
    identity,
    version,
  });

  // Hourly: remove expired sessions and stale setup links.
  const housekeeping = setInterval(() => {
    identity
      .purgeExpired()
      .then((n) => (n.sessions || n.tokens) && logger.info(n, 'Purged expired sessions and setup links'))
      .catch((err: unknown) => logger.warn({ err }, 'Housekeeping failed'));
  }, HOUSEKEEPING_INTERVAL_MS);
  housekeeping.unref();

  const server = await listen(config.host ? app.listen(config.port, config.host) : app.listen(config.port));
  logger.info(
    { port: config.port, host: config.host ?? 'all interfaces', env: config.nodeEnv, timeZone: config.businessTimeZone, version },
    `Velluto API listening on :${config.port}`,
  );

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(housekeeping);
    logger.info(`${signal} received; finishing in-flight requests`);
    const force = setTimeout(() => {
      logger.error(`Requests still open after ${SHUTDOWN_GRACE_MS / 1000} s; exiting anyway`);
      process.exit(1);
    }, SHUTDOWN_GRACE_MS);
    force.unref();
    server.close(async (err) => {
      await pool.end().catch((e: unknown) => logger.error({ err: e }, 'Error closing the database pool'));
      logger.info('Shutdown complete');
      process.exit(err ? 1 : 0);
    });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Failed to start the API');
  process.exit(1);
});
