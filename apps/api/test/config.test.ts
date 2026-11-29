import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config/env.js';

const ROOT = path.resolve('/srv/app');

describe('loadConfig', () => {
  it('applies safe defaults for an empty environment', () => {
    const c = loadConfig({}, ROOT);
    expect(c).toMatchObject({
      nodeEnv: 'development',
      isProd: false,
      port: 3001,
      logLevel: 'debug',
      trustProxy: 'loopback',
      corsOrigins: [],
      databaseUrl: undefined,
      databasePoolMax: 10,
      uploadMaxFiles: 6,
      uploadMaxBytes: 10 * 1024 * 1024,
    });
    expect(c.migrationsDir).toBe(path.join(ROOT, 'db', 'migrations'));
    expect(c.webDistDir).toBe(path.join(ROOT, 'apps', 'web', 'dist'));
    expect(c.adminDistDir).toBe(path.join(ROOT, 'apps', 'admin', 'dist'));
    expect(c.storageDir).toBe(path.join(ROOT, 'storage'));
  });

  it('parses and coerces production values', () => {
    const c = loadConfig(
      {
        NODE_ENV: 'production',
        PORT: '8080',
        HOST: '127.0.0.1',
        DATABASE_URL: 'postgres://velluto:secret@127.0.0.1:5432/velluto',
        DATABASE_POOL_MAX: '20',
        CORS_ORIGINS: 'https://a.example, https://b.example ,',
        TRUST_PROXY: '1',
        UPLOAD_MAX_MB: '2.5',
        STORAGE_DIR: '/srv/velluto/storage',
        BUSINESS_TIMEZONE: 'America/Chicago',
      },
      ROOT,
    );
    expect(c).toMatchObject({
      isProd: true,
      port: 8080,
      host: '127.0.0.1',
      logLevel: 'info',
      databasePoolMax: 20,
      corsOrigins: ['https://a.example', 'https://b.example'],
      trustProxy: 1,
      uploadMaxBytes: Math.round(2.5 * 1024 * 1024),
      storageDir: path.resolve('/srv/velluto/storage'),
      businessTimeZone: 'America/Chicago',
      warnings: [],
    });
  });

  it('treats blank values as unset', () => {
    const c = loadConfig({ PORT: '', DATABASE_URL: '  ', LEAD_WEBHOOK_URL: '' }, ROOT);
    expect(c.port).toBe(3001);
    expect(c.databaseUrl).toBeUndefined();
    expect(c.webhookUrl).toBeUndefined();
  });

  it('parses boolean TRUST_PROXY values', () => {
    expect(loadConfig({ TRUST_PROXY: 'true' }, ROOT).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: 'false' }, ROOT).trustProxy).toBe(false);
  });

  it('rejects invalid values with a readable message naming each variable', () => {
    let error: unknown;
    try {
      loadConfig({ PORT: '99999', DATABASE_URL: 'mysql://nope', NODE_ENV: 'staging', LEAD_WEBHOOK_URL: 'ftp://x', BUSINESS_TIMEZONE: 'Mars/Olympus' }, ROOT);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const message = (error as ConfigError).message;
    for (const key of ['PORT', 'DATABASE_URL', 'NODE_ENV', 'LEAD_WEBHOOK_URL', 'BUSINESS_TIMEZONE']) expect(message).toContain(key);
    expect(message).not.toContain('mysql://nope'); // values are never echoed
  });

  it('warns about deprecated and weak settings without failing', () => {
    const c = loadConfig({ STATIC_DIR: './dist', ADMIN_API_TOKEN: 'anything', LEAD_STORAGE: 'json' }, ROOT);
    expect(c.warnings).toHaveLength(3);
    expect(c.warnings.join(' ')).toMatch(/STATIC_DIR is no longer used/);
    expect(c.warnings.join(' ')).toMatch(/ADMIN_API_TOKEN is no longer used/);
    expect(c.warnings.join(' ')).toMatch(/LEAD_STORAGE is no longer used.*import-json/);
  });
});
