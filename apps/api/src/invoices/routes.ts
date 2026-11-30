import { Router, type Response } from 'express';
import { noStore, requestMeta, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import { reasonSchema } from '../projects/schemas.js';
import {
  allocationSchema,
  billingSettingsSchema,
  invoiceCreateSchema,
  invoiceDraftSchema,
  invoiceIssueSchema,
  invoiceListSchema,
  paymentListSchema,
  statementSchema,
} from './schemas.js';
import type { InvoiceService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (message: string) => (_req: unknown, _res: unknown, next: (err?: unknown) => void, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, message));

function sendPdf(res: Response, download: boolean, pdf: { buffer: Buffer; filename: string }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${pdf.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf.buffer);
}

/** Invoices under /api/invoices (see docs/INVOICES.md). */
export function invoicesRouter(invoices: InvoiceService) {
  const router = Router();
  router.use(noStore());
  const read = requirePermission('invoices:read');
  const write = requirePermission('invoices:write');

  router.get('/', read, handle(async (req, res) => void res.json(await invoices.list(parse(invoiceListSchema, req.query)))));
  router.get('/summary', read, handle(async (_req, res) => void res.json(await invoices.summary())));
  router.param('id', uuidParam('Invoice not found.'));
  router.get('/:id', read, handle(async (req, res) => void res.json(await invoices.get(req.params.id!))));
  router.put('/:id', write, handle(async (req, res) => void res.json(await invoices.save(req.auth!, req.params.id!, parse(invoiceDraftSchema, req.body), requestMeta(req)))));
  router.post('/:id/issue', write, handle(async (req, res) => void res.json(await invoices.issue(req.auth!, req.params.id!, parse(invoiceIssueSchema, req.body), requestMeta(req)))));
  router.post(
    '/:id/void',
    write,
    handle(async (req, res) => void res.json(await invoices.void(req.auth!, req.params.id!, parse(reasonSchema('Say why the invoice is void.'), req.body).reason, requestMeta(req)))),
  );
  router.get('/:id/pdf', read, handle(async (req, res) => sendPdf(res, req.query.download === '1', await invoices.pdf(req.auth!, req.params.id!, requestMeta(req)))));
  return router;
}

/** Drafting an invoice from a project's billing schedule: POST /api/projects/:id/invoices. */
export function projectInvoicesRouter(invoices: InvoiceService) {
  const router = Router();
  router.use(noStore());
  router.param('id', uuidParam('Project not found.'));
  router.post(
    '/:id/invoices',
    requirePermission('invoices:write'),
    handle(async (req, res) => void res.status(201).json(await invoices.create(req.auth!, req.params.id!, parse(invoiceCreateSchema, req.body), requestMeta(req)))),
  );
  return router;
}

/** Payments across projects, allocations and receipts under /api/payments. */
export function paymentsRouter(invoices: InvoiceService) {
  const router = Router();
  router.use(noStore());
  router.get('/', requirePermission('invoices:read'), handle(async (req, res) => void res.json(await invoices.payments(parse(paymentListSchema, req.query)))));
  router.param('id', uuidParam('Payment not found.'));
  router.param('allocationId', uuidParam('Allocation not found.'));
  router.get('/:id', requirePermission('invoices:read'), handle(async (req, res) => void res.json(await invoices.payment(req.params.id!))));
  router.post(
    '/:id/allocations',
    requirePermission('payments:write'),
    handle(async (req, res) => void res.json(await invoices.allocate(req.auth!, req.params.id!, parse(allocationSchema, req.body), requestMeta(req)))),
  );
  router.post(
    '/:id/allocations/:allocationId/void',
    requirePermission('payments:write'),
    handle(
      async (req, res) =>
        void res.json(await invoices.unallocate(req.auth!, req.params.id!, req.params.allocationId!, parse(reasonSchema('Say why the payment is removed from this invoice.'), req.body).reason, requestMeta(req))),
    ),
  );
  router.get('/:id/receipt', requirePermission('invoices:read'), handle(async (req, res) => sendPdf(res, req.query.download === '1', await invoices.receiptPdf(req.auth!, req.params.id!, requestMeta(req)))));
  return router;
}

/** Customer statements: /api/customers/:id/statement (and /pdf). */
export function statementsRouter(invoices: InvoiceService) {
  const router = Router();
  router.use(noStore());
  router.param('id', uuidParam('Customer not found.'));
  router.get('/:id/statement', requirePermission('invoices:read'), handle(async (req, res) => void res.json(await invoices.statement(req.params.id!, parse(statementSchema, req.query)))));
  router.get(
    '/:id/statement/pdf',
    requirePermission('invoices:read'),
    handle(async (req, res) => sendPdf(res, req.query.download === '1', await invoices.statementPdf(req.auth!, req.params.id!, parse(statementSchema, req.query), requestMeta(req)))),
  );
  return router;
}

/** Billing settings under /api/billing. */
export function billingRouter(invoices: InvoiceService) {
  const router = Router();
  router.use(noStore());
  router.get('/settings', requirePermission('invoices:read'), handle(async (_req, res) => void res.json(await invoices.settings())));
  router.put('/settings', requirePermission('invoices:write'), handle(async (req, res) => void res.json(await invoices.updateSettings(req.auth!, parse(billingSettingsSchema, req.body), requestMeta(req)))));
  return router;
}
