import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorBody } from '@velluto/shared';

export const GENERIC_SERVER_ERROR = 'Something went wrong on our side. Please try again shortly.';

/** Throw (or pass to `next`) for a deliberate 4xx/5xx response with a safe message. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

function requestId(req: Request): string | undefined {
  return req.id === undefined ? undefined : String(req.id);
}

export function notFoundHandler(req: Request, res: Response) {
  const body: ApiErrorBody = { error: 'Not found', requestId: requestId(req) };
  res.status(404).json(body);
}

function classify(err: unknown): { status: number; message: string; fieldErrors?: Record<string, string> } {
  if (err instanceof HttpError) return { status: err.status, message: err.message, fieldErrors: err.fieldErrors };
  const type = typeof err === 'object' && err !== null && 'type' in err ? (err as { type: unknown }).type : undefined;
  if (type === 'entity.too.large') return { status: 413, message: 'The request body is too large.' };
  if (type === 'entity.parse.failed') return { status: 400, message: 'The request body is not valid JSON.' };
  return { status: 500, message: GENERIC_SERVER_ERROR };
}

/**
 * Central error handler. Logs unexpected errors in full, with the request id,
 * and returns a generic message: no stack traces, SQL or paths reach clients.
 */
export function errorHandler(err: unknown, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);
  const { status, message, fieldErrors } = classify(err);
  if (status >= 500) (req.log ?? console).error({ err }, 'Unhandled error while processing request');
  const body: ApiErrorBody = { error: message, requestId: requestId(req) };
  if (fieldErrors) body.fieldErrors = fieldErrors;
  res.status(status).json(body);
}
