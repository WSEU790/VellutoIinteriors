import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Mail, MessageSquare, Pencil, Phone } from 'lucide-react';
import {
  LEAD_STATUS_INFO,
  LEAD_STATUSES,
  LOGGABLE_ACTIVITY_KINDS,
  LOST_REASON_LABELS,
  LOST_REASONS,
  type AssigneesResponse,
  type CampaignInfo,
  type LeadDetail,
  type LeadDetailResponse,
  type LeadSourceInfo,
  type LeadStatus,
  type LoggableActivityKind,
  type LostReason,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { centsToInput, daysFromToday, formatDate, fromDateInput, fromDateTimeInput, parseMoney, toDateInput, toDateTimeInput } from '../../lib/format';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import { FollowUpLabel, LeadStatusBadge, describeActivity } from '../../components/leads';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
const KIND_LABEL: Record<LoggableActivityKind, string> = { note: 'Note', call: 'Call', email: 'Email', meeting: 'Meeting' };

function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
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

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ivory-dim">{label}</dt>
      <dd className="mt-0.5 text-ivory">{value || <span className="text-ivory-dim">—</span>}</dd>
    </div>
  );
}

const ATTRIBUTION_LABELS: Record<string, string> = {
  utm_source: 'utm_source',
  utm_medium: 'utm_medium',
  utm_campaign: 'utm_campaign',
  utm_term: 'utm_term',
  utm_content: 'utm_content',
  gclid: 'Google Ads click',
  fbclid: 'Facebook click',
  referrer: 'Came from',
  landing_page: 'First page',
};

