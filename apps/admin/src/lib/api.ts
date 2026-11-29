import type { ApiErrorBody, HealthResponse } from '@velluto/shared';

/**
 * Dashboard API client. Same origin by default, so the session cookie added
 * in Milestone 2 is sent automatically. All dashboard data access goes through
 * this module.
 */
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin', signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('The server could not be reached. Check your connection.', 0);
  }
  const body = await readJson(res);
  if (!res.ok) {
    const e = (body ?? {}) as Partial<ApiErrorBody>;
    throw new ApiError(e.error ?? `Request failed (${res.status}).`, res.status, e.requestId);
  }
  return body as T;
}

function isHealthResponse(v: unknown): v is HealthResponse {
  return typeof v === 'object' && v !== null && 'status' in v && 'checks' in v;
}

/** Readiness answers 503 with a full health document when degraded, so read the body either way. */
export async function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/health`, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('The API could not be reached.', 0);
  }
  const body = await readJson(res);
  if (isHealthResponse(body)) return body;
  throw new ApiError(`The API answered with an unexpected response (${res.status}).`, res.status);
}
