import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import type { Permission } from '@velluto/shared';
import { useAuth } from './AuthProvider';
import { FullPageSpinner } from '../components/ui';

/** Sends signed-out visitors to the sign-in page, remembering where they were going. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const location = useLocation();
  if (state.status === 'loading') return <FullPageSpinner label="Checking your session…" />;
  if (state.status === 'signed-out') {
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search, expired: state.reason === 'expired' }} />;
  }
  return <>{children}</>;
}

/** Renders children only for users with the permission (or any of a list); otherwise an explanation. */
export function RequirePermission({ permission, children }: { permission: Permission | Permission[]; children: ReactNode }) {
  const { can } = useAuth();
  if ([permission].flat().some(can)) return <>{children}</>;
  return (
    <div className="card p-6 text-ivory-muted" role="alert">
      You don't have access to this page. Ask an owner or administrator if you need it.
    </div>
  );
}
