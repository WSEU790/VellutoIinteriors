import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Handshake, MapPin, Pencil, SquareKanban } from 'lucide-react';
import {
  customerNumber,
  LEAD_STATUS_INFO,
  LEAD_STATUSES,
  LOST_REASON_LABELS,
  LOST_REASONS,
  type AssigneesResponse,
  type CampaignInfo,
  type LeadDetail,
  type LeadDetailResponse,
  type LeadSourceInfo,
  type LeadStatus,
  type LostReason,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { centsToInput, daysFromToday, formatDate, fromDateInput, fromDateTimeInput, parseMoney, toDateInput, toDateTimeInput } from '../../lib/format';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import { Card, ContactButtons, Detail, LogActivityForm, Timeline } from '../../components/record';
import { FollowUpLabel, LeadStatusBadge, describeActivity } from '../../components/leads';
import { ConvertLeadDialog } from './ConvertLeadDialog';
import { NewOpportunityDialog } from '../pipeline/NewOpportunityDialog';
import { defaultOpportunityTitle, OpportunityBadge } from '../../components/pipeline';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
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
  const [converting, setConverting] = useState(false);
  const canConvert = canWrite && can('customers:write');
  const canPipeline = can('pipeline:write');
  const [addingToPipeline, setAddingToPipeline] = useState(false);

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
        <ContactButtons phone={lead.phone} email={lead.email} />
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
                {lead.opportunity ? (
                  <dl>
                    <Detail label="Status" value={LEAD_STATUS_INFO[lead.status].label} />
                    <dd className="mt-1.5 text-xs text-ivory-dim">Follows its opportunity in the sales pipeline.</dd>
                  </dl>
                ) : (
                <SelectField
                  label="Status"
                  value={lead.status}
                  disabled={busy !== null}
                  onChange={(v) => (v === 'lost' ? setLosing(true) : void save('status', { status: v as LeadStatus }, `Status changed to ${LEAD_STATUS_INFO[v as LeadStatus].label}.`))}
                  options={LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_INFO[s].label }))}
                  hint={lead.status === 'lost' && lead.lostReason ? `Reason: ${LOST_REASON_LABELS[lead.lostReason]}` : LEAD_STATUS_INFO[lead.status].description}
                />
                )}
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
            {canWrite && <LogActivityForm<LeadDetailResponse> path={`/api/leads/${lead.id}/activities`} onLogged={setData} />}
            <Timeline
              items={activities.map((a) => ({ id: a.id, ...describeActivity(a), occurredAt: a.occurredAt, byline: a.kind === 'created' ? null : a.author?.fullName }))}
            />
          </Card>
        </div>

        <aside className="space-y-6">
          <CustomerCard lead={lead} canConvert={canConvert} canPipeline={canPipeline} onConvert={() => setConverting(true)} onAddToPipeline={() => setAddingToPipeline(true)} />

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
      {addingToPipeline && lead.customer && (
        <NewOpportunityDialog
          onClose={() => setAddingToPipeline(false)}
          preset={{ customer: lead.customer, leadId: lead.id, title: defaultOpportunityTitle(lead), service: lead.service, valueCents: lead.estimatedValueCents }}
        />
      )}
      {converting && (
        <ConvertLeadDialog
          lead={lead}
          canPipeline={canPipeline}
          onClose={() => setConverting(false)}
          onConverted={(d) => {
            setData(d);
            setConverting(false);
            setMessage({ tone: 'success', text: `Linked to customer ${customerNumber(d.lead.customer!.number)}${d.lead.opportunity ? ' and added to the sales pipeline' : ''}.` });
          }}
        />
      )}
      {editing && <EditDetailsDialog lead={lead} onClose={() => setEditing(false)} onSaved={(d) => (setData(d), setEditing(false))} />}
    </div>
  );
}

/** Who the lead became: the linked customer, or a prompt to convert it. */
function CustomerCard({
  lead,
  canConvert,
  canPipeline,
  onConvert,
  onAddToPipeline,
}: {
  lead: LeadDetail;
  canConvert: boolean;
  canPipeline: boolean;
  onConvert: () => void;
  onAddToPipeline: () => void;
}) {
  if (lead.customer) {
    const closed = lead.status === 'lost' || lead.status === 'archived';
    return (
      <Card title="Customer">
        <Link to={`/customers/${lead.customer.id}`} className="font-medium text-gold-light hover:underline">
          {customerNumber(lead.customer.number)} {lead.customer.name}
        </Link>
        {lead.property && (
          <p className="mt-1 flex items-start gap-1.5 text-sm text-ivory-muted">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {lead.property.address}
          </p>
        )}
        <div className="mt-4 border-t border-white/[0.07] pt-3">
          <p className="mb-1.5 text-xs uppercase tracking-wider text-ivory-dim">Sales pipeline</p>
          {lead.opportunity ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link to={`/pipeline/${lead.opportunity.id}`} className="text-sm text-gold-light hover:underline">
                Open the opportunity
              </Link>
              <OpportunityBadge status={lead.opportunity.status} stageName={lead.opportunity.stageName} />
            </div>
          ) : canPipeline && !closed ? (
            <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={onAddToPipeline}>
              <SquareKanban className="h-4 w-4" aria-hidden="true" />
              Add to the sales pipeline
            </button>
          ) : (
            <p className="text-sm text-ivory-dim">Not in the pipeline.</p>
          )}
        </div>
      </Card>
    );
  }
  if (!canConvert) {
    return (
      <Card title="Customer">
        <p className="text-sm text-ivory-dim">Not linked to a customer yet.</p>
      </Card>
    );
  }
  const won = lead.status === 'won';
  return (
    <Card title="Customer">
      <p className={`mb-3 text-sm ${won ? 'text-gold-light' : 'text-ivory-dim'}`}>
        {won ? 'This lead is won. Convert it to a customer to keep their properties and history together.' : 'Not linked to a customer yet. Convert when a consultation is booked or the job is won.'}
      </p>
      <button type="button" className={won ? 'btn-primary' : 'btn-secondary'} onClick={onConvert}>
        <Handshake className="h-4 w-4" aria-hidden="true" />
        Convert to customer
      </button>
    </Card>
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
