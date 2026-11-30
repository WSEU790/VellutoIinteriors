import type { ApiErrorBody, HealthResponse } from '@velluto/shared';

/**
 * Dashboard API client. Same origin by default, so the session cookie is sent
 * automatically and the browser adds the Origin header the API's CSRF check
 * expects. All dashboard data access goes through this module.
 */
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly fieldErrors: Record<string, string> = {},
    public readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/** Called whenever an API call answers 401 (session ended or expired). */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('The server could not be reached. Check your connection and try again.', 0);
  }
  const data = await readJson(res);
  if (!res.ok) {
    const e = (data ?? {}) as Partial<ApiErrorBody>;
    if (res.status === 401 && !path.startsWith('/api/auth/login')) unauthorizedListeners.forEach((l) => l());
    throw new ApiError(e.error ?? `Request failed (${res.status}).`, res.status, e.fieldErrors ?? {}, e.requestId);
  }
  return data as T;
}

export const apiGet = <T>(path: string, signal?: AbortSignal) => api<T>('GET', path, undefined, signal);
export const apiPost = <T>(path: string, body?: unknown) => api<T>('POST', path, body ?? {});
export const apiPatch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);
export const apiPut = <T>(path: string, body: unknown) => api<T>('PUT', path, body);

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
