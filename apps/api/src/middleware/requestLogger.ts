import { randomUUID } from 'node:crypto';
import { pinoHttp } from 'pino-http';
import type { Logger } from '../lib/logger.js';

/** Accept a caller's request id only if it is short and harmless to log. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Assigns every request an id (echoed as `X-Request-Id`) and attaches a child
 * logger as `req.log`. Only API calls are access-logged; static asset requests
 * are left to Nginx, and successful health probes are not logged at all.
 */
/**
 * Express rewrites `req.url` to be relative inside mounted routers, so by the
 * time a response is logged it may read "/" — use the original URL instead.
 */
const fullUrl = (req: { url?: string; originalUrl?: string }) => req.originalUrl ?? req.url ?? '';

export function requestLogger(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId(req, res) {
      const incoming = req.headers['x-request-id'];
      const id = typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    autoLogging: { ignore: (req) => !fullUrl(req).startsWith('/api') },
    customLogLevel(req, res, err) {
      const isHealth = fullUrl(req).startsWith('/api/health');
      if (isHealth) return res.statusCode < 400 ? 'silent' : 'warn'; // the probe logs the cause itself
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    customSuccessMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${fullUrl(req)} ${res.statusCode}`,
    serializers: {
      req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
  });
}
