import { createRequire } from 'node:module';
import pino from 'pino';
import { config, type LogLevel } from '../config/env.js';

export type Logger = pino.Logger;

/** Paths whose values must never be written to logs. */
const REDACT = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.secret',
];

function prettyAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}

/**
 * JSON lines in production (collected by journald), readable colour output in
 * development when pino-pretty is installed.
 */
export function createLogger(opts: { level: LogLevel; pretty: boolean }): Logger {
  return pino({
    level: opts.level,
    base: { service: 'velluto-api', pid: process.pid },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT, censor: '[redacted]' },
    transport: opts.pretty
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname,service' } }
      : undefined,
  });
}

export const logger: Logger = createLogger({
  level: config.logLevel,
  pretty: config.nodeEnv === 'development' && prettyAvailable(),
});
