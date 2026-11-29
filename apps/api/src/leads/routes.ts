import { Router } from 'express';
import type { AssigneesResponse } from '@velluto/shared';
import { noStore, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import { activitySchema, leadUpdateSchema, listQuerySchema, manualLeadSchema } from './schemas.js';
import { convertLeadSchema } from '../customers/schemas.js';
import type { CustomerService } from '../customers/service.js';
import type { LeadService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Staff lead endpoints under /api/leads (signed in; see docs/LEADS.md). */
export function staffLeadsRouter(leads: LeadService, customers: CustomerService) {
  const router = Router();
  router.use(noStore());

  router.get(
    '/',
    requirePermission('leads:read'),
    handle(async (req, res) => {
      res.json(await leads.list(parse(listQuerySchema, req.query), req.auth!));
    }),
  );

  router.get(
    '/summary',
    requirePermission('leads:read'),
    handle(async (req, res) => {
      res.json(await leads.summary(req.auth!));
    }),
  );

  router.get(
    '/assignees',
    requirePermission('leads:read'),
    handle(async (_req, res) => {
      const body: AssigneesResponse = { items: await leads.assignees() };
      res.json(body);
    }),
  );

  router.post(
    '/manual',
    requirePermission('leads:write'),
    handle(async (req, res) => {
      res.status(201).json(await leads.createManual(req.auth!, parse(manualLeadSchema, req.body)));
    }),
  );

  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Lead not found.')));

  router.get(
    '/:id',
    requirePermission('leads:read'),
    handle(async (req, res) => {
      res.json(await leads.get(req.params.id!));
    }),
  );

  router.patch(
    '/:id',
    requirePermission('leads:write'),
    handle(async (req, res) => {
      res.json(await leads.update(req.auth!, req.params.id!, parse(leadUpdateSchema, req.body)));
    }),
  );

  router.post(
    '/:id/activities',
    requirePermission('leads:write'),
    handle(async (req, res) => {
      res.status(201).json(await leads.logActivity(req.auth!, req.params.id!, parse(activitySchema, req.body)));
    }),
  );

  // Link the lead to a new or existing customer (docs/CUSTOMERS.md).
  router.post(
    '/:id/convert',
    requirePermission('leads:write'),
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.json(await customers.convertLead(req.auth!, req.params.id!, parse(convertLeadSchema, req.body)));
    }),
  );

  router.get(
    '/:id/attachments/:attachmentId',
    requirePermission('leads:read'),
    handle(async (req, res, next) => {
      const attachmentId = req.params.attachmentId!;
      if (!UUID.test(attachmentId)) throw new HttpError(404, 'Attachment not found.');
      const file = await leads.attachment(req.params.id!, attachmentId);
      const asciiName = file.originalName.replace(/[^\x20-\x7e]|["\\]/g, '_');
      res.sendFile(
        file.filePath,
        {
          headers: {
            'Content-Type': file.mimeType,
            'Cache-Control': 'private, max-age=300',
            'Content-Disposition': `inline; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
          },
        },
        (err) => {
          if (err) next((err as NodeJS.ErrnoException).code === 'ENOENT' ? new HttpError(404, 'The photo file is missing.') : err);
        },
      );
    }),
  );

  return router;
}
