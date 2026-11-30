import { Router } from 'express';
import type { AssigneesResponse, PipelineStagesResponse } from '@velluto/shared';
import { noStore, requestMeta, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import {
  boardQuerySchema,
  opportunityActivitySchema,
  opportunityCreateSchema,
  opportunityListSchema,
  opportunityUpdateSchema,
  resultsQuerySchema,
  stageCreateSchema,
  stageOrderSchema,
  stageUpdateSchema,
} from './schemas.js';
import type { PipelineService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Stage configuration under /api/pipeline (see docs/PIPELINE.md). */
export function pipelineRouter(pipeline: PipelineService) {
  const router = Router();
  router.use(noStore());

  router.get(
    '/stages',
    requirePermission('pipeline:read'),
    handle(async (_req, res) => {
      const body: PipelineStagesResponse = { items: await pipeline.stages() };
      res.json(body);
    }),
  );

  router.post(
    '/stages',
    requirePermission('pipeline:manage'),
    handle(async (req, res) => {
      res.status(201).json(await pipeline.createStage(req.auth!, parse(stageCreateSchema, req.body), requestMeta(req)));
    }),
  );

  router.put(
    '/stages/order',
    requirePermission('pipeline:manage'),
    handle(async (req, res) => {
      const body: PipelineStagesResponse = { items: await pipeline.reorderStages(req.auth!, parse(stageOrderSchema, req.body).stageIds, requestMeta(req)) };
      res.json(body);
    }),
  );

  router.patch(
    '/stages/:id',
    requirePermission('pipeline:manage'),
    handle(async (req, res) => {
      if (!UUID.test(req.params.id!)) throw new HttpError(404, 'Stage not found.');
      res.json(await pipeline.updateStage(req.auth!, req.params.id!, parse(stageUpdateSchema, req.body), requestMeta(req)));
    }),
  );

  return router;
}

/** Opportunities under /api/opportunities (see docs/PIPELINE.md). */
export function opportunitiesRouter(pipeline: PipelineService) {
  const router = Router();
  router.use(noStore());

  router.get(
    '/',
    requirePermission('pipeline:read'),
    handle(async (req, res) => {
      res.json(await pipeline.list(parse(opportunityListSchema, req.query), req.auth!));
    }),
  );

  router.get(
    '/board',
    requirePermission('pipeline:read'),
    handle(async (req, res) => {
      res.json(await pipeline.board(parse(boardQuerySchema, req.query), req.auth!));
    }),
  );

  router.get(
    '/summary',
    requirePermission('pipeline:read'),
    handle(async (req, res) => {
      res.json(await pipeline.summary(req.auth!));
    }),
  );

  router.get(
    '/results',
    requirePermission('pipeline:read'),
    handle(async (req, res) => {
      res.json(await pipeline.results(parse(resultsQuerySchema, req.query)));
    }),
  );

  router.get(
    '/owners',
    requirePermission('pipeline:read'),
    handle(async (_req, res) => {
      const body: AssigneesResponse = { items: await pipeline.owners() };
      res.json(body);
    }),
  );

  router.post(
    '/',
    requirePermission('pipeline:write'),
    handle(async (req, res) => {
      res.status(201).json(await pipeline.create(req.auth!, parse(opportunityCreateSchema, req.body)));
    }),
  );

  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Opportunity not found.')));

  router.get(
    '/:id',
    requirePermission('pipeline:read'),
    handle(async (req, res) => {
      res.json(await pipeline.get(req.params.id!));
    }),
  );

  router.patch(
    '/:id',
    requirePermission('pipeline:write'),
    handle(async (req, res) => {
      res.json(await pipeline.update(req.auth!, req.params.id!, parse(opportunityUpdateSchema, req.body)));
    }),
  );

  router.post(
    '/:id/activities',
    requirePermission('pipeline:write'),
    handle(async (req, res) => {
      res.status(201).json(await pipeline.logActivity(req.auth!, req.params.id!, parse(opportunityActivitySchema, req.body)));
    }),
  );

  return router;
}
