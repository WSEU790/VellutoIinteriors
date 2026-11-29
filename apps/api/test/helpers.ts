import pg from 'pg';
import pino from 'pino';
import type { DependencyCheck } from '@velluto/shared';
import { createApp, type AppDeps } from '../src/app.js';
import { loadConfig, type Config } from '../src/config/env.js';
import type { Lead, LeadStatus, LeadUpdate } from '../src/domain/lead.js';
import { applyUpdate, type LeadRepository } from '../src/repositories/LeadRepository.js';
import type { LeadNotifier } from '../src/notifications/notifier.js';
import { IdentityService } from '../src/identity/service.js';

export function testConfig(env: Record<string, string> = {}, overrides: Partial<Config> = {}): Config {
  return {
    ...loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', LEAD_STORAGE: 'postgres', ...env }),
    // Point static hosting at nothing unless a test opts in.
    webDistDir: '/nonexistent/web',
    adminDistDir: '/nonexistent/admin',
    ...overrides,
  };
}

export class InMemoryLeadRepository implements LeadRepository {
  readonly leads = new Map<string, Lead>();
  async init() {}
  async create(lead: Lead) {
    this.leads.set(lead.id, lead);
    return lead;
  }
  async get(id: string) {
    return this.leads.get(id) ?? null;
  }
  async list({ status, limit = 50, offset = 0 }: { status?: LeadStatus; limit?: number; offset?: number } = {}) {
    const all = [...this.leads.values()].filter((l) => !status || l.status === status);
    return { items: all.slice(offset, offset + limit), total: all.length };
  }
  async update(id: string, patch: LeadUpdate) {
    const lead = this.leads.get(id);
    if (!lead) return null;
    const next = applyUpdate(lead, patch);
    this.leads.set(id, next);
    return next;
  }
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
  });
}

export function makeApp(overrides: Partial<AppDeps> = {}) {
  const leadRepository = (overrides.leadRepository as InMemoryLeadRepository | undefined) ?? new InMemoryLeadRepository();
  const notified: Lead[] = [];
  const notifier: LeadNotifier = { name: 'test', notify: async (lead) => void notified.push(lead) };
  const app = createApp({
    config: testConfig(),
    logger: pino({ level: 'silent' }),
    probeDatabase: dbUp,
    notifiers: [notifier],
    identity: identityFor(noDatabase()),
    version: '9.9.9',
    startedAt: Date.now() - 65_000,
    ...overrides,
    leadRepository,
  });
  return { app, leadRepository, notified };
}
