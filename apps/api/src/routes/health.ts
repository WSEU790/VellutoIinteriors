import { Router } from 'express';
import type { DependencyCheck, HealthResponse, LivenessResponse } from '@velluto/shared';

export interface HealthDeps {
  probeDatabase: () => Promise<DependencyCheck>;
  version: string;
  environment: string;
  /** `Date.now()` when the process started. */
  startedAt: number;
}

/**
 * GET /api/health/live  → 200 while the process is running (liveness).
 * GET /api/health       → 200 when every dependency is up, 503 otherwise (readiness).
 *
 * Responses never include hostnames, connection strings or error details;
 * failures are logged server-side by the probe.
 */
export function healthRouter(deps: HealthDeps) {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/live', (_req, res) => {
    const body: LivenessResponse = { status: 'ok', timestamp: new Date().toISOString() };
    res.json(body);
  });

  router.get('/', async (_req, res, next) => {
    try {
      const database = await deps.probeDatabase();
      const status = database.status === 'up' ? 'ok' : 'degraded';
      const body: HealthResponse = {
        status,
        service: 'velluto-api',
        version: deps.version,
        environment: deps.environment,
        uptimeSeconds: Math.floor((Date.now() - deps.startedAt) / 1000),
        timestamp: new Date().toISOString(),
        checks: { database },
      };
      res.status(status === 'ok' ? 200 : 503).json(body);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
