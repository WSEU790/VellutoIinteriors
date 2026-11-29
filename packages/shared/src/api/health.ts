/** Contract for `GET /api/health` (readiness) and `GET /api/health/live` (liveness). */

export type HealthStatus = 'ok' | 'degraded';
export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  status: DependencyStatus;
  /** Round-trip time of the probe, or null when it failed. */
  latencyMs: number | null;
}

export interface HealthResponse {
  status: HealthStatus;
  service: string;
  version: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
  checks: {
    database: DependencyCheck;
  };
}

export interface LivenessResponse {
  status: 'ok';
  timestamp: string;
}
