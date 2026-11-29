import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiGet } from './api';

/**
 * Loads JSON from the API, reloading when `path` changes. `setData` lets a
 * page apply the response of a successful update without refetching.
 */
export function useApiData<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (path === null) return;
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    setLoading(true);
    try {
      const result = await apiGet<T>(path, ctrl.signal);
      setData(result);
      setError(null);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err instanceof ApiError ? err.message : 'Something went wrong while loading.');
    } finally {
      if (controller.current === ctrl) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void load();
    return () => controller.current?.abort();
  }, [load]);

  return { data, setData, error, loading, reload: load };
}
