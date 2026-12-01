import { createElement, type ReactNode } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { permissionsFor, type HealthResponse, type Role, type SessionResponse } from '@velluto/shared';
import { AuthProvider } from '../auth/AuthProvider';
import App from '../App';

export function healthBody(overrides: Partial<HealthResponse> = {}): HealthResponse {
  return {
    status: 'ok',
    service: 'velluto-api',
    version: '0.1.0',
    environment: 'test',
    uptimeSeconds: 8_040,
    timestamp: '2026-11-29T12:00:00.000Z',
    checks: { database: { status: 'up', latencyMs: 3 } },
    ...overrides,
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

export function sessionFor(role: Role = 'owner', overrides: Partial<SessionResponse['user']> = {}): SessionResponse {
  return {
    user: { id: '00000000-0000-4000-8000-000000000001', email: 'olivia@velluto.test', fullName: 'Olivia Owner', role, ...overrides },
    permissions: permissionsFor(role),
    expiresAt: '2026-12-06T12:00:00.000Z',
    timeZone: 'America/New_York',
  };
}

type Handler = (body: unknown, url: string) => Response | Promise<Response>;

/**
 * Replaces fetch with a tiny fake API: routes are "METHOD /path" keys.
 * Unknown routes answer 404. Returns the mock to inspect calls.
 */
export function mockApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '');
    const key = `${init?.method ?? 'GET'} ${path.split('?')[0]}`;
    const handler = routes[key];
    if (!handler) return jsonResponse({ error: 'Not found' }, 404);
    return handler(init?.body ? JSON.parse(String(init.body)) : undefined, path);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Routes every signed-in test needs: the session and the health check. */
export function signedInRoutes(session: SessionResponse = sessionFor()): Record<string, Handler> {
  return {
    'GET /api/auth/session': () => jsonResponse(session),
    'GET /api/health': () => jsonResponse(healthBody()),
    'POST /api/auth/logout': () => jsonResponse(null, 204),
  };
}

export function renderApp(path: string, children: ReactNode = createElement(App)) {
  return render(createElement(MemoryRouter, { initialEntries: [path] }, createElement(AuthProvider, null, children)));
}
