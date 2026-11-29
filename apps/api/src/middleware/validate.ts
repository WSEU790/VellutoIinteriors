import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { HttpError } from './errors.js';

/**
 * Parses input with a zod schema; throws a 422 with per-field messages on
 * failure. Nested fields are keyed by their dotted path (`property.city`).
 */
export function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of result.error.issues) fieldErrors[issue.path.length ? issue.path.map(String).join('.') : 'form'] ??= issue.message;
  throw new HttpError(422, 'Please review the highlighted fields.', fieldErrors);
}

/** Lets async route handlers throw: rejections go to the central error handler. */
export function handle(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}
