import type { HealthResponse } from '@velluto/shared';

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
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
