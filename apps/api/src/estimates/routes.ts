import { Router } from 'express';
import { noStore, requestMeta, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import {
  acceptSchema,
  catalogCreateSchema,
  catalogListSchema,
  catalogUpdateSchema,
  declineSchema,
  draftSchema,
  estimateCreateSchema,
  estimateListSchema,
  issueSchema,
  settingsUpdateSchema,
  voidSchema,
} from './schemas.js';
import type { EstimateService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The price catalogue under /api/catalog (see docs/ESTIMATES.md). */
export function catalogRouter(estimates: EstimateService) {
  const router = Router();
  router.use(noStore());
  router.get(
    '/',
    requirePermission('estimates:read'),
    handle(async (req, res) => {
      res.json({ items: await estimates.catalog(parse(catalogListSchema, req.query)) });
    }),
  );
  router.post(
    '/',
    requirePermission('estimates:manage'),
    handle(async (req, res) => {
      res.status(201).json(await estimates.createCatalogItem(req.auth!, parse(catalogCreateSchema, req.body), requestMeta(req)));
    }),
  );
  router.patch(
    '/:id',
    requirePermission('estimates:manage'),
    handle(async (req, res) => {
      if (!UUID.test(req.params.id!)) throw new HttpError(404, 'Catalogue item not found.');
      res.json(await estimates.updateCatalogItem(req.auth!, req.params.id!, parse(catalogUpdateSchema, req.body), requestMeta(req)));
    }),
  );
  return router;
}

/** Estimates under /api/estimates (see docs/ESTIMATES.md). */
export function estimatesRouter(estimates: EstimateService, renderPdf?: (id: string, version: number) => Promise<{ buffer: Buffer; filename: string }>) {
  const router = Router();
  router.use(noStore());

  router.get(
    '/settings',
    requirePermission('estimates:read'),
    handle(async (_req, res) => {
      res.json(await estimates.settings());
    }),
  );
  router.put(
    '/settings',
    requirePermission('estimates:manage'),
    handle(async (req, res) => {
      res.json(await estimates.updateSettings(req.auth!, parse(settingsUpdateSchema, req.body), requestMeta(req)));
    }),
  );

  router.get(
    '/',
    requirePermission('estimates:read'),
    handle(async (req, res) => {
      res.json(await estimates.list(parse(estimateListSchema, req.query)));
    }),
  );
  router.post(
    '/',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.status(201).json(await estimates.create(req.auth!, parse(estimateCreateSchema, req.body), requestMeta(req)));
    }),
  );

  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Estimate not found.')));
  const versionOf = (raw: string | undefined) => {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) throw new HttpError(404, 'Estimate version not found.');
    return n;
  };

  router.get(
    '/:id',
    requirePermission('estimates:read'),
    handle(async (req, res) => {
      res.json(await estimates.get(req.params.id!));
    }),
  );
  router.get(
    '/:id/versions/:version',
    requirePermission('estimates:read'),
    handle(async (req, res) => {
      res.json(await estimates.version(req.params.id!, versionOf(req.params.version)));
    }),
  );
  router.put(
    '/:id/draft',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.saveDraft(req.auth!, req.params.id!, parse(draftSchema, req.body), requestMeta(req)));
    }),
  );
  router.delete(
    '/:id/draft',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.discardDraft(req.auth!, req.params.id!, requestMeta(req)));
    }),
  );
  router.post(
    '/:id/issue',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.issue(req.auth!, req.params.id!, parse(issueSchema, req.body), requestMeta(req)));
    }),
  );
  router.post(
    '/:id/revise',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.status(201).json(await estimates.revise(req.auth!, req.params.id!, requestMeta(req)));
    }),
  );
  router.post(
    '/:id/accept',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.accept(req.auth!, req.params.id!, parse(acceptSchema, req.body), requestMeta(req)));
    }),
  );
  router.post(
    '/:id/decline',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.decline(req.auth!, req.params.id!, parse(declineSchema, req.body), requestMeta(req)));
    }),
  );
  router.post(
    '/:id/void',
    requirePermission('estimates:write'),
    handle(async (req, res) => {
      res.json(await estimates.void(req.auth!, req.params.id!, parse(voidSchema, req.body), requestMeta(req)));
    }),
  );

  if (renderPdf) {
    router.get(
      '/:id/versions/:version/pdf',
      requirePermission('estimates:read'),
      handle(async (req, res) => {
        const version = versionOf(req.params.version);
        const pdf = await renderPdf(req.params.id!, version);
        await estimates.recordPdf(req.auth!, req.params.id!, version, requestMeta(req));
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${pdf.filename}"`);
        res.setHeader('Cache-Control', 'private, no-store');
        res.send(pdf.buffer);
      }),
    );
  }

  return router;
}
