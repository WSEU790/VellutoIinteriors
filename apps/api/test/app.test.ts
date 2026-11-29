import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GENERIC_SERVER_ERROR } from '../src/middleware/errors.js';
import { InMemoryLeadRepository, dbDown, makeApp, testConfig } from './helpers.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('health checks', () => {
  it('GET /api/health/live answers 200 without touching the database', async () => {
    let probed = false;
    const { app } = makeApp({
      probeDatabase: async () => {
        probed = true;
        return { status: 'up', latencyMs: 1 };
      },
    });
    const res = await request(app).get('/api/health/live').expect(200);
    expect(res.body).toEqual({ status: 'ok', timestamp: expect.any(String) });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(probed).toBe(false);
  });

  it('GET /api/health reports ok when the database is up', async () => {
    const { app } = makeApp();
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body).toEqual({
      status: 'ok',
      service: 'velluto-api',
      version: '9.9.9',
      environment: 'test',
      uptimeSeconds: expect.any(Number),
      timestamp: expect.any(String),
      checks: { database: { status: 'up', latencyMs: 2 } },
    });
    expect(res.body.uptimeSeconds).toBeGreaterThanOrEqual(65);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /api/health answers 503 "degraded" when the database is down', async () => {
    const { app } = makeApp({ probeDatabase: dbDown });
    const res = await request(app).get('/api/health').expect(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.checks.database).toEqual({ status: 'down', latencyMs: null });
  });
});

describe('request ids', () => {
  it('assigns a UUID request id to every response', async () => {
    const res = await request(makeApp().app).get('/api/health/live');
    expect(res.headers['x-request-id']).toMatch(UUID);
  });

  it('keeps a safe incoming X-Request-Id and replaces an unsafe one', async () => {
    const { app } = makeApp();
    const kept = await request(app).get('/api/health/live').set('X-Request-Id', 'nginx-abc123def');
    expect(kept.headers['x-request-id']).toBe('nginx-abc123def');
    const replaced = await request(app).get('/api/health/live').set('X-Request-Id', '<script>alert(1)</script>');
    expect(replaced.headers['x-request-id']).toMatch(UUID);
  });
});

