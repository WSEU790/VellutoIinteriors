import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { clearSessionCookie, noStore, readCookie, requestMeta, requireAuth, setSessionCookie, type CookieSettings } from '../identity/http.js';
import type { IdentityService, SessionGrant } from '../identity/service.js';
import { handle, parse } from '../middleware/validate.js';

const loginSchema = z
  .object({
    email: z.string().trim().min(1, 'Enter your email address.').max(254),
    password: z.string().min(1, 'Enter your password.').max(1024),
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password.').max(1024),
    newPassword: z.string().min(1, 'Enter a new password.').max(1024),
  })
  .strict();

const tokenSchema = z.object({ token: z.string().max(200) }).strict();
const completeSchema = z.object({ token: z.string().max(200), password: z.string().min(1, 'Enter a password.').max(1024) }).strict();

/** Attempts allowed per client IP per 15 minutes, per endpoint group. */
export interface AuthRateLimits {
  login: number;
  setup: number;
  password: number;
}
export const DEFAULT_AUTH_RATE_LIMITS: AuthRateLimits = { login: 20, setup: 20, password: 10 };

const limiter = (limit: number) =>
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
  });

/** /api/auth: sign-in, session, own password and sessions, setup links. */
export function authRouter(identity: IdentityService, cookie: CookieSettings, limits: AuthRateLimits = DEFAULT_AUTH_RATE_LIMITS) {
  const router = Router();
  router.use(noStore());
  const loginLimit = limiter(limits.login);
  const setupLimit = limiter(limits.setup);
  const passwordLimit = limiter(limits.password);

  const signIn = (res: Parameters<typeof setSessionCookie>[0], grant: SessionGrant) => {
    setSessionCookie(res, cookie, grant.token, new Date(grant.response.expiresAt));
    res.json(grant.response);
  };

  router.post(
    '/login',
    loginLimit,
    handle(async (req, res) => {
      const { email, password } = parse(loginSchema, req.body);
      signIn(res, await identity.login(email, password, requestMeta(req), readCookie(req.headers.cookie, cookie.cookieName)));
    }),
  );

  router.post(
    '/logout',
    handle(async (req, res) => {
      if (req.auth) await identity.logout(req.auth, requestMeta(req));
      clearSessionCookie(res, cookie);
      res.status(204).end();
    }),
  );

  router.get('/session', requireAuth, (req, res) => {
    res.json(identity.sessionResponse(req.auth!));
  });

  router.post(
    '/password',
    passwordLimit,
    requireAuth,
    handle(async (req, res) => {
      const { currentPassword, newPassword } = parse(changePasswordSchema, req.body);
      res.json(await identity.changePassword(req.auth!, currentPassword, newPassword, requestMeta(req)));
    }),
  );

  router.post(
    '/sessions/revoke-others',
    requireAuth,
    handle(async (req, res) => {
      res.json(await identity.revokeOtherSessions(req.auth!, requestMeta(req)));
    }),
  );

  router.post(
    '/setup/inspect',
    setupLimit,
    handle(async (req, res) => {
      res.json(await identity.inspectSetupToken(parse(tokenSchema, req.body).token));
    }),
  );

  router.post(
    '/setup/complete',
    setupLimit,
    handle(async (req, res) => {
      const { token, password } = parse(completeSchema, req.body);
      signIn(res, await identity.completeSetup(token, password, requestMeta(req)));
    }),
  );

  return router;
}
