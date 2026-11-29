import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Mail, MessageSquare, Phone, type LucideIcon } from 'lucide-react';
import { LOGGABLE_ACTIVITY_KINDS, type LoggableActivityKind } from '@velluto/shared';
import { ApiError, apiPost } from '../lib/api';
import { Spinner, formatDateTime } from './ui';

/**
 * Building blocks shared by record pages (a lead, a customer): titled cards,
 * label/value pairs, the timeline and its quick log form.
 */

export function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card p-5" aria-label={title}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="section-title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ivory-dim">{label}</dt>
      <dd className="mt-0.5 text-ivory">{value || <span className="text-ivory-dim">—</span>}</dd>
    </div>
  );
}

/** Pulls the first useful message out of an API error. */
export function errorText(err: unknown): string {
  return err instanceof ApiError ? (Object.values(err.fieldErrors)[0] ?? err.message) : 'Something went wrong. Please try again.';
}

export interface TimelineItem {
  id: string;
  icon: LucideIcon;
  title: ReactNode;
  lines: string[];
  occurredAt: string;
  /** Shown after the time, e.g. who did it. */
  byline?: string | null;
  /** A small label above the title, e.g. the lead an entry came from. */
  tag?: ReactNode;
}

export function Timeline({ items, empty = 'Nothing here yet.' }: { items: TimelineItem[]; empty?: string }) {
  if (!items.length) return <p className="mt-2 text-sm text-ivory-dim">{empty}</p>;
  return (
    <ol className="mt-2 space-y-4">
      {items.map(({ id, icon: Icon, title, lines, occurredAt, byline, tag }) => (
        <li key={id} className="flex gap-3">
          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.04] text-ivory-dim ring-1 ring-white/[0.06]">
            <Icon className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 text-sm">
            {tag && <div className="mb-0.5 text-xs">{tag}</div>}
            <p className="text-ivory">{title}</p>
            {lines.map((line, i) => (
              <p key={i} className="whitespace-pre-line text-ivory-muted">
                {line}
              </p>
            ))}
            <p className="mt-0.5 text-xs text-ivory-dim">
              {formatDateTime(occurredAt)}
              {byline && ` · ${byline}`}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

const KIND_LABEL: Record<LoggableActivityKind, string> = { note: 'Note', call: 'Call', email: 'Email', meeting: 'Meeting' };

/** Quick form that posts a note, call, email or meeting to `path` and hands back the response. */
export function LogActivityForm<T>({ path, onLogged }: { path: string; onLogged: (response: T) => void }) {
  const [kind, setKind] = useState<LoggableActivityKind>('note');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyId = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogged(await apiPost<T>(path, { kind, body }));
      setBody('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="mb-5 space-y-2 border-b border-white/[0.07] pb-5" aria-label="Log activity">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Activity type">
        {LOGGABLE_ACTIVITY_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={`rounded-md px-3 py-1 text-sm transition-colors ${kind === k ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:bg-white/5 hover:text-ivory'}`}
          >
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <label className="sr-only" htmlFor={bodyId}>
        {KIND_LABEL[kind]} details
      </label>
      <textarea
        id={bodyId}
        className="input min-h-[4.5rem]"
        placeholder={kind === 'call' ? 'What was discussed?' : kind === 'meeting' ? 'Where, who, what was agreed?' : kind === 'email' ? 'What was sent or received?' : 'Add a note…'}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={4000}
      />
      {error && <p className="text-xs text-danger">{error}</p>}
      <button type="submit" className="btn-primary px-3 py-2" disabled={busy || !body.trim()}>
        {busy && <Spinner />}
        Add to timeline
      </button>
    </form>
  );
}

/** Call, text and email buttons for a phone number and an email address. */
export function ContactButtons({ phone, email }: { phone: string | null; email: string | null }) {
  const digits = phone?.replace(/[^\d+]/g, '') ?? '';
  if (!phone && !email) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {phone && (
        <>
          <a href={`tel:${digits}`} className="btn-secondary px-3 py-2">
            <Phone className="h-4 w-4" aria-hidden="true" />
            Call {phone}
          </a>
          <a href={`sms:${digits}`} className="btn-secondary px-3 py-2">
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            Text
          </a>
        </>
      )}
      {email && (
        <a href={`mailto:${email}`} className="btn-secondary px-3 py-2">
          <Mail className="h-4 w-4" aria-hidden="true" />
          {email}
        </a>
      )}
    </div>
  );
}
