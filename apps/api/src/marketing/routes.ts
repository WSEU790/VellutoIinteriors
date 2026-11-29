import { Router } from 'express';
import { z } from 'zod';
import { noStore, requestMeta, requireAnyPermission, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import type { MarketingService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const name = (max: number) => z.string().trim().min(1, 'Enter a name.').max(max, `Use at most ${max} characters.`);
const date = z.iso.date({ error: 'Enter a valid date.' }).nullable().optional();
const notes = z
  .string()
  .trim()
  .max(2000)
  .transform((v) => (v === '' ? null : v))
  .nullable()
  .optional();

const sourceCreate = z
  .object({ name: name(80), key: z.string().regex(/^[a-z0-9]+(_[a-z0-9]+)*$/, 'Use lowercase letters, numbers and underscores.').max(40).optional() })
  .strict();
const sourceUpdate = z
  .object({ name: name(80).optional(), active: z.boolean().optional(), sortOrder: z.number().int().min(0).max(10_000).optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });

const code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+([_-][a-z0-9]+)*$/, 'Use lowercase letters, numbers, hyphens and underscores.')
  .max(60);
const spend = z.number().int('Enter whole cents.').min(0, "Spend can't be negative.").max(100_000_000_00);
const campaignCreate = z
  .object({ sourceId: z.uuid({ error: 'Choose a source.' }), name: name(120), code: code.optional(), startsOn: date, endsOn: date, spendCents: spend.optional(), notes })
  .strict();
const campaignUpdate = z
  .object({
    sourceId: z.uuid({ error: 'Choose a source.' }).optional(),
    name: name(120).optional(),
    code: code.optional(),
    startsOn: date,
    endsOn: date,
    spendCents: spend.optional(),
    notes,
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });
const reportQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

/** /api/marketing: lead sources, campaigns and the report. */
export function marketingRouter(marketing: MarketingService) {
  const router = Router();
  router.use(noStore());
  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Not found.')));

  // Lead readers need source and campaign names to show and filter leads.
  const canListAttribution = requireAnyPermission('marketing:read', 'leads:read');
  router.get('/sources', canListAttribution, handle(async (_req, res) => res.json({ items: await marketing.listSources() })));
  router.post(
    '/sources',
    requirePermission('marketing:manage'),
    handle(async (req, res) => res.status(201).json(await marketing.createSource(req.auth!, parse(sourceCreate, req.body), requestMeta(req)))),
  );
  router.patch(
    '/sources/:id',
    requirePermission('marketing:manage'),
    handle(async (req, res) => res.json(await marketing.updateSource(req.auth!, req.params.id!, parse(sourceUpdate, req.body), requestMeta(req)))),
  );

  router.get('/campaigns', canListAttribution, handle(async (_req, res) => res.json({ items: await marketing.listCampaigns() })));
  router.post(
    '/campaigns',
    requirePermission('marketing:manage'),
    handle(async (req, res) => res.status(201).json(await marketing.createCampaign(req.auth!, parse(campaignCreate, req.body), requestMeta(req)))),
  );
  router.patch(
    '/campaigns/:id',
    requirePermission('marketing:manage'),
    handle(async (req, res) => res.json(await marketing.updateCampaign(req.auth!, req.params.id!, parse(campaignUpdate, req.body), requestMeta(req)))),
  );

  router.get('/report', requirePermission('marketing:read'), handle(async (req, res) => res.json(await marketing.report(parse(reportQuery, req.query)))));

  return router;
}