export default function LeadPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const canWrite = can('leads:write');
  const { data, setData, error, loading } = useApiData<LeadDetailResponse>(`/api/leads/${id}`);
  const assignees = useApiData<AssigneesResponse>(canWrite ? '/api/leads/assignees' : null).data?.items ?? [];
  const sources = useApiData<{ items: LeadSourceInfo[] }>('/api/marketing/sources').data?.items ?? [];
  const campaigns = useApiData<{ items: CampaignInfo[] }>(canWrite ? '/api/marketing/campaigns' : null).data?.items ?? [];
  useDocumentTitle(data?.lead.name ?? 'Lead');

  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [losing, setLosing] = useState(false);
  const [editing, setEditing] = useState(false);

  const save = async (key: string, patch: Record<string, unknown>, done?: string) => {
    setBusy(key);
    setMessage(null);
    try {
      setData(await apiPatch<LeadDetailResponse>(`/api/leads/${id}`, patch));
      if (done) setMessage({ tone: 'success', text: done });
      return true;
    } catch (err) {
      const text = err instanceof ApiError ? (Object.values(err.fieldErrors)[0] ?? err.message) : 'Something went wrong. Please try again.';
      setMessage({ tone: 'error', text });
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!data) {
    return (
      <div className="mx-auto max-w-6xl">
        {error ? <Alert tone="error">{error}</Alert> : loading && (
          <p className="flex items-center gap-2 text-ivory-muted" role="status">
            <Spinner /> Loading lead…
          </p>
        )}
      </div>
    );
  }

  const { lead, activities, possibleDuplicates } = data;
  const digits = lead.phone?.replace(/[^\d+]/g, '') ?? '';

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/leads" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All leads
      </Link>

      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{lead.name}</h1>
          <LeadStatusBadge status={lead.status} />
        </div>
        <p className="mt-2 text-sm text-ivory-muted">
          {lead.viaWebsite ? 'Website enquiry' : `Entered by ${lead.createdBy?.fullName ?? 'staff'}`} · {formatDateTime(lead.createdAt)} · {lead.source.name}
          {lead.campaign && ` · ${lead.campaign.name}`}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          {lead.phone && (
            <>
              <a href={`tel:${digits}`} className="btn-secondary px-3 py-2">
                <Phone className="h-4 w-4" aria-hidden="true" />
                Call {lead.phone}
              </a>
              <a href={`sms:${digits}`} className="btn-secondary px-3 py-2">
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
                Text
              </a>
            </>
          )}
          {lead.email && (
            <a href={`mailto:${lead.email}`} className="btn-secondary px-3 py-2">
              <Mail className="h-4 w-4" aria-hidden="true" />
              {lead.email}
            </a>
          )}
        </div>
      </header>

      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <section className="card grid gap-4 p-5 sm:grid-cols-2" aria-label="Status and owner">
            {canWrite ? (
              <>
                <SelectField
                  label="Status"
                  value={lead.status}
                  disabled={busy !== null}
                  onChange={(v) => (v === 'lost' ? setLosing(true) : void save('status', { status: v as LeadStatus }, `Status changed to ${LEAD_STATUS_INFO[v as LeadStatus].label}.`))}
                  options={LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_INFO[s].label }))}
                  hint={lead.status === 'lost' && lead.lostReason ? `Reason: ${LOST_REASON_LABELS[lead.lostReason]}` : LEAD_STATUS_INFO[lead.status].description}
                />
                <SelectField
                  label="Owner"
                  value={lead.owner?.id ?? ''}
                  disabled={busy !== null}
                  onChange={(v) => void save('owner', { ownerUserId: v || null }, v ? 'Owner changed.' : 'Lead unassigned.')}
                  options={[{ value: '', label: 'Unassigned' }, ...assignees.map((a) => ({ value: a.id, label: a.fullName }))]}
                />
              </>
            ) : (
              <dl className="contents">
                <Detail label="Status" value={LEAD_STATUS_INFO[lead.status].label} />
                <Detail label="Owner" value={lead.owner?.fullName ?? 'Unassigned'} />
              </dl>
            )}
          </section>

          <Card
            title="Project"
            action={
              canWrite && (
                <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setEditing(true)}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  Edit
                </button>
              )
            }
          >
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <Detail label="Service" value={lead.service} />
              <Detail label="Location" value={lead.location} />
              <Detail label="Budget" value={lead.budget} />
              <Detail label="Timeline" value={lead.timeline} />
            </dl>
            {lead.description && <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-ivory-muted">{lead.description}</p>}
          </Card>

          {lead.attachments.length > 0 && (
            <Card title={`Photos (${lead.attachments.length})`}>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {lead.attachments.map((a) => {
                  const url = `${API_BASE}/api/leads/${lead.id}/attachments/${a.id}`;
                  return (
                    <li key={a.id}>
                      <a href={url} target="_blank" rel="noopener" className="group block overflow-hidden rounded-lg border border-white/[0.07] bg-onyx-900">
                        {a.mimeType === 'image/heic' ? (
                          <span className="flex aspect-[4/3] flex-col items-center justify-center gap-1 p-3 text-center text-xs text-ivory-dim">
                            <ExternalLink className="h-4 w-4" aria-hidden="true" />
                            HEIC photo: open to download
                          </span>
                        ) : (
                          <img src={url} alt={`Photo sent with the enquiry: ${a.originalName}`} loading="lazy" className="aspect-[4/3] w-full object-cover transition-transform group-hover:scale-[1.02]" />
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          <Card title="Timeline">
            {canWrite && <LogActivity leadId={lead.id} onLogged={setData} />}
            <ol className="mt-2 space-y-4">
              {activities.map((a) => {
                const { icon: Icon, title, lines } = describeActivity(a);
                return (
                  <li key={a.id} className="flex gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.04] text-ivory-dim ring-1 ring-white/[0.06]">
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="text-ivory">{title}</p>
                      {lines.map((line, i) => (
                        <p key={i} className="whitespace-pre-line text-ivory-muted">
                          {line}
                        </p>
                      ))}
                      <p className="mt-0.5 text-xs text-ivory-dim">
                        {formatDateTime(a.occurredAt)}
                        {a.author && a.kind !== 'created' && ` · ${a.author.fullName}`}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>
          </Card>
        </div>

        <aside className="space-y-6">
          <Card title="Next step">
            <FollowUpLabel iso={lead.nextFollowUpAt} className="mb-3" />
            {canWrite ? (
              <div className="space-y-3">
                <Field
                  label="Follow up on"
                  type="date"
                  value={toDateInput(lead.nextFollowUpAt)}
                  onChange={(e) => void save('followUp', { nextFollowUpAt: fromDateInput(e.target.value) }, 'Follow-up date saved.')}
                />
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ['Tomorrow', 1],
                    ['In 3 days', 3],
                    ['Next week', 7],
                  ].map(([label, days]) => (
                    <button key={label} type="button" className="btn-secondary px-2.5 py-1 text-xs" onClick={() => void save('followUp', { nextFollowUpAt: daysFromToday(days as number) }, 'Follow-up date saved.')}>
                      {label}
                    </button>
                  ))}
                  {lead.nextFollowUpAt && (
                    <button type="button" className="btn-ghost px-2.5 py-1 text-xs" onClick={() => void save('followUp', { nextFollowUpAt: null }, 'Follow-up cleared.')}>
                      Clear
                    </button>
                  )}
                </div>
                <Field
                  label="Consultation"
                  type="datetime-local"
                  value={toDateTimeInput(lead.consultationAt)}
                  onChange={(e) => void save('consultation', { consultationAt: fromDateTimeInput(e.target.value) }, 'Consultation time saved.')}
                />
                <MoneyField lead={lead} onSave={(cents) => save('value', { estimatedValueCents: cents }, 'Estimated value saved.')} />
              </div>
            ) : (
              <dl className="space-y-3 text-sm">
                <Detail label="Follow up on" value={formatDate(lead.nextFollowUpAt)} />
                <Detail label="Consultation" value={lead.consultationAt && formatDateTime(lead.consultationAt)} />
                <Detail label="Estimated value" value={lead.estimatedValueCents !== null && `$${centsToInput(lead.estimatedValueCents)}`} />
              </dl>
            )}
          </Card>

          <Card title="Where it came from">
            {canWrite ? (
              <div className="space-y-3">
                <SelectField
                  label="Source"
                  value={lead.source.id}
                  onChange={(v) => void save('source', { sourceId: v }, 'Source changed.')}
                  options={sources.filter((s) => s.active || s.id === lead.source.id).map((s) => ({ value: s.id, label: s.name }))}
                />
                <SelectField
                  label="Campaign"
                  value={lead.campaign?.id ?? ''}
                  onChange={(v) => void save('campaign', { campaignId: v || null }, 'Campaign changed.')}
                  options={[
                    { value: '', label: 'None' },
                    ...campaigns.filter((c) => c.source.id === lead.source.id && (c.active || c.id === lead.campaign?.id)).map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
              </div>
            ) : (
              <dl className="space-y-3 text-sm">
                <Detail label="Source" value={lead.source.name} />
                <Detail label="Campaign" value={lead.campaign?.name} />
              </dl>
            )}
            {Object.keys(lead.attribution).length > 0 && (
              <dl className="mt-4 space-y-1.5 border-t border-white/[0.07] pt-3 text-xs">
                {Object.entries(lead.attribution).map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <dt className="w-28 shrink-0 text-ivory-dim">{ATTRIBUTION_LABELS[k] ?? k}</dt>
                    <dd className="min-w-0 break-all text-ivory-muted">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>

          {possibleDuplicates.length > 0 && (
            <Card title="Possible duplicates">
              <p className="mb-2 text-xs text-ivory-dim">Other leads with the same email or phone number.</p>
              <ul className="space-y-2 text-sm">
                {possibleDuplicates.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2">
                    <Link to={`/leads/${d.id}`} className="text-gold-light hover:underline">
                      {d.name}
                    </Link>
                    <span className="text-xs text-ivory-dim">
                      {LEAD_STATUS_INFO[d.status].label} · {formatDate(d.createdAt, { month: 'short', day: 'numeric' })}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>

      {losing && (
        <LostDialog
          onClose={() => setLosing(false)}
          onConfirm={async (reason) => {
            if (await save('status', { status: 'lost', lostReason: reason }, 'Marked as lost.')) setLosing(false);
          }}
        />
      )}
      {editing && <EditDetailsDialog lead={lead} onClose={() => setEditing(false)} onSaved={(d) => (setData(d), setEditing(false))} />}
    </div>
  );
}

function MoneyField({ lead, onSave }: { lead: LeadDetail; onSave: (cents: number | null) => Promise<boolean> }) {
  const [value, setValue] = useState(centsToInput(lead.estimatedValueCents));
  const [error, setError] = useState<string | undefined>();
  const commit = () => {
    const cents = parseMoney(value);
    if (cents === undefined) return setError('Enter an amount like 12500 or 12,500.50.');
    setError(undefined);
    if (cents !== lead.estimatedValueCents) void onSave(cents);
  };
  return (
    <Field
      label="Estimated value ($)"
      inputMode="decimal"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
      error={error}
      hint="Used for won value in the marketing report."
    />
  );
}

function LogActivity({ leadId, onLogged }: { leadId: string; onLogged: (d: LeadDetailResponse) => void }) {
  const [kind, setKind] = useState<LoggableActivityKind>('note');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onLogged(await apiPost<LeadDetailResponse>(`/api/leads/${leadId}/activities`, { kind, body }));
      setBody('');
    } catch (err) {
      setError(err instanceof ApiError ? (Object.values(err.fieldErrors)[0] ?? err.message) : 'Something went wrong.');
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
      <label className="sr-only" htmlFor="activity-body">
        {KIND_LABEL[kind]} details
      </label>
      <textarea
        id="activity-body"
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

function LostDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (reason: LostReason) => Promise<void> }) {
  const [reason, setReason] = useState<LostReason>('no_response');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title="Mark as lost"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await onConfirm(reason);
              setBusy(false);
            }}
          >
            {busy && <Spinner />}
            Mark as lost
          </button>
        </>
      }
    >
      <SelectField label="Why didn't it go ahead?" value={reason} onChange={(v) => setReason(v as LostReason)} options={LOST_REASONS.map((r) => ({ value: r, label: LOST_REASON_LABELS[r] }))} />
      <p className="text-xs text-ivory-dim">The reason feeds the marketing report, so patterns show up over time.</p>
    </Dialog>
  );
}

function EditDetailsDialog({ lead, onClose, onSaved }: { lead: LeadDetail; onClose: () => void; onSaved: (d: LeadDetailResponse) => void }) {
  const [form, setForm] = useState({
    name: lead.name,
    email: lead.email ?? '',
    phone: lead.phone ?? '',
    location: lead.location ?? '',
    service: lead.service ?? '',
    budget: lead.budget ?? '',
    timeline: lead.timeline ?? '',
    description: lead.description ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      onSaved(await apiPatch<LeadDetailResponse>(`/api/leads/${lead.id}`, form));
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Edit details"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="edit-lead-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Save
          </button>
        </>
      }
    >
      <form id="edit-lead-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <Field label="Name" value={form.name} onChange={set('name')} error={errors.name} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Phone" type="tel" value={form.phone} onChange={set('phone')} error={errors.phone} />
          <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Service" value={form.service} onChange={set('service')} />
          <Field label="Location" value={form.location} onChange={set('location')} />
          <Field label="Budget" value={form.budget} onChange={set('budget')} />
          <Field label="Timeline" value={form.timeline} onChange={set('timeline')} />
        </div>
        <div>
          <label htmlFor="edit-description" className="label">
            Project description
          </label>
          <textarea id="edit-description" className="input min-h-[6rem]" value={form.description} onChange={set('description')} maxLength={4000} />
        </div>
      </form>
    </Dialog>
  );
}
