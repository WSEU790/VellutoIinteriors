import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEvent, Role } from '@velluto/shared';
import { createApp } from '../src/app.js';
import type { AuthContext } from '../src/identity/service.js';
import { LOGIN_FAILED } from '../src/identity/service.js';
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from './db.js';
import { dbUp, identityFor, servicesFor, testConfig } from './helpers.js';

/**
 * End-to-end identity and access over HTTP, against a real PostgreSQL schema.
 * Skipped (with a notice) when TEST_DATABASE_URL is not set.
 */
if (!TEST_DATABASE_URL) console.warn('[identity.test] TEST_DATABASE_URL is not set: skipping identity integration tests.');

const ORIGIN = 'http://test.local';
const OWNER = { email: 'owner@velluto.test', fullName: 'Olivia Owner', password: 'walnut island by the window' };

describe.skipIf(!TEST_DATABASE_URL)('identity and access (PostgreSQL)', () => {
  let db: TestDatabase;
  let identity: ReturnType<typeof identityFor>;
  let app: ReturnType<typeof createApp>;

  /** A browser: keeps cookies and sends the site's Origin, like the dashboard. */
  const browser = () => request.agent(app).set('Origin', ORIGIN).set('Host', 'test.local');

  async function signIn(email: string, password: string) {
    const agent = browser();
    await agent.post('/api/auth/login').send({ email, password }).expect(200);
    return agent;
  }

  /** Invites a user as the owner and completes their setup; returns their browser. */
  async function createUser(owner: ReturnType<typeof browser>, input: { email: string; fullName: string; role: Role }, password: string) {
    const created = await owner.post('/api/users').send(input).expect(201);
    const agent = browser();
    await agent.post('/api/auth/setup/complete').send({ token: created.body.setupLink.token, password }).expect(200);
    return { agent, id: created.body.user.id as string };
  }

  const audit = async (action: string) => (await db.sql<{ action: string; details: Record<string, unknown>; actor_email: string | null }>('SELECT action, details, actor_email FROM audit_events WHERE action = $1 ORDER BY id', [action]));

  beforeAll(async () => {
    db = await createTestDatabase();
    const config = testConfig({ CORS_ORIGINS: '' });
    identity = identityFor(db.pool, config);
    app = createApp({
      config,
      logger: pino({ level: 'silent' }),
      probeDatabase: dbUp,
      ...servicesFor(db.pool, config),
      notifiers: [],
      identity,
      // The suite signs in far more often than a person would; the limiter has its own test.
      authRateLimits: { login: 1000, setup: 1000, password: 1000 },
      version: 'test',
    });
  });
  afterAll(() => db?.cleanup());

  describe('first owner (server CLI) and setup links', () => {
    it('creates an invited owner whose single-use link sets the password and signs them in', async () => {
      const { user, setupLink } = await identity.createOwnerFromCli(OWNER.email, OWNER.fullName);
      expect(user).toMatchObject({ role: 'owner', status: 'invited' });
      expect(setupLink.purpose).toBe('invite');

      const inspect = await browser().post('/api/auth/setup/inspect').send({ token: setupLink.token }).expect(200);
      expect(inspect.body).toMatchObject({ purpose: 'invite', email: OWNER.email, fullName: OWNER.fullName });

      const weak = await browser().post('/api/auth/setup/complete').send({ token: setupLink.token, password: 'Password1234' }).expect(422);
      expect(weak.body.fieldErrors.password).toMatch(/too common/);

      const agent = browser();
      const done = await agent.post('/api/auth/setup/complete').send({ token: setupLink.token, password: OWNER.password }).expect(200);
      expect(done.body).toMatchObject({ user: { email: OWNER.email, role: 'owner' } });
      expect(done.body.permissions).toEqual(expect.arrayContaining(['users:manage', 'audit:read', 'leads:write', 'marketing:manage']));
      // The session names the business time zone, so the dashboard's "today" matches the server's.
      expect((await agent.get('/api/auth/session').expect(200)).body.timeZone).toBe('America/New_York');

      // The link works once.
      await browser().post('/api/auth/setup/inspect').send({ token: setupLink.token }).expect(404);
      await browser().post('/api/auth/setup/complete').send({ token: setupLink.token, password: 'another good passphrase' }).expect(404);
      expect(await audit('cli.owner_created')).toHaveLength(1);
    });

    it('rejects malformed and unknown tokens with the same message', async () => {
      const a = await browser().post('/api/auth/setup/inspect').send({ token: 'nope' }).expect(404);
      const b = await browser().post('/api/auth/setup/inspect').send({ token: 'x'.repeat(43) }).expect(404);
      expect(a.body.error).toBe(b.body.error);
    });
  });

  describe('signing in', () => {
    it('sets an HttpOnly session cookie and stores only its hash', async () => {
      const res = await browser().post('/api/auth/login').send({ email: '  Owner@Velluto.TEST ', password: OWNER.password }).expect(200);
      const cookie = res.headers['set-cookie']![0]!;
      expect(cookie).toMatch(/^vg_session=[A-Za-z0-9_-]{43};.*HttpOnly.*SameSite=Lax/);
      const token = cookie.slice('vg_session='.length, cookie.indexOf(';'));
      expect(await db.sql('SELECT 1 FROM sessions WHERE id = $1', [token])).toHaveLength(0);
      expect(res.body.user.email).toBe(OWNER.email);
    });

    it('gives the same answer for a wrong password and an unknown email', async () => {
      const wrong = await browser().post('/api/auth/login').send({ email: OWNER.email, password: 'not the password at all' }).expect(401);
      const unknown = await browser().post('/api/auth/login').send({ email: 'nobody@velluto.test', password: 'not the password at all' }).expect(401);
      expect(wrong.body.error).toBe(LOGIN_FAILED);
      expect(unknown.body.error).toBe(LOGIN_FAILED);
      const failures = await audit('auth.login.failed');
      expect(failures.map((f) => f.details.reason)).toEqual(expect.arrayContaining(['wrong_password', 'unknown_email']));
      expect(JSON.stringify(failures)).not.toContain('nobody@velluto.test'); // typed emails are not recorded
      await db.sql(`UPDATE users SET failed_login_count = 0 WHERE email = $1`, [OWNER.email]);
    });

    it('rotates the session on sign-in, ending the browser’s previous one', async () => {
      const agent = await signIn(OWNER.email, OWNER.password);
      const before = await db.sql('SELECT id FROM sessions');
      await agent.post('/api/auth/login').send({ email: OWNER.email, password: OWNER.password }).expect(200);
      const after = await db.sql('SELECT id FROM sessions');
      expect(after).toHaveLength(before.length); // one replaced, not added
      await agent.get('/api/auth/session').expect(200);
    });

    it('signs out and invalidates the session', async () => {
      const agent = await signIn(OWNER.email, OWNER.password);
      await agent.post('/api/auth/logout').expect(204);
      await agent.get('/api/auth/session').expect(401);
      expect((await audit('auth.logout')).length).toBeGreaterThan(0);
    });

    it('rejects cross-site sign-in attempts (login CSRF)', async () => {
      await request(app).post('/api/auth/login').set('Host', 'test.local').send({ email: OWNER.email, password: OWNER.password }).expect(403);
      await request(app)
        .post('/api/auth/login')
        .set('Host', 'test.local')
        .set('Origin', 'https://evil.example')
        .send({ email: OWNER.email, password: OWNER.password })
        .expect(403);
    });
  });

  describe('rate limiting', () => {
    it('blocks an IP after too many sign-in attempts', async () => {
      const limited = createApp({
        config: testConfig(),
        logger: pino({ level: 'silent' }),
        probeDatabase: dbUp,
        ...servicesFor(db.pool),
        notifiers: [],
        identity,
        authRateLimits: { login: 3, setup: 3, password: 3 },
        version: 'test',
      });
      const attempt = () =>
        request(limited).post('/api/auth/login').set('Host', 'test.local').set('Origin', ORIGIN).send({ email: 'nobody@velluto.test', password: 'whatever it is' });
      for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(401);
      const blocked = await attempt();
      expect(blocked.status).toBe(429);
      expect(blocked.body.error).toMatch(/Too many attempts/);
    });
  });

  describe('lockout', () => {
    it('locks the account after 5 failures, even for the right password, then recovers', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { id } = await createUser(owner, { email: 'locky@velluto.test', fullName: 'Lou Locky', role: 'sales' }, 'pantry shelves in maple');
      for (let i = 0; i < 5; i++) await browser().post('/api/auth/login').send({ email: 'locky@velluto.test', password: 'wrong guess number ' + i }).expect(401);
      await browser().post('/api/auth/login').send({ email: 'locky@velluto.test', password: 'pantry shelves in maple' }).expect(401);

      const users = await owner.get('/api/users').expect(200);
      expect(users.body.items.find((u: { id: string }) => u.id === id).locked).toBe(true);
      expect((await audit('auth.login.locked')).length).toBe(1);

      await db.sql(`UPDATE users SET locked_until = now() - interval '1 second' WHERE id = $1`, [id]);
      await browser().post('/api/auth/login').send({ email: 'locky@velluto.test', password: 'pantry shelves in maple' }).expect(200);
    });
  });

  describe('sessions', () => {
    it('expire when idle, and the stale cookie is cleared', async () => {
      const agent = await signIn(OWNER.email, OWNER.password);
      await db.sql(`UPDATE sessions SET idle_expires_at = now() - interval '1 second'`);
      const res = await agent.get('/api/auth/session').expect(401);
      expect(res.headers['set-cookie']![0]).toMatch(/^vg_session=;/);
    });

    it('record activity at most every few minutes', async () => {
      const agent = await signIn(OWNER.email, OWNER.password);
      await db.sql(`UPDATE sessions SET last_seen_at = now() - interval '10 minutes', idle_expires_at = now() + interval '1 hour'`);
      await agent.get('/api/auth/session').expect(200);
      const [fresh] = await db.sql<{ recent: boolean; extended: boolean }>(
        `SELECT bool_or(last_seen_at > now() - interval '1 minute') AS recent, bool_or(idle_expires_at > now() + interval '7 hours 59 minutes') AS extended FROM sessions`,
      );
      expect(fresh).toEqual({ recent: true, extended: true });
    });

    it('follow the company policy: 8 hours idle, 24 hours at most', async () => {
      await db.sql('DELETE FROM sessions');
      await signIn(OWNER.email, OWNER.password);
      const [s] = await db.sql<{ idle: number; absolute: number }>(
        `SELECT round(extract(epoch FROM idle_expires_at - created_at) / 60)::int AS idle, round(extract(epoch FROM absolute_expires_at - created_at) / 60)::int AS absolute FROM sessions`,
      );
      expect(s).toEqual({ idle: 8 * 60, absolute: 24 * 60 });
    });

    it('are purged by housekeeping once expired', async () => {
      await signIn(OWNER.email, OWNER.password);
      await db.sql(`UPDATE sessions SET absolute_expires_at = now() - interval '1 second', idle_expires_at = now() - interval '1 second'`);
      const purged = await identity.purgeExpired();
      expect(purged.sessions).toBeGreaterThan(0);
      expect(await db.sql('SELECT 1 FROM sessions')).toHaveLength(0);
    });
  });

  describe('permissions', () => {
    it('hides user management and the audit log from roles without access', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent: sales } = await createUser(owner, { email: 'sam@velluto.test', fullName: 'Sam Sales', role: 'sales' }, 'shaker doors with brass pulls');
      const session = await sales.get('/api/auth/session').expect(200);
      expect(session.body.permissions).toEqual(['leads:read', 'leads:write', 'marketing:read', 'customers:read', 'customers:write', 'pipeline:read', 'pipeline:write', 'estimates:read', 'estimates:write', 'projects:read', 'invoices:read']);
      await sales.get('/api/users').expect(403);
      await sales.post('/api/users').send({ email: 'x@velluto.test', fullName: 'X', role: 'owner' }).expect(403);
      await sales.get('/api/audit-events').expect(403);
    });

    it('lets administrators manage staff but not owners', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent: admin } = await createUser(owner, { email: 'ada@velluto.test', fullName: 'Ada Admin', role: 'admin' }, 'floating shelves over the sink');
      const ownerId = (await owner.get('/api/auth/session')).body.user.id;

      await admin.post('/api/users').send({ email: 'new-owner@velluto.test', fullName: 'Nope', role: 'owner' }).expect(403);
      await admin.patch(`/api/users/${ownerId}`).send({ fullName: 'Renamed Owner' }).expect(403);
      await admin.post(`/api/users/${ownerId}/setup-link`).expect(403);
      await admin.post(`/api/users/${ownerId}/revoke-sessions`).expect(403);

      const created = await admin.post('/api/users').send({ email: 'pat@velluto.test', fullName: 'Pat PM', role: 'project_manager' }).expect(201);
      await admin.patch(`/api/users/${created.body.user.id}`).send({ role: 'owner' }).expect(403);
      const updated = await admin.patch(`/api/users/${created.body.user.id}`).send({ role: 'field' }).expect(200);
      expect(updated.body.role).toBe('field');
    });
  });

  describe('managing users', () => {
    it('validates input and refuses duplicate emails', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const bad = await owner.post('/api/users').send({ email: 'nope', fullName: '', role: 'wizard' }).expect(422);
      expect(Object.keys(bad.body.fieldErrors).sort()).toEqual(['email', 'fullName', 'role']);
      await owner.post('/api/users').send({ email: 'DUPE@velluto.test', fullName: 'Dupe One', role: 'sales' }).expect(201);
      const dupe = await owner.post('/api/users').send({ email: 'dupe@velluto.test', fullName: 'Dupe Two', role: 'sales' }).expect(409);
      expect(dupe.body.fieldErrors.email).toMatch(/already exists/);
    });

    it("prevents changing one's own role or disabling oneself", async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const me = (await owner.get('/api/auth/session')).body.user.id;
      await owner.patch(`/api/users/${me}`).send({ role: 'admin' }).expect(403);
      await owner.patch(`/api/users/${me}`).send({ status: 'disabled' }).expect(403);
      const renamed = await owner.patch(`/api/users/${me}`).send({ fullName: 'Olivia Owner' }).expect(200);
      expect(renamed.body.role).toBe('owner');
    });

    it('disabling signs the person out at once and blocks sign-in; enabling restores access', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent, id } = await createUser(owner, { email: 'dana@velluto.test', fullName: 'Dana Field', role: 'field' }, 'measure twice cut once always');
      await agent.get('/api/auth/session').expect(200);

      const disabled = await owner.patch(`/api/users/${id}`).send({ status: 'disabled' }).expect(200);
      expect(disabled.body.status).toBe('disabled');
      await agent.get('/api/auth/session').expect(401);
      await browser().post('/api/auth/login').send({ email: 'dana@velluto.test', password: 'measure twice cut once always' }).expect(401);
      await owner.post(`/api/users/${id}/setup-link`).expect(409);

      const enabled = await owner.patch(`/api/users/${id}`).send({ status: 'active' }).expect(200);
      expect(enabled.body.status).toBe('active');
      await signIn('dana@velluto.test', 'measure twice cut once always');

      const [event] = (await audit('user.updated')).filter((e) => (e.details.changes as Record<string, unknown>)?.status);
      expect(event?.details.changes).toEqual({ status: { from: 'active', to: 'disabled' } });
    });

    it('changing a role ends the person’s sessions', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent, id } = await createUser(owner, { email: 'roy@velluto.test', fullName: 'Roy Role', role: 'sales' }, 'tall pantry with pull out drawers');
      await owner.patch(`/api/users/${id}`).send({ role: 'bookkeeper' }).expect(200);
      await agent.get('/api/auth/session').expect(401);
    });

    it('a reset link replaces the password and ends existing sessions', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent, id } = await createUser(owner, { email: 'rita@velluto.test', fullName: 'Rita Reset', role: 'sales' }, 'old passphrase for the laundry');
      const first = await owner.post(`/api/users/${id}/setup-link`).expect(200);
      const second = await owner.post(`/api/users/${id}/setup-link`).expect(200);
      expect(second.body.purpose).toBe('password_reset');
      await browser().post('/api/auth/setup/inspect').send({ token: first.body.token }).expect(404); // superseded

      await browser().post('/api/auth/setup/complete').send({ token: second.body.token, password: 'new passphrase for the laundry' }).expect(200);
      await agent.get('/api/auth/session').expect(401);
      await browser().post('/api/auth/login').send({ email: 'rita@velluto.test', password: 'old passphrase for the laundry' }).expect(401);
      await signIn('rita@velluto.test', 'new passphrase for the laundry');
    });

    it('signs a user out everywhere on request', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent, id } = await createUser(owner, { email: 'eve@velluto.test', fullName: 'Eve Everywhere', role: 'sales' }, 'crown molding above the cabinets');
      const res = await owner.post(`/api/users/${id}/revoke-sessions`).expect(200);
      expect(res.body.sessionsEnded).toBe(1);
      await agent.get('/api/auth/session').expect(401);
    });

    it('serialises owner changes, so concurrent demotions can never remove the last owner', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const second = await createUser(owner, { email: 'owen@velluto.test', fullName: 'Owen Owner', role: 'owner' }, 'two owners walk into a showroom');
      const contextOf = async (agent: ReturnType<typeof browser>): Promise<AuthContext> => {
        const s = (await agent.get('/api/auth/session')).body;
        return { user: s.user, sessionId: 'n/a', expiresAt: new Date(s.expiresAt), permissions: s.permissions };
      };
      const [olivia, owen] = [await contextOf(owner), await contextOf(second.agent)];

      // Transaction 1 (held open): Olivia is demoting Owen and holds the owner lock.
      const tx1 = await db.pool.connect();
      await tx1.query('BEGIN');
      await tx1.query(`SELECT id FROM users WHERE role = 'owner' AND status = 'active' ORDER BY id FOR UPDATE`);

      // Transaction 2: meanwhile Owen tries to demote Olivia. It must wait for the lock...
      let settled = false;
      const tx2 = identity.updateUser(owen, olivia.user.id, { role: 'admin' }, { ip: null, userAgent: null }).finally(() => {
        settled = true;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false);

      // ...and once Owen's demotion commits, it sees Olivia is the last owner and is refused.
      await tx1.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [owen.user.id]);
      await tx1.query('COMMIT');
      tx1.release();
      await expect(tx2).rejects.toMatchObject({ status: 409 });
      expect(await db.sql(`SELECT email FROM users WHERE role = 'owner' AND status = 'active'`)).toEqual([{ email: OWNER.email }]);
    });
  });

  describe('own account', () => {
    it('changes the password only with the current one, and ends other sessions', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { agent: here } = await createUser(owner, { email: 'cal@velluto.test', fullName: 'Cal Change', role: 'sales' }, 'first kitchen island passphrase');
      const elsewhere = await signIn('cal@velluto.test', 'first kitchen island passphrase');

      const wrong = await here.post('/api/auth/password').send({ currentPassword: 'not it at all ok', newPassword: 'second kitchen island passphrase' }).expect(422);
      expect(wrong.body.fieldErrors.currentPassword).toBeDefined();
      const weak = await here.post('/api/auth/password').send({ currentPassword: 'first kitchen island passphrase', newPassword: 'short' }).expect(422);
      expect(weak.body.fieldErrors.newPassword).toMatch(/12 characters/);

      const ok = await here.post('/api/auth/password').send({ currentPassword: 'first kitchen island passphrase', newPassword: 'second kitchen island passphrase' }).expect(200);
      expect(ok.body.otherSessionsEnded).toBe(1);
      await here.get('/api/auth/session').expect(200);
      await elsewhere.get('/api/auth/session').expect(401);
    });

    it('signs out other devices', async () => {
      const a = await signIn(OWNER.email, OWNER.password);
      const b = await signIn(OWNER.email, OWNER.password);
      const res = await a.post('/api/auth/sessions/revoke-others').expect(200);
      expect(res.body.sessionsEnded).toBeGreaterThanOrEqual(1);
      await a.get('/api/auth/session').expect(200);
      await b.get('/api/auth/session').expect(401);
    });
  });

  describe('audit log', () => {
    it('lists events newest first with paging, and never contains secrets', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const page1 = await owner.get('/api/audit-events?limit=5').expect(200);
      expect(page1.body.items).toHaveLength(5);
      expect(page1.body.nextCursor).toBe(page1.body.items[4].id);
      const page2 = await owner.get(`/api/audit-events?limit=5&before=${page1.body.nextCursor}`).expect(200);
      const ids = [...page1.body.items, ...page2.body.items].map((e: AuditEvent) => Number(e.id));
      expect(ids).toEqual([...ids].sort((x, y) => y - x));

      const all = await db.sql<{ details: unknown }>('SELECT details, user_agent, actor_email FROM audit_events');
      const text = JSON.stringify(all);
      for (const secret of [OWNER.password, 'shaker doors with brass pulls', 'new passphrase for the laundry']) expect(text).not.toContain(secret);
      const created = page1.body.items.concat(page2.body.items).find((e: AuditEvent) => e.targetType === 'user' && e.targetLabel);
      expect(created?.targetLabel).toMatch(/<.+@velluto\.test>$/);
    });

    it('cannot be altered, even directly in the database', async () => {
      await expect(db.sql(`UPDATE audit_events SET action = 'auth.tampered'`)).rejects.toThrow(/append-only/);
      await expect(db.sql('DELETE FROM audit_events')).rejects.toThrow(/append-only/);
    });
  });

  describe('password hashes', () => {
    it('upgrade to the current cost on the next sign-in', async () => {
      const owner = await signIn(OWNER.email, OWNER.password);
      const { id } = await createUser(owner, { email: 'up@velluto.test', fullName: 'Una Upgrade', role: 'sales' }, 'cabinet crown molding upgrade');
      const { hashPassword } = await import('../src/identity/password.js');
      await db.sql('UPDATE users SET password_hash = $2 WHERE id = $1', [id, await hashPassword('cabinet crown molding upgrade', { logN: 9, r: 8, p: 3 })]);
      await signIn('up@velluto.test', 'cabinet crown molding upgrade');
      const [row] = await db.sql<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [id]);
      expect(row!.password_hash).toMatch(/^\$scrypt\$ln=10,/);
    });
  });
});
