import type { Request, RequestHandler, Response } from 'express';
import { hasPermission, type Permission } from '@velluto/shared';
import { HttpError } from '../middleware/errors.js';
import type { AuthContext, IdentityService, RequestMeta } from './service.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by `loadSession` when the request carries a valid session cookie. */
      auth?: AuthContext;
    }
  }
}

export interface CookieSettings {
  cookieName: string;
  secureCookie: boolean;
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

const cookieOptions = (s: CookieSettings) => ({ httpOnly: true, secure: s.secureCookie, sameSite: 'lax' as const, path: '/' });

export function setSessionCookie(res: Response, s: CookieSettings, token: string, expires: Date) {
  res.cookie(s.cookieName, token, { ...cookieOptions(s), expires });
}

export function clearSessionCookie(res: Response, s: CookieSettings) {
  res.clearCookie(s.cookieName, cookieOptions(s));
}

export function requestMeta(req: Request): RequestMeta {
  return { ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null };
}

/** Attaches `req.auth` for a valid session; clears a stale cookie. */
export function loadSession(identity: IdentityService, cookie: CookieSettings): RequestHandler {
  return (req, res, next) => {
    const token = readCookie(req.headers.cookie, cookie.cookieName);
    if (!token) return next();
    identity
      .authenticate(token)
      .then((auth) => {
        if (auth) req.auth = auth;
        else clearSessionCookie(res, cookie);
        next();
      })
      .catch(next);
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  next(req.auth ? undefined : new HttpError(401, 'Please sign in.'));
};

export function requirePermission(permission: Permission): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(new HttpError(401, 'Please sign in.'));
    if (!hasPermission(req.auth.user.role, permission)) return next(new HttpError(403, "You don't have permission to do that."));
    next();
  };
}

/** Allows the request if the user has at least one of the permissions. */
export function requireAnyPermission(...permissions: Permission[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.auth) return next(new HttpError(401, 'Please sign in.'));
    if (!permissions.some((p) => hasPermission(req.auth!.user.role, p))) return next(new HttpError(403, "You don't have permission to do that."));
    next();
  };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/**
 * CSRF defence for cookie-authenticated endpoints, on top of SameSite=Lax:
 * state-changing requests must come from this site (Origin, or Referer as a
 * fallback) and, when they have a body, must send JSON, which a plain HTML
 * form on another site cannot do.
 */
export function protectMutations(extraTrustedOrigins: string[]): RequestHandler {
  return (req, _res, next) => {
    if (!UNSAFE_METHODS.has(req.method)) return next();
    const expected = `${req.protocol}://${req.get('host')}`;
    const origin = req.get('origin') ?? originOf(req.get('referer'));
    if (!origin || (origin !== expected && !extraTrustedOrigins.includes(origin))) {
      return next(new HttpError(403, 'This request was blocked because it did not come from the Growth Engine.'));
    }
    const hasBody = Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding') !== undefined;
    if (hasBody && !req.is('application/json')) return next(new HttpError(415, 'Requests must be sent as JSON.'));
    next();
  };
}

export function noStore(): RequestHandler {
  return (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
}
