import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { projectRoot } from '../lib/paths.js';

/**
 * Environment configuration. Every setting the API reads is declared and
 * validated here once at start-up; nothing else reads `process.env`.
 * See `.env.example` at the repository root for documentation of each value.
 */

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
  TRUST_PROXY: z.string().default('loopback'),
  CORS_ORIGINS: z.string().optional(),
  SITE_URL: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).optional(),

  SESSION_IDLE_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  SESSION_MAX_DAYS: z.coerce.number().int().min(1).max(90).default(7),

  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\/\S+$/, 'must be a postgres:// or postgresql:// connection URL')
    .optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  MIGRATIONS_DIR: z.string().optional(),

  BUSINESS_TIMEZONE: z
    .string()
    .default('America/New_York')
    .refine(isTimeZone, 'must be an IANA time zone such as America/New_York'),
  STORAGE_DIR: z.string().default('./storage'),
  UPLOAD_MAX_FILES: z.coerce.number().int().min(0).max(20).default(6),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(50).default(10),
  LEAD_WEBHOOK_URL: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).optional(),
  LEAD_WEBHOOK_SECRET: z.string().optional(),

  WEB_DIST_DIR: z.string().optional(),
  ADMIN_DIST_DIR: z.string().optional(),
  /** Retired settings, read only to warn about them. */
  STATIC_DIR: z.string().optional(),
  LEAD_STORAGE: z.string().optional(),
  ADMIN_API_TOKEN: z.string().optional(),
});

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export type LogLevel = (typeof LOG_LEVELS)[number];

export interface Config {
  nodeEnv: 'development' | 'test' | 'production';
  isProd: boolean;
  host: string | undefined;
  port: number;
  logLevel: LogLevel;
  trustProxy: boolean | number | string;
  corsOrigins: string[];
  /** Public base URL of the site, used for links printed by the CLI. */
  siteUrl: string | undefined;
  session: {
    cookieName: string;
    secureCookie: boolean;
    idleHours: number;
    maxDays: number;
  };
  /** scrypt cost (log2 N). Production strength everywhere except the test suite. */
  passwordHashLogN: number;
  databaseUrl: string | undefined;
  databasePoolMax: number;
  migrationsDir: string;
  /** Used for "due today" and report date ranges. */
  businessTimeZone: string;
  storageDir: string;
  uploadMaxFiles: number;
  uploadMaxBytes: number;
  webhookUrl: string | undefined;
  webhookSecret: string | undefined;
  webDistDir: string;
  adminDistDir: string;
  /** Non-fatal configuration problems, logged at start-up. */
  warnings: string[];
}

export class ConfigError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration (check your .env file):\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
  }
}

function parseTrustProxy(v: string): boolean | number | string {
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

/** Pure and side-effect free: parses an environment object into a typed config. */
export function loadConfig(source: Record<string, string | undefined>, root = projectRoot()): Config {
  // Treat blank values (`KEY=`) as unset so they fall back to defaults.
  const cleaned = Object.fromEntries(
    Object.entries(source).map(([k, v]) => [k, typeof v === 'string' && v.trim() === '' ? undefined : v?.trim()]),
  );
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`));
  }
  const env = parsed.data;
  const fromRoot = (p: string) => path.resolve(root, p);
  const isProd = env.NODE_ENV === 'production';

  const warnings: string[] = [];
  if (env.STATIC_DIR) warnings.push('STATIC_DIR is no longer used and is ignored. Remove it from .env (the website build now lives in apps/web/dist).');
  if (env.ADMIN_API_TOKEN) warnings.push('ADMIN_API_TOKEN is no longer used: the lead endpoints now require staff sign-in. Remove it from .env.');
  if (env.LEAD_STORAGE) {
    warnings.push(
      'LEAD_STORAGE is no longer used: leads are always stored in PostgreSQL. Remove it from .env.' +
        (env.LEAD_STORAGE === 'json' ? ' Import any JSON-file leads once with: npm run leads -- import-json' : ''),
    );
  }

  return {
    nodeEnv: env.NODE_ENV,
    isProd,
    host: env.HOST,
    port: env.PORT,
    logLevel: env.LOG_LEVEL ?? (env.NODE_ENV === 'test' ? 'silent' : isProd ? 'info' : 'debug'),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    siteUrl: env.SITE_URL?.replace(/\/$/, ''),
    session: {
      // __Host- cookies must be Secure, so the prefix is used only in production (HTTPS).
      cookieName: isProd ? '__Host-vg_session' : 'vg_session',
      secureCookie: isProd,
      idleHours: env.SESSION_IDLE_HOURS,
      maxDays: env.SESSION_MAX_DAYS,
    },
    passwordHashLogN: env.NODE_ENV === 'test' ? 10 : 15,
    databaseUrl: env.DATABASE_URL,
    databasePoolMax: env.DATABASE_POOL_MAX,
    migrationsDir: fromRoot(env.MIGRATIONS_DIR ?? path.join('db', 'migrations')),
    businessTimeZone: env.BUSINESS_TIMEZONE,
    storageDir: fromRoot(env.STORAGE_DIR),
    uploadMaxFiles: env.UPLOAD_MAX_FILES,
    uploadMaxBytes: Math.round(env.UPLOAD_MAX_MB * 1024 * 1024),
    webhookUrl: env.LEAD_WEBHOOK_URL,
    webhookSecret: env.LEAD_WEBHOOK_SECRET,
    webDistDir: fromRoot(env.WEB_DIST_DIR ?? path.join('apps', 'web', 'dist')),
    adminDistDir: fromRoot(env.ADMIN_DIST_DIR ?? path.join('apps', 'admin', 'dist')),
    warnings,
  };
}

// Load the repository-root .env (values already in the environment win, so
// systemd's EnvironmentFile and CI variables take precedence). Tests configure
// the environment explicitly and never read a developer's .env.
if (process.env.NODE_ENV !== 'test') loadDotenv({ path: path.join(projectRoot(), '.env') });

function loadOrExit(): Config {
  try {
    return loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError && process.env.NODE_ENV !== 'test') {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

export const config: Config = loadOrExit();
