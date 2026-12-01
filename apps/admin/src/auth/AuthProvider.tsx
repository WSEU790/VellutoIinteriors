import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { hasPermission, type Permission, type SessionResponse } from '@velluto/shared';
import { ApiError, apiGet, apiPost, onUnauthorized } from '../lib/api';
import { setBusinessTimeZone } from '../lib/dates';

type AuthState = { status: 'loading' } | { status: 'signed-out'; reason?: 'expired' } | { status: 'signed-in'; session: SessionResponse };

interface AuthContextValue {
  state: AuthState;
  /** Throws ApiError with the server's message on failure. */
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Adopt a session the server already started (e.g. after setting a password). */
  adopt: (session: SessionResponse) => void;
  can: (permission: Permission) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** A signed-in state; dates in the dashboard follow the session's business time zone from now on. */
function signedIn(session: SessionResponse): AuthState {
  setBusinessTimeZone(session.timeZone);
  return { status: 'signed-in', session };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    apiGet<SessionResponse>('/api/auth/session', controller.signal)
      .then((session) => setState(signedIn(session)))
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setState({ status: 'signed-out' });
      });
    return () => controller.abort();
  }, []);

  // Any 401 from the API means the session ended (expired, revoked, disabled).
  useEffect(
    () =>
      onUnauthorized(() =>
        setState((s) => (s.status === 'signed-in' ? { status: 'signed-out', reason: 'expired' } : s)),
      ),
    [],
  );

  const signIn = useCallback(async (email: string, password: string) => {
    const session = await apiPost<SessionResponse>('/api/auth/login', { email, password });
    setState(signedIn(session));
  }, []);

  const signOut = useCallback(async () => {
    try {
      await apiPost('/api/auth/logout');
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    } finally {
      setState({ status: 'signed-out' });
    }
  }, []);

  const adopt = useCallback((session: SessionResponse) => setState(signedIn(session)), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      signIn,
      signOut,
      adopt,
      can: (permission) => state.status === 'signed-in' && hasPermission(state.session.user.role, permission),
    }),
    [state, signIn, signOut, adopt],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/** The signed-in session. Only call inside routes wrapped by <RequireAuth>. */
export function useSession(): SessionResponse {
  const { state } = useAuth();
  if (state.status !== 'signed-in') throw new Error('useSession called without a session');
  return state.session;
}
