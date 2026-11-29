import { useCallback, useEffect, useState } from 'react';
import type { AuditEvent, AuditEventsResponse } from '@velluto/shared';
import { ApiError, apiGet } from '../../lib/api';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { Alert, Spinner, formatDateTime } from '../../components/ui';

const ACTIONS: Record<string, { label: string; tone: 'teal' | 'gold' | 'danger' | 'neutral' }> = {
  'auth.login.succeeded': { label: 'Signed in', tone: 'teal' },
  'auth.login.failed': { label: 'Failed sign-in', tone: 'danger' },
  'auth.login.locked': { label: 'Locked after failed sign-ins', tone: 'danger' },
  'auth.logout': { label: 'Signed out', tone: 'neutral' },
  'auth.setup_completed': { label: 'Set password from link', tone: 'teal' },
  'account.password_changed': { label: 'Changed own password', tone: 'gold' },
  'account.sessions_revoked': { label: 'Signed out other devices', tone: 'neutral' },
  'user.created': { label: 'Invited user', tone: 'gold' },
  'user.updated': { label: 'Updated user', tone: 'gold' },
  'user.setup_link_created': { label: 'Created setup link', tone: 'gold' },
  'user.sessions_revoked': { label: 'Signed user out everywhere', tone: 'neutral' },
  'cli.owner_created': { label: 'Owner created on server', tone: 'gold' },
  'cli.reset_link_created': { label: 'Reset link created on server', tone: 'gold' },
};

const REASONS: Record<string, string> = {
  wrong_password: 'wrong password',
  unknown_email: 'no such account',
  account_disabled: 'account disabled',
  account_not_set_up: 'password not set yet',
  account_locked: 'account locked',
};

function describe(e: AuditEvent): string | null {
  const d = e.details;
  if (e.action === 'auth.login.failed' && typeof d.reason === 'string') return REASONS[d.reason] ?? d.reason;
  if (e.action === 'user.updated' && d.changes && typeof d.changes === 'object') {
    return Object.entries(d.changes as Record<string, { from: unknown; to: unknown }>)
      .map(([field, c]) => `${field}: ${String(c.from)} → ${String(c.to)}`)
      .join('; ');
  }
  if (e.action === 'user.created' && typeof d.role === 'string') return `role: ${d.role}`;
  if (typeof d.purpose === 'string') return d.purpose === 'invite' ? 'invitation' : 'password reset';
  if (typeof d.sessionsEnded === 'number') return `${d.sessionsEnded} session(s) ended`;
  if (typeof d.otherSessionsEnded === 'number') return `${d.otherSessionsEnded} other session(s) ended`;
  return null;
}

/** Literal class names, so Tailwind keeps them in the build. */
const BADGE = { teal: 'badge-teal', gold: 'badge-gold', danger: 'badge-danger', neutral: 'badge-neutral' } as const;

const actorLabel = (e: AuditEvent) => (e.actorEmail === 'cli' ? 'Server command line' : (e.actorEmail ?? 'Someone'));

/** Show the target only when it is someone other than the actor. */
function targetLabel(e: AuditEvent): string | null {
  if (!e.targetLabel) return null;
  const targetEmail = /<([^>]+)>$/.exec(e.targetLabel)?.[1];
  return targetEmail && targetEmail === e.actorEmail ? null : e.targetLabel;
}

export default function AuditPage() {
  useDocumentTitle('Audit log');
  const [items, setItems] = useState<AuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'more'>('loading');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    setState(before ? 'more' : 'loading');
    try {
      const page = await apiGet<AuditEventsResponse>(`/api/audit-events?limit=50${before ? `&before=${before}` : ''}`);
      setItems((prev) => (before ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load the audit log.');
    } finally {
      setState('ready');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby="audit-heading">
      <h2 id="audit-heading" className="text-lg text-ivory">
        Audit log
      </h2>
      <p className="mb-4 text-sm text-ivory-dim">Sign-ins and account changes, newest first. Entries can't be edited or deleted.</p>
      {error && <Alert tone="error">{error}</Alert>}
      {state === 'loading' ? (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading…
        </p>
      ) : (
        <>
          <ol className="card divide-y divide-white/[0.06]">
            {items.length === 0 && <li className="px-5 py-4 text-sm text-ivory-muted">No events yet.</li>}
            {items.map((e) => {
              const action = ACTIONS[e.action] ?? { label: e.action, tone: 'neutral' as const };
              const detail = describe(e);
              const target = targetLabel(e);
              return (
                <li key={e.id} className="grid gap-1.5 px-5 py-3.5 text-sm md:grid-cols-[11rem_14rem_1fr] md:items-baseline md:gap-4">
                  <time dateTime={e.occurredAt} className="text-xs text-ivory-dim tabular md:text-sm">
                    {formatDateTime(e.occurredAt)}
                  </time>
                  <span>
                    <span className={BADGE[action.tone]}>{action.label}</span>
                  </span>
                  <span className="min-w-0 text-ivory-muted">
                    <span className="text-ivory">{actorLabel(e)}</span>
                    {target && <> → {target}</>}
                    {detail && <span className="text-ivory-dim"> · {detail}</span>}
                    {e.ip && <span className="block text-xs text-ivory-dim md:inline md:before:content-['_·_']">{e.ip}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
          {cursor && (
            <button type="button" className="btn-secondary mt-4" onClick={() => void load(cursor)} disabled={state === 'more'}>
              {state === 'more' && <Spinner />}
              Load older entries
            </button>
          )}
        </>
      )}
    </section>
  );
}
