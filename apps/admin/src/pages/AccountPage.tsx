import { useState, type FormEvent } from 'react';
import { ROLE_INFO } from '@velluto/shared';
import { useSession } from '../auth/AuthProvider';
import { ApiError, apiPost } from '../lib/api';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { PageHeader } from '../components/PageHeader';
import { Alert, PasswordField, Spinner, passwordFeedback } from '../components/ui';

function ChangePassword() {
  const { user } = useSession();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const feedback = passwordFeedback(next, { email: user.email, fullName: user.fullName });
  const mismatch = confirm.length > 0 && confirm !== next;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    setFieldErrors({});
    try {
      const { otherSessionsEnded } = await apiPost<{ otherSessionsEnded: number }>('/api/auth/password', { currentPassword: current, newPassword: next });
      setResult({
        tone: 'success',
        text: `Password changed.${otherSessionsEnded ? ` ${otherSessionsEnded} other session${otherSessionsEnded === 1 ? ' was' : 's were'} signed out.` : ''}`,
      });
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      if (err instanceof ApiError) {
        setFieldErrors(err.fieldErrors);
        setResult({ tone: 'error', text: err.message });
      } else setResult({ tone: 'error', text: 'Something went wrong. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card p-5 sm:p-6" aria-labelledby="password-heading">
      <h2 id="password-heading" className="section-title">
        Change password
      </h2>
      <p className="mt-2 text-sm text-ivory-muted">Changing your password signs you out on every other device.</p>
      <form className="mt-5 max-w-md space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {result && <Alert tone={result.tone}>{result.text}</Alert>}
        <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />
        <PasswordField label="Current password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} error={fieldErrors.currentPassword} />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          hint={!next || feedback.ok ? <span className={feedback.ok ? 'text-teal-300' : undefined}>{feedback.message}</span> : undefined}
          error={fieldErrors.newPassword ?? (next && !feedback.ok ? feedback.message : undefined)}
        />
        <PasswordField label="Confirm new password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} error={mismatch ? "The passwords don't match." : undefined} />
        <button type="submit" className="btn-primary" disabled={busy || !current || !feedback.ok || !confirm || mismatch}>
          {busy && <Spinner />}
          Change password
        </button>
      </form>
    </section>
  );
}

function OtherSessions() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const revoke = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { sessionsEnded } = await apiPost<{ sessionsEnded: number }>('/api/auth/sessions/revoke-others');
      setMessage({ tone: 'success', text: sessionsEnded ? `Signed out of ${sessionsEnded} other session${sessionsEnded === 1 ? '' : 's'}.` : 'You were not signed in anywhere else.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong. Please try again.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card p-5 sm:p-6" aria-labelledby="sessions-heading">
      <h2 id="sessions-heading" className="section-title">
        Other devices
      </h2>
      <p className="mt-2 text-sm text-ivory-muted">Lost a phone, or used a shared computer? Sign out everywhere except here.</p>
      <div className="mt-4 space-y-3">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        <button type="button" className="btn-secondary" onClick={() => void revoke()} disabled={busy}>
          {busy && <Spinner />}
          Sign out of other devices
        </button>
      </div>
    </section>
  );
}

export default function AccountPage() {
  useDocumentTitle('My account');
  const { user } = useSession();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader eyebrow="Account" title="My account" />
      <section className="card p-5 sm:p-6" aria-labelledby="profile-heading">
        <h2 id="profile-heading" className="section-title">
          Profile
        </h2>
        <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-ivory-dim">Name</dt>
            <dd className="mt-1 text-ivory">{user.fullName}</dd>
          </div>
          <div>
            <dt className="text-ivory-dim">Email</dt>
            <dd className="mt-1 break-all text-ivory">{user.email}</dd>
          </div>
          <div>
            <dt className="text-ivory-dim">Role</dt>
            <dd className="mt-1 text-ivory">{ROLE_INFO[user.role].label}</dd>
          </div>
        </dl>
        <p className="mt-4 text-xs text-ivory-dim">
          {ROLE_INFO[user.role].description} To change your name, email or role, ask an owner or administrator.
        </p>
      </section>
      <ChangePassword />
      <OtherSessions />
    </div>
  );
}
