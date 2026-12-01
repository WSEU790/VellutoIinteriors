import pg from 'pg';
import pino from 'pino';
import type { DependencyCheck } from '@velluto/shared';
import { createApp, type AppDeps } from '../src/app.js';
import { loadConfig, type Config } from '../src/config/env.js';
import type { LeadNotifier } from '../src/notifications/notifier.js';
import { IdentityService } from '../src/identity/service.js';
import { CustomerService } from '../src/customers/service.js';
import { PipelineService } from '../src/pipeline/service.js';
import { EstimateService } from '../src/estimates/service.js';
import { ProjectService } from '../src/projects/service.js';
import { InvoiceService } from '../src/invoices/service.js';
import { LeadService, type LeadWebhookPayload } from '../src/leads/service.js';
import { MarketingService } from '../src/marketing/service.js';

export function testConfig(env: Record<string, string> = {}, overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', ...env }),
    // Point static hosting at nothing unless a test opts in.
    webDistDir: '/nonexistent/web',
    adminDistDir: '/nonexistent/admin',
    ...overrides,
  };
}

export const dbUp = async (): Promise<DependencyCheck> => ({ status: 'up', latencyMs: 2 });
export const dbDown = async (): Promise<DependencyCheck> => ({ status: 'down', latencyMs: null });

/** A pool whose every query fails: for tests that must never reach a database. */
export function noDatabase(): pg.Pool {
  const fail = () => Promise.reject(new Error('This test has no database'));
  return { query: fail, connect: fail } as unknown as pg.Pool;
}

export function identityFor(pool: pg.Pool, config = testConfig()) {
  return new IdentityService(pool, {
    sessionIdleHours: config.session.idleHours,
    sessionMaxDays: config.session.maxDays,
    passwordParams: { logN: config.passwordHashLogN, r: 8, p: 3 },
    timeZone: config.businessTimeZone,
  });
}

/** Every service, backed by one pool (a real test database, or none). */
export function servicesFor(pool: pg.Pool, config = testConfig()) {
  const leads = new LeadService(pool, { storageDir: config.storageDir, timeZone: config.businessTimeZone });
  const pipeline = new PipelineService(pool, { timeZone: config.businessTimeZone });
  return {
    identity: identityFor(pool, config),
    leads,
    marketing: new MarketingService(pool, { timeZone: config.businessTimeZone }),
    customers: new CustomerService(pool, leads, pipeline),
    pipeline,
    estimates: new EstimateService(pool, { timeZone: config.businessTimeZone }, pipeline),
    projects: new ProjectService(pool, { timeZone: config.businessTimeZone }),
    invoices: new InvoiceService(pool, { timeZone: config.businessTimeZone }),
  };
}

/** A notifier that records what it was sent. */
export function recordingNotifier() {
  const sent: LeadWebhookPayload[] = [];
  const notifier: LeadNotifier = { name: 'test', notify: async (lead) => void sent.push(lead) };
  return { sent, notifier };
}

/** The app without a database: for tests of middleware, validation and errors. */
export function makeApp(overrides: Partial<AppDeps> = {}) {
  const { sent, notifier } = recordingNotifier();
  const app = createApp({
    config: testConfig(),
    logger: pino({ level: 'silent' }),
    probeDatabase: dbUp,
    notifiers: [notifier],
    ...servicesFor(noDatabase()),
    version: '9.9.9',
    startedAt: Date.now() - 65_000,
    ...overrides,
  });
  return { app, notified: sent };
}
