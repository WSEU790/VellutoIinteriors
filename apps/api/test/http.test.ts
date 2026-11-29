import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { protectMutations, readCookie, setSessionCookie, clearSessionCookie } from '../src/identity/http.js';
import { errorHandler } from '../src/middleware/errors.js';
import { makeApp, testConfig } from './helpers.js';

describe('readCookie', () => {
  it('finds a cookie by exact name', () => {
    expect(readCookie('a=1; vg_session=abc; b=2', 'vg_session')).toBe('abc');
    expect(readCookie('xvg_session=nope; vg_session=yes', 'vg_session')).toBe('yes');
    expect(readCookie('other=1', 'vg_session')).toBeUndefined();
    expect(readCookie(undefined, 'vg_session')).toBeUndefined();
  });
});

describe('session cookie attributes', () => {
  const cookieFrom = async (settings: { cookieName: string; secureCookie: boolean }) => {
    const app = express();
    app.get('/set', (_req, res) => {
      setSessionCookie(res, settings, 'tok', new Date(Date.now() + 3_600_000));
      res.end();
    });
    app.get('/clear', (_req, res) => {
      clearSessionCookie(res, settings);
      res.end();
    });
    return {
      set: (await request(app).get('/set')).headers['set-cookie']![0]!,
      clear: (await request(app).get('/clear')).headers['set-cookie']![0]!,
    };
  };

  it('is HttpOnly, SameSite=Lax and site-wide in development', async () => {
    const { session } = testConfig();
    const { set } = await cookieFrom(session);
    expect(set).toMatch(/^vg_session=tok;/);
    expect(set).toContain('HttpOnly');
    expect(set).toContain('SameSite=Lax');
    expect(set).toContain('Path=/');
    expect(set).not.toContain('Secure');
  });

  it('is Secure with the __Host- prefix in production', async () => {
    const { session } = testConfig({ NODE_ENV: 'production' });
    const { set, clear } = await cookieFrom(session);
    expect(set).toMatch(/^__Host-vg_session=tok;/);
    expect(set).toContain('Secure');
    expect(set).not.toContain('Domain=');
    expect(clear).toMatch(/^__Host-vg_session=;.*Expires=Thu, 01 Jan 1970/);
  });
});

describe('protectMutations (CSRF)', () => {
  const app = express();
  app.use(protectMutations(['https://trusted.example']));
  app.all('/thing', (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);

  it('lets safe methods through without an Origin', async () => {
    await request(app).get('/thing').expect(200);
  });

  it('requires a same-site Origin (or Referer) on state-changing requests', async () => {
    await request(app).post('/thing').set('Host', 'crm.example').send({}).expect(403);
    await request(app).post('/thing').set('Host', 'crm.example').set('Origin', 'https://evil.example').send({}).expect(403);
    await request(app).post('/thing').set('Host', 'crm.example').set('Origin', 'null').send({}).expect(403);
    await request(app).post('/thing').set('Host', 'crm.example').set('Origin', 'http://crm.example').send({}).expect(200);
    await request(app).post('/thing').set('Host', 'crm.example').set('Referer', 'http://crm.example/admin/users').send({}).expect(200);
    await request(app).delete('/thing').set('Host', 'crm.example').set('Origin', 'https://trusted.example').expect(200);
  });

  it('refuses form-encoded bodies, which another site could submit', async () => {
    const res = await request(app)
      .post('/thing')
      .set('Host', 'crm.example')
      .set('Origin', 'http://crm.example')
      .type('form')
      .send('role=owner')
      .expect(415);
    expect(res.body.error).toMatch(/JSON/);
  });
});

describe('staff endpoints without a session', () => {
  it('answer 401 and never reach the database', async () => {
    const { app } = makeApp(); // its identity service fails any query
    await request(app).get('/api/auth/session').expect(401);
    await request(app).get('/api/users').expect(401);
    await request(app).get('/api/audit-events').expect(401);
  });

  it('ignore a malformed session cookie without a database lookup', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/auth/session').set('Cookie', 'vg_session=not-a-real-token').expect(401);
    expect(res.headers['set-cookie']?.[0]).toMatch(/^vg_session=;/); // stale cookie cleared
  });
});
