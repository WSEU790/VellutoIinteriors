import { Router } from 'express';
import type { CustomerMatchesResponse, CustomerOwnersResponse } from '@velluto/shared';
import { noStore, requirePermission } from '../identity/http.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';
import {
  customerActivitySchema,
  customerCreateSchema,
  customerListSchema,
  customerUpdateSchema,
  matchesQuerySchema,
  propertySchema,
  propertyUpdateSchema,
} from './schemas.js';
import type { CustomerService } from './service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Customer endpoints under /api/customers (signed in; see docs/CUSTOMERS.md). */
export function customersRouter(customers: CustomerService) {
  const router = Router();
  router.use(noStore());

  router.get(
    '/',
    requirePermission('customers:read'),
    handle(async (req, res) => {
      res.json(await customers.list(parse(customerListSchema, req.query)));
    }),
  );

  router.get(
    '/matches',
    requirePermission('customers:read'),
    handle(async (req, res) => {
      const body: CustomerMatchesResponse = { items: await customers.matches(parse(matchesQuerySchema, req.query)) };
      res.json(body);
    }),
  );

  router.get(
    '/owners',
    requirePermission('customers:read'),
    handle(async (_req, res) => {
      const body: CustomerOwnersResponse = { items: await customers.owners() };
      res.json(body);
    }),
  );

  router.post(
    '/',
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.status(201).json(await customers.create(req.auth!, parse(customerCreateSchema, req.body)));
    }),
  );

  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Customer not found.')));
  router.param('propertyId', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'Property not found.')));

  router.get(
    '/:id',
    requirePermission('customers:read'),
    handle(async (req, res) => {
      res.json(await customers.get(req.params.id!));
    }),
  );

  router.patch(
    '/:id',
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.json(await customers.update(req.auth!, req.params.id!, parse(customerUpdateSchema, req.body)));
    }),
  );

  router.post(
    '/:id/activities',
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.status(201).json(await customers.logActivity(req.auth!, req.params.id!, parse(customerActivitySchema, req.body)));
    }),
  );

  router.post(
    '/:id/properties',
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.status(201).json(await customers.addProperty(req.auth!, req.params.id!, parse(propertySchema, req.body)));
    }),
  );

  router.patch(
    '/:id/properties/:propertyId',
    requirePermission('customers:write'),
    handle(async (req, res) => {
      res.json(await customers.updateProperty(req.auth!, req.params.id!, req.params.propertyId!, parse(propertyUpdateSchema, req.body)));
    }),
  );

  return router;
}