describe('error handling', () => {
  it('returns JSON 404 with the request id for unknown API routes', async () => {
    const res = await request(makeApp().app).get('/api/does-not-exist').expect(404);
    expect(res.body).toEqual({ error: 'Not found', requestId: res.headers['x-request-id'] });
  });

  it('returns 400 for malformed JSON', async () => {
    const res = await request(makeApp().app)
      .patch(`/api/leads/${crypto.randomUUID()}`)
      .set('Content-Type', 'application/json')
      .send('{"status":')
      .expect(400);
    expect(res.body.error).toBe('The request body is not valid JSON.');
  });

  it('returns 413 for oversized JSON bodies', async () => {
    const res = await request(makeApp().app)
      .patch(`/api/leads/${crypto.randomUUID()}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ note: 'x'.repeat(70_000) }))
      .expect(413);
    expect(res.body.error).toBe('The request body is too large.');
  });

  it('hides internal errors from clients, and logs them with the request id', async () => {
    const lines: Record<string, unknown>[] = [];
    const sink = new Writable({
      write(chunk, _enc, done) {
        lines.push(JSON.parse(String(chunk)));
        done();
      },
    });
    const repo = new InMemoryLeadRepository();
    repo.list = async () => {
      throw new Error('connection to 10.0.0.5 refused: password authentication failed');
    };
    const { app } = makeApp({ leadRepository: repo, logger: pino({ level: 'info' }, sink) });

    const res = await request(app).get('/api/leads').set('Authorization', `Bearer ${process.env.ADMIN_API_TOKEN}`).expect(500);
    expect(res.body).toEqual({ error: GENERIC_SERVER_ERROR, requestId: res.headers['x-request-id'] });
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.5');

    const logged = lines.find((l) => l.msg === 'Unhandled error while processing request') as { req?: { id: string }; err?: { message: string } } | undefined;
    expect(logged?.err?.message).toContain('password authentication failed');
    expect(logged?.req?.id).toBe(res.headers['x-request-id']);
  });

  it('never logs Authorization headers', async () => {
    const out: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, done) {
        out.push(String(chunk));
        done();
      },
    });
    const { app } = makeApp({ logger: pino({ level: 'info' }, sink) });
    await request(app).get('/api/leads').set('Authorization', 'Bearer super-secret-token-value-123456');
    expect(out.join('')).not.toContain('super-secret-token-value');
  });
});

describe('request logging', () => {
  function capture() {
    const lines: { msg: string; level: number; req?: { url: string } }[] = [];
    const sink = new Writable({
      write(chunk, _enc, done) {
        lines.push(JSON.parse(String(chunk)));
        done();
      },
    });
    return { lines, logger: pino({ level: 'info' }, sink) };
  }

  it('logs API calls with their full URL, but not successful health probes', async () => {
    const { lines, logger } = capture();
    const { app } = makeApp({ logger });
    await request(app).get('/api/health').expect(200);
    await request(app).get('/api/health/live').expect(200);
    await request(app).get('/api/leads').expect(401);

    expect(lines.map((l) => l.msg)).toEqual(['GET /api/leads 401']);
    expect(lines[0]?.level).toBe(40); // warn
  });

  it('logs a degraded health check as a warning', async () => {
    const { lines, logger } = capture();
    const { app } = makeApp({ logger, probeDatabase: dbDown });
    await request(app).get('/api/health').expect(503);
    expect(lines.find((l) => l.msg === 'GET /api/health 503')?.level).toBe(40);
  });
});

describe('security headers', () => {
  it('sends a strict CSP and hides the framework', async () => {
    const res = await request(makeApp().app).get('/api/health/live');
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('static hosting of the two front ends', () => {
  let root: string;
  let webDistDir: string;
  let adminDistDir: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'velluto-static-'));
    webDistDir = path.join(root, 'web');
    adminDistDir = path.join(root, 'admin');
    await mkdir(path.join(webDistDir, 'assets'), { recursive: true });
    await mkdir(path.join(adminDistDir, 'assets'), { recursive: true });
    await writeFile(path.join(webDistDir, 'index.html'), '<!doctype html><title>website</title>');
    await writeFile(path.join(webDistDir, 'robots.txt'), 'User-agent: *');
    await writeFile(path.join(webDistDir, 'assets', 'site-abc.js'), 'console.log(1)');
    await writeFile(path.join(adminDistDir, 'index.html'), '<!doctype html><title>dashboard</title>');
    await writeFile(path.join(adminDistDir, 'assets', 'app-abc.js'), 'console.log(2)');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const appWith = (dirs: { webDistDir: string; adminDistDir: string }) => makeApp({ config: testConfig({}, dirs) }).app;

  it('serves the website at / with SPA fallback and standard caching', async () => {
    const app = appWith({ webDistDir, adminDistDir });
    const home = await request(app).get('/').expect(200);
    expect(home.text).toContain('website');
    expect(home.headers['cache-control']).toBe('no-cache');
    expect(home.headers['x-robots-tag']).toBeUndefined();

    expect((await request(app).get('/services/custom-kitchen-cabinetry').expect(200)).text).toContain('website');
    expect((await request(app).get('/robots.txt').expect(200)).headers['cache-control']).toBe('public, max-age=3600');
    expect((await request(app).get('/assets/site-abc.js').expect(200)).headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('serves the dashboard at /admin/, never indexed and never cached', async () => {
    const app = appWith({ webDistDir, adminDistDir });
    // The bare path redirects to the canonical base path the dashboard is built for.
    const bare = await request(app).get('/admin').expect(301);
    expect(bare.headers.location).toBe('/admin/');

    for (const url of ['/admin/', '/admin/payments', '/admin/leads/123']) {
      const res = await request(app).get(url).expect(200);
      expect(res.text).toContain('dashboard');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['cache-control']).toBe('no-store');
    }
    const asset = await request(app).get('/admin/assets/app-abc.js').expect(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('answers 404 (not the HTML shell) for missing files, and keeps /api JSON', async () => {
    const app = appWith({ webDistDir, adminDistDir });
    await request(app).get('/images/missing.jpg').expect(404);
    await request(app).get('/admin/assets/missing.js').expect(404);
    const api = await request(app).get('/api/nope').expect(404);
    expect(api.body.error).toBe('Not found');
  });

  it('does not fall back to the website when the dashboard is not built', async () => {
    const app = appWith({ webDistDir, adminDistDir: path.join(root, 'missing') });
    const res = await request(app).get('/admin/payments').expect(404);
    expect(res.text).not.toContain('website');
  });
});
