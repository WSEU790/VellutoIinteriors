import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError } from '../../lib/api';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { Alert, Field, FullPageSpinner, PasswordField, Spinner } from '../../components/ui';
import { AuthLayout } from './AuthLayout';

interface FromState {
  from?: string;
  expired?: boolean;
}

/** Only return to paths inside the dashboard. */
function safeReturnPath(from: string | undefined): string {
  return from && from.startsWith('/') && !from.startsWith('//') && !from.startsWith('/login') && !from.startsWith('/setup') ? from : '/';
}

export default function LoginPage() {
  useDocumentTitle('Sign in');
  const { state, signIn } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const fromState = (location.state ?? {}) as FromState;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (state.status === 'loading') return <FullPageSpinner label="Checking your session…" />;
  if (state.status === 'signed-in' && !busy) return <Navigate to={safeReturnPath(fromState.from)} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(email, password);
      navigate(safeReturnPath(fromState.from), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Sign in" subtitle="Welcome back to the Velluto Growth Engine.">
      <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        {fromState.expired && !error && <Alert tone="info">Your session ended. Please sign in again.</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        <Field label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        <PasswordField label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button type="submit" className="btn-primary w-full" disabled={busy || !email || !password}>
          {busy && <Spinner />}
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="mt-6 text-xs leading-relaxed text-ivory-dim">
        Forgot your password, or haven't set one yet? Ask an owner or administrator for a link. Accounts are locked for 15 minutes after 5 failed attempts.
      </p>
    </AuthLayout>
  );
}
