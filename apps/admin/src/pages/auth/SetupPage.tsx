import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { SessionResponse, SetupTokenInfo } from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPost } from '../../lib/api';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { Alert, PasswordField, Spinner, passwordFeedback } from '../../components/ui';
import { AuthLayout } from './AuthLayout';

/** The one-time token from the URL fragment (#token=…). Fragments never reach the server. */
const tokenFromUrl = () => new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';

type Phase = { kind: 'checking' } | { kind: 'invalid'; message: string } | { kind: 'ready'; info: SetupTokenInfo };

/** Set a password from an invitation or reset link (/admin/setup#token=…). */
export default function SetupPage() {
  useDocumentTitle('Set your password');
  const { adopt } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(tokenFromUrl);
  const [phase, setPhase] = useState<Phase>({ kind: 'checking' });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Remove the token from the address bar and browser history once read.
  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }, []);

  useEffect(() => {
    if (!token) {
      setPhase({ kind: 'invalid', message: 'This page needs the link you were sent. Open the full link, or ask for a new one.' });
      return;
    }
    apiPost<SetupTokenInfo>('/api/auth/setup/inspect', { token })
      .then((info) => setPhase({ kind: 'ready', info }))
      .catch((err: unknown) => setPhase({ kind: 'invalid', message: err instanceof ApiError ? err.message : 'This link could not be checked.' }));
  }, [token]);

  if (phase.kind === 'checking') {
    return (
      <AuthLayout title="Checking your link…">
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> One moment.
        </p>
      </AuthLayout>
    );
  }
  if (phase.kind === 'invalid') {
    return (
      <AuthLayout title="This link can't be used">
        <Alert tone="error">{phase.message}</Alert>
        <Link to="/login" className="btn-secondary mt-6 w-full">
          Go to sign in
        </Link>
      </AuthLayout>
    );
  }

  const { info } = phase;
  const feedback = passwordFeedback(password, { email: info.email, fullName: info.fullName });
  const mismatch = confirm.length > 0 && confirm !== password;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!feedback.ok || mismatch || !confirm) return;
    setBusy(true);
    setError(null);
    try {
      adopt(await apiPost<SessionResponse>('/api/auth/setup/complete', { token, password }));
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? (err.fieldErrors.password ?? err.message) : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  };

  const invite = info.purpose === 'invite';
  return (
    <AuthLayout
      title={invite ? `Welcome, ${info.fullName.split(' ')[0]}` : 'Choose a new password'}
      subtitle={
        <>
          {invite ? 'Set a password to finish setting up your account' : 'Reset the password for'} <span className="text-ivory">{info.email}</span>.
        </>
      }
    >
      <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        {error && <Alert tone="error">{error}</Alert>}
        {/* Lets password managers save the new password against the right account. */}
        <input type="email" name="username" autoComplete="username" value={info.email} readOnly hidden />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={!password || feedback.ok ? <span className={feedback.ok ? 'text-teal-300' : undefined}>{feedback.message}</span> : undefined}
          error={password && !feedback.ok ? feedback.message : undefined}
          autoFocus
        />
        <PasswordField
          label="Confirm new password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={mismatch ? "The passwords don't match." : undefined}
        />
        <button type="submit" className="btn-primary w-full" disabled={busy || !feedback.ok || !confirm || mismatch}>
          {busy && <Spinner />}
          {busy ? 'Saving…' : invite ? 'Set password and sign in' : 'Save password and sign in'}
        </button>
        <p className="text-xs text-ivory-dim">This link works once and expires {new Date(info.expiresAt).toLocaleString()}.</p>
      </form>
    </AuthLayout>
  );
}
