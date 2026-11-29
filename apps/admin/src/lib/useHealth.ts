import { useCallback, useEffect, useRef, useState } from 'react';
import type { HealthResponse } from '@velluto/shared';
import { fetchHealth } from './api';

export type HealthState =
  | { phase: 'loading' }
  | { phase: 'ready'; data: HealthResponse; checkedAt: Date }
  | { phase: 'unreachable'; message: string; checkedAt: Date };

/** Polls /api/health while the tab is visible. */
export function useHealth(intervalMs = 30_000) {
  const [state, setState] = useState<HealthState>({ phase: 'loading' });
  const [checking, setChecking] = useState(false);
  const controller = useRef<AbortController | null>(null);

  const check = useCallback(async () => {
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    setChecking(true);
    try {
      const data = await fetchHealth(ctrl.signal);
      setState({ phase: 'ready', data, checkedAt: new Date() });
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setState({ phase: 'unreachable', message: err instanceof Error ? err.message : 'Unknown error', checkedAt: new Date() });
    } finally {
      if (controller.current === ctrl) setChecking(false);
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void check();
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      controller.current?.abort();
    };
  }, [check, intervalMs]);

  return { state, checking, refresh: check };
}
