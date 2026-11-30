import { Router } from 'express';
import { noStore, requestMeta, requireAnyPermission, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import {
  approveSchema,
  budgetSchema,
  changeOrderCreateSchema,
  changeOrderDraftSchema,
  completeSchema,
  costSchema,
  materialCreateSchema,
  materialUpdateSchema,
  memberSchema,
  milestoneCreateSchema,
  milestoneUpdateSchema,
  paymentItemUpdateSchema,
  paymentSchema,
  projectCreateSchema,
  projectListSchema,
  projectStatusSchema,
  projectUpdateSchema,
  reasonSchema,
  rejectSchema,
  reportSchema,
  scheduleCreateSchema,
  scheduleUpdateSchema,
  taskCreateSchema,
  taskReviewSchema,
  taskUpdateSchema,
  updateSchema,
  vendorCreateSchema,
  vendorListSchema,
  vendorUpdateSchema,
} from './schemas.js';
import type { ProjectService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (message: string) => (_req: unknown, _res: unknown, next: (err?: unknown) => void, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, message));

/** Vendors under /api/vendors (see docs/PROJECTS.md). */
export function vendorsRouter(projects: ProjectService) {
  const router = Router();
  router.use(noStore());
  router.get(
    '/',
    requireAnyPermission('projects:read', 'projects:financials'),
    handle(async (req, res) => {
      res.json({ items: await projects.vendors(parse(vendorListSchema, req.query)) });
    }),
  );
  router.post(
    '/',
    requirePermission('projects:write'),
    handle(async (req, res) => {
      res.status(201).json(await projects.createVendor(req.auth!, parse(vendorCreateSchema, req.body), requestMeta(req)));
    }),
  );
  router.param('id', uuidParam('Vendor not found.'));
  router.patch(
    '/:id',
    requirePermission('projects:write'),
    handle(async (req, res) => {
      res.json(await projects.updateVendor(req.auth!, req.params.id!, parse(vendorUpdateSchema, req.body), requestMeta(req)));
    }),
  );
  return router;
}

/** Projects under /api/projects (see docs/PROJECTS.md). */
export function projectsRouter(projects: ProjectService) {
  const router = Router();
  router.use(noStore());
  const viewer = requireAnyPermission('projects:read', 'projects:field');
  const writer = requirePermission('projects:write');
  const meta = requestMeta;

  router.get(
    '/',
    viewer,
    handle(async (req, res) => {
      res.json(await projects.list(req.auth!, parse(projectListSchema, req.query)));
    }),
  );
  router.get(
    '/report',
    requirePermission('projects:financials'),
    handle(async (req, res) => {
      res.json(await projects.report(parse(reportSchema, req.query)));
    }),
  );
  router.get(
    '/people',
    requirePermission('projects:write'),
    handle(async (_req, res) => {
      res.json({ items: await projects.people() });
    }),
  );
  router.post(
    '/',
    writer,
    handle(async (req, res) => {
      res.status(201).json(await projects.create(req.auth!, parse(projectCreateSchema, req.body), meta(req)));
    }),
  );

  router.param('id', uuidParam('Project not found.'));
  for (const name of ['milestoneId', 'taskId', 'entryId', 'materialId', 'itemId', 'paymentId', 'costId', 'userId']) router.param(name, uuidParam('Not found.'));
  router.param('number', (_req, _res, next, raw: string) => {
    const n = Number(raw);
    next(Number.isInteger(n) && n >= 1 && n <= 100_000 ? undefined : new HttpError(404, 'Change order not found.'));
  });

  router.get(
    '/:id',
    viewer,
    handle(async (req, res) => {
      res.json(await projects.get(req.auth!, req.params.id!));
    }),
  );
  router.patch(
    '/:id',
    writer,
    handle(async (req, res) => {
      res.json(await projects.update(req.auth!, req.params.id!, parse(projectUpdateSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/status',
    writer,
    handle(async (req, res) => {
      res.json(await projects.setStatus(req.auth!, req.params.id!, parse(projectStatusSchema, req.body).status, meta(req)));
    }),
  );
  router.post(
    '/:id/complete',
    writer,
    handle(async (req, res) => {
      res.json(await projects.complete(req.auth!, req.params.id!, parse(completeSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/cancel',
    requirePermission('projects:manage'),
    handle(async (req, res) => {
      res.json(await projects.cancel(req.auth!, req.params.id!, parse(reasonSchema('Say why the project is cancelled.'), req.body).reason, meta(req)));
    }),
  );
  router.post(
    '/:id/reopen',
    requirePermission('projects:manage'),
    handle(async (req, res) => {
      res.json(await projects.reopen(req.auth!, req.params.id!, parse(reasonSchema('Say why the project is reopened.'), req.body).reason, meta(req)));
    }),
  );

  // Team, milestones, tasks and schedule.
  router.post(
    '/:id/members',
    writer,
    handle(async (req, res) => {
      res.json(await projects.addMember(req.auth!, req.params.id!, parse(memberSchema, req.body), meta(req)));
    }),
  );
  router.delete(
    '/:id/members/:userId',
    writer,
    handle(async (req, res) => {
      res.json(await projects.removeMember(req.auth!, req.params.id!, req.params.userId!, meta(req)));
    }),
  );
  router.post(
    '/:id/milestones',
    writer,
    handle(async (req, res) => {
      res.json(await projects.addMilestone(req.auth!, req.params.id!, parse(milestoneCreateSchema, req.body), meta(req)));
    }),
  );
  router.patch(
    '/:id/milestones/:milestoneId',
    writer,
    handle(async (req, res) => {
      res.json(await projects.updateMilestone(req.auth!, req.params.id!, req.params.milestoneId!, parse(milestoneUpdateSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/tasks',
    requireAnyPermission('projects:write', 'projects:field'),
    handle(async (req, res) => {
      res.json(await projects.addTask(req.auth!, req.params.id!, parse(taskCreateSchema, req.body), meta(req)));
    }),
  );
  router.patch(
    '/:id/tasks/:taskId',
    requireAnyPermission('projects:write', 'projects:field'),
    handle(async (req, res) => {
      res.json(await projects.updateTask(req.auth!, req.params.id!, req.params.taskId!, parse(taskUpdateSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/tasks/:taskId/review',
    writer,
    handle(async (req, res) => {
      res.json(await projects.reviewTask(req.auth!, req.params.id!, req.params.taskId!, parse(taskReviewSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/schedule',
    writer,
    handle(async (req, res) => {
      res.json(await projects.addVisit(req.auth!, req.params.id!, parse(scheduleCreateSchema, req.body), meta(req)));
    }),
  );
  router.patch(
    '/:id/schedule/:entryId',
    writer,
    handle(async (req, res) => {
      res.json(await projects.updateVisit(req.auth!, req.params.id!, req.params.entryId!, parse(scheduleUpdateSchema, req.body), meta(req)));
    }),
  );

  // Procurement.
  router.post(
    '/:id/materials',
    writer,
    handle(async (req, res) => {
      res.json(await projects.addMaterial(req.auth!, req.params.id!, parse(materialCreateSchema, req.body), meta(req)));
    }),
  );
  router.patch(
    '/:id/materials/:materialId',
    writer,
    handle(async (req, res) => {
      res.json(await projects.updateMaterial(req.auth!, req.params.id!, req.params.materialId!, parse(materialUpdateSchema, req.body), meta(req)));
    }),
  );

  // Change orders.
  router.post(
    '/:id/change-orders',
    writer,
    handle(async (req, res) => {
      res.status(201).json(await projects.createChangeOrder(req.auth!, req.params.id!, parse(changeOrderCreateSchema, req.body), meta(req)));
    }),
  );
  router.get(
    '/:id/change-orders/:number',
    requirePermission('projects:read'),
    handle(async (req, res) => {
      res.json(await projects.getChangeOrder(req.auth!, req.params.id!, Number(req.params.number)));
    }),
  );
  router.put(
    '/:id/change-orders/:number',
    writer,
    handle(async (req, res) => {
      res.json(await projects.saveChangeOrder(req.auth!, req.params.id!, Number(req.params.number), parse(changeOrderDraftSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/change-orders/:number/send',
    writer,
    handle(async (req, res) => {
      res.json(await projects.sendChangeOrder(req.auth!, req.params.id!, Number(req.params.number), meta(req)));
    }),
  );
  router.post(
    '/:id/change-orders/:number/approve',
    writer,
    handle(async (req, res) => {
      res.json(await projects.approveChangeOrder(req.auth!, req.params.id!, Number(req.params.number), parse(approveSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/change-orders/:number/reject',
    writer,
    handle(async (req, res) => {
      res.json(await projects.rejectChangeOrder(req.auth!, req.params.id!, Number(req.params.number), parse(rejectSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/change-orders/:number/void',
    writer,
    handle(async (req, res) => {
      res.json(await projects.voidChangeOrder(req.auth!, req.params.id!, Number(req.params.number), parse(reasonSchema('Say why the change order is void.'), req.body).reason, meta(req)));
    }),
  );
  router.get(
    '/:id/change-orders/:number/pdf',
    requirePermission('projects:read'),
    handle(async (req, res) => {
      const pdf = await projects.changeOrderPdf(req.auth!, req.params.id!, Number(req.params.number), meta(req));
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${pdf.filename}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(pdf.buffer);
    }),
  );

  // Money.
  router.patch(
    '/:id/payment-items/:itemId',
    requireAnyPermission('projects:write', 'payments:write'),
    handle(async (req, res) => {
      res.json(await projects.updatePaymentItem(req.auth!, req.params.id!, req.params.itemId!, parse(paymentItemUpdateSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/payments',
    requirePermission('payments:write'),
    handle(async (req, res) => {
      res.json(await projects.recordPayment(req.auth!, req.params.id!, parse(paymentSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/payments/:paymentId/void',
    requirePermission('payments:write'),
    handle(async (req, res) => {
      res.json(await projects.voidPayment(req.auth!, req.params.id!, req.params.paymentId!, parse(reasonSchema('Say why the payment is void.'), req.body).reason, meta(req)));
    }),
  );
  router.put(
    '/:id/budget',
    requirePermission('projects:financials'),
    handle(async (req, res) => {
      res.json(await projects.setBudgets(req.auth!, req.params.id!, parse(budgetSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/costs',
    requirePermission('projects:financials'),
    handle(async (req, res) => {
      res.json(await projects.recordCost(req.auth!, req.params.id!, parse(costSchema, req.body), meta(req)));
    }),
  );
  router.post(
    '/:id/costs/:costId/void',
    requirePermission('projects:financials'),
    handle(async (req, res) => {
      res.json(await projects.voidCost(req.auth!, req.params.id!, req.params.costId!, parse(reasonSchema('Say why the cost is void.'), req.body).reason, meta(req)));
    }),
  );

  // Progress.
  router.post(
    '/:id/updates',
    requireAnyPermission('projects:write', 'projects:field'),
    handle(async (req, res) => {
      res.json(await projects.postUpdate(req.auth!, req.params.id!, parse(updateSchema, req.body), meta(req)));
    }),
  );

  return router;
}
