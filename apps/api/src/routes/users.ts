import { Router } from 'express';
import { z } from 'zod';
import { ROLES, type UsersResponse } from '@velluto/shared';
import { noStore, requestMeta, requirePermission } from '../identity/http.js';
import type { IdentityService } from '../identity/service.js';
import { HttpError } from '../middleware/errors.js';
import { handle, parse } from '../middleware/validate.js';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));
const fullName = z.string().trim().min(1, 'Enter a name.').max(120, 'Use at most 120 characters.');
const role = z.enum(ROLES, { error: 'Choose a role.' });

const createSchema = z.object({ email, fullName, role }).strict();
const updateSchema = z
  .object({
    email: email.optional(),
    fullName: fullName.optional(),
    role: role.optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update.' });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** /api/users: staff account management (owners and administrators). */
export function usersRouter(identity: IdentityService) {
  const router = Router();
  router.use(noStore());
  router.param('id', (_req, _res, next, id: string) => next(UUID.test(id) ? undefined : new HttpError(404, 'User not found.')));

  router.get(
    '/',
    requirePermission('users:read'),
    handle(async (_req, res) => {
      const body: UsersResponse = { items: await identity.listUsers() };
      res.json(body);
    }),
  );

  router.post(
    '/',
    requirePermission('users:manage'),
    handle(async (req, res) => {
      res.status(201).json(await identity.createUser(req.auth!, parse(createSchema, req.body), requestMeta(req)));
    }),
  );

  router.patch(
    '/:id',
    requirePermission('users:manage'),
    handle(async (req, res) => {
      res.json(await identity.updateUser(req.auth!, req.params.id!, parse(updateSchema, req.body), requestMeta(req)));
    }),
  );

  router.post(
    '/:id/setup-link',
    requirePermission('users:manage'),
    handle(async (req, res) => {
      res.json(await identity.createSetupLink(req.auth!, req.params.id!, requestMeta(req)));
    }),
  );

  router.post(
    '/:id/revoke-sessions',
    requirePermission('users:manage'),
    handle(async (req, res) => {
      res.json(await identity.revokeUserSessions(req.auth!, req.params.id!, requestMeta(req)));
    }),
  );

  return router;
}

/** /api/audit-events: the audit trail, newest first. */
export function auditRouter(identity: IdentityService) {
  const router = Router();
  router.use(noStore());
  const query = z.object({
    before: z.string().regex(/^\d{1,19}$/, 'Invalid cursor.').optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  });
  router.get(
    '/',
    requirePermission('audit:read'),
    handle(async (req, res) => {
      res.json(await identity.listAuditEvents(parse(query, req.query)));
    }),
  );
  return router;
}
