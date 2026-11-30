import { existsSync } from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import type { DependencyCheck } from '@velluto/shared';
import type { Config } from './config/env.js';
import type { Logger } from './lib/logger.js';
import type { CustomerService } from './customers/service.js';
import { customersRouter } from './customers/routes.js';
import type { PipelineService } from './pipeline/service.js';
import type { EstimateService } from './estimates/service.js';
import { catalogRouter, estimatesRouter } from './estimates/routes.js';
import type { ProjectService } from './projects/service.js';
import { projectsRouter, vendorsRouter } from './projects/routes.js';
import type { InvoiceService } from './invoices/service.js';
import { billingRouter, invoicesRouter, paymentsRouter, projectInvoicesRouter, statementsRouter } from './invoices/routes.js';
import { opportunitiesRouter, pipelineRouter } from './pipeline/routes.js';
import type { LeadService } from './leads/service.js';
import type { MarketingService } from './marketing/service.js';
import { marketingRouter } from './marketing/routes.js';
import type { LeadNotifier } from './notifications/notifier.js';
import type { IdentityService } from './identity/service.js';
import { loadSession, protectMutations } from './identity/http.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { healthRouter } from './routes/health.js';
import { publicLeadsRouter } from './leads/intake.js';
import { staffLeadsRouter } from './leads/routes.js';
import { authRouter, type AuthRateLimits } from './routes/auth.js';
import { auditRouter, usersRouter } from './routes/users.js';

export interface AppDeps {
  config: Config;
  logger: Logger;
  probeDatabase: () => Promise<DependencyCheck>;
  leads: LeadService;
  marketing: MarketingService;
  customers: CustomerService;
  pipeline: PipelineService;
  estimates: EstimateService;
  projects: ProjectService;
  invoices: InvoiceService;
  notifiers: LeadNotifier[];
  identity: IdentityService;
  /** Override sign-in rate limits (tests only; production uses the defaults). */
  authRateLimits?: AuthRateLimits;
  version: string;
  /** `Date.now()` at process start; defaults to now. */
  startedAt?: number;
}

const IMMUTABLE = 'public, max-age=31536000, immutable';

/**
 * Serves a built single-page app from `dir` under `mountPath`, with an
 * index.html fallback for client-side routes. Paths with a file extension
 * that don't exist get a 404 rather than the HTML shell.
 */
function mountSpa(app: Express, mountPath: string, dir: string, opts: { private: boolean }): boolean {
  const indexFile = path.join(dir, 'index.html');
  if (!existsSync(indexFile)) return false;
  const router = express.Router();
  const privateHeaders = (res: express.Response) => {
    if (opts.private) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  };
  router.use(
    express.static(dir, {
      index: false,
      setHeaders(res, filePath) {
        privateHeaders(res);
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', IMMUTABLE);
        else res.setHeader('Cache-Control', opts.private ? 'no-cache' : 'public, max-age=3600');
      },
    }),
  );
  router.get('*', (req, res, next) => {
    if (path.extname(req.path)) return next();
    privateHeaders(res);
    res.setHeader('Cache-Control', opts.private ? 'no-store' : 'no-cache');
    res.sendFile(indexFile);
  });
  app.use(mountPath, router);
  return true;
}

/**
 * Builds the Express application. All dependencies are passed in, so tests can
 * run the real middleware stack against fakes without a database or network.
 */
export function createApp(deps: AppDeps): Express {
  const { config } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(requestLogger(deps.logger));
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'blob:'],
          connectSrc: ["'self'"],
          frameAncestors: ["'none'"],
          objectSrc: ["'none'"],
          upgradeInsecureRequests: config.isProd ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  if (config.corsOrigins.length) app.use('/api', cors({ origin: config.corsOrigins }));
  app.use(express.json({ limit: '64kb' }));

  // ---- REST API ----
  app.use(
    '/api/health',
    healthRouter({
      probeDatabase: deps.probeDatabase,
      version: deps.version,
      environment: config.nodeEnv,
      startedAt: deps.startedAt ?? Date.now(),
    }),
  );
  // Public: the website's consultation form (POST /api/leads only).
  app.use('/api/leads', publicLeadsRouter(deps.leads, deps.notifiers, config));

  // Staff endpoints: cookie sessions, CSRF checks, permission checks per route.
  const session = loadSession(deps.identity, config.session);
  const csrf = protectMutations(config.corsOrigins);
  app.use('/api/leads', csrf, session, staffLeadsRouter(deps.leads, deps.customers));
  app.use('/api/customers', csrf, session, customersRouter(deps.customers));
  app.use('/api/customers', csrf, session, statementsRouter(deps.invoices));
  app.use('/api/pipeline', csrf, session, pipelineRouter(deps.pipeline));
  app.use('/api/opportunities', csrf, session, opportunitiesRouter(deps.pipeline));
  app.use('/api/catalog', csrf, session, catalogRouter(deps.estimates));
  app.use('/api/estimates', csrf, session, estimatesRouter(deps.estimates));
  app.use('/api/projects', csrf, session, projectsRouter(deps.projects));
  app.use('/api/projects', csrf, session, projectInvoicesRouter(deps.invoices));
  app.use('/api/invoices', csrf, session, invoicesRouter(deps.invoices));
  app.use('/api/payments', csrf, session, paymentsRouter(deps.invoices));
  app.use('/api/billing', csrf, session, billingRouter(deps.invoices));
  app.use('/api/vendors', csrf, session, vendorsRouter(deps.projects));
  app.use('/api/marketing', csrf, session, marketingRouter(deps.marketing));
  app.use('/api/auth', csrf, session, authRouter(deps.identity, config.session, deps.authRateLimits));
  app.use('/api/users', csrf, session, usersRouter(deps.identity));
  app.use('/api/audit-events', csrf, session, auditRouter(deps.identity));
  app.use('/api', notFoundHandler);

  // ---- Front ends (production builds; in development Vite serves them) ----
  if (!mountSpa(app, '/admin', config.adminDistDir, { private: true })) app.use('/admin', notFoundHandler);
  mountSpa(app, '/', config.webDistDir, { private: false });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
