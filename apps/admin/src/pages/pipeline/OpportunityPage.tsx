import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, MapPin, Pencil, Plus, RotateCcw, ThumbsDown, Trophy } from 'lucide-react';
import {
  customerNumber,
  formatAddress,
  LOST_REASON_LABELS,
  LOST_REASONS,
  RENOVATION_TYPES,
  type AssigneesResponse,
  type CustomerDetailResponse,
  type LostReason,
  type OpportunityDetail,
  type OpportunityDetailResponse,
  type PipelineStagesResponse,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { CloseDate, describeOpportunityActivity, MoneyInput, OpportunityBadge } from '../../components/pipeline';
import { Card, Detail, errorText, LogActivityForm, Timeline } from '../../components/record';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import { EstimateStatusBadge } from '../../components/estimates';
import { ProjectsCard } from '../../components/projects';
import { NewEstimateDialog } from '../estimates/EstimatesPages';

export default function OpportunityPage() {
  const { id } = useParams();
  const { can } = useAuth();
  const canWrite = can('pipeline:write');
  const { data, setData, error, loading } = useApiData<OpportunityDetailResponse>(`/api/opportunities/${id}`);
  const stages = (useApiData<PipelineStagesResponse>('/api/pipeline/stages').data?.items ?? []).filter((s) => s.active || s.id === data?.opportunity.stage.id);
  const owners = useApiData<AssigneesResponse>(canWrite ? '/api/opportunities/owners' : null).data?.items ?? [];
  useDocumentTitle(data?.opportunity.title ?? 'Opportunity');

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [dialog, setDialog] = useState<'won' | 'lost' | 'edit' | 'estimate' | null>(null);

  const save = async (patch: Record<string, unknown>, done?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      setData(await apiPatch<OpportunityDetailResponse>(`/api/opportunities/${id}`, patch));
      if (done) setMessage({ tone: 'success', text: done });
      return true;
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <div className="mx-auto max-w-6xl">
        {error ? (
          <Alert tone="error">{error}</Alert>
        ) : (
          loading && (
            <p className="flex items-center gap-2 text-ivory-muted" role="status">
              <Spinner /> Loading opportunity…
            </p>
          )
        )}
      </div>
    );
  }

  const { opportunity: o, activities, estimates } = data;
  const open = o.status === 'open';
  const currentIndex = stages.findIndex((s) => s.id === o.stage.id);

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/pipeline" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Pipeline
      </Link>

      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{o.title}</h1>
          <OpportunityBadge status={o.status} stageName={o.stage.name} />
        </div>
        <p className="mt-2 text-sm text-ivory-muted">
          <Link to={`/customers/${o.customer.id}`} className="text-gold-light hover:underline">
            {customerNumber(o.customer.number)} {o.customer.companyName ?? o.customer.name}
          </Link>
          {o.service && ` · ${o.service}`}
          {` · ${formatMoney(o.valueCents)}`}
        </p>
      </header>

      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}

      {/* Stage bar: where the job is, and one click to move it on. */}
      <section className="card mb-6 p-4" aria-label="Stage">
        <ol className="flex flex-wrap gap-1.5">
          {stages.map((s, i) => {
            const current = s.id === o.stage.id;
            const passed = i < currentIndex;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  disabled={!canWrite || !open || current || busy}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => void save({ stageId: s.id }, `Moved to ${s.name}.`)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm transition-colors disabled:cursor-default ${
                    current
                      ? 'border-gold/60 bg-gold/15 text-gold-light'
                      : passed
                        ? 'border-teal-400/25 bg-teal-900/20 text-teal-200 enabled:hover:border-teal-300/50'
                        : 'border-white/10 text-ivory-muted enabled:hover:border-gold/40 enabled:hover:text-ivory'
                  }`}
                >
                  {passed && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                  {s.name}
                  <span className="text-xs opacity-60">{s.probability}%</span>
                </button>
              </li>
            );
          })}
        </ol>
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/[0.07] pt-4">
          {open ? (
            canWrite && (
              <>
                <button type="button" className="btn-primary px-3 py-2" disabled={busy} onClick={() => setDialog('won')}>
                  <Trophy className="h-4 w-4" aria-hidden="true" />
                  Mark won
                </button>
                <button type="button" className="btn-secondary px-3 py-2" disabled={busy} onClick={() => setDialog('lost')}>
                  <ThumbsDown className="h-4 w-4" aria-hidden="true" />
                  Mark lost
                </button>
              </>
            )
          ) : (
            <>
              <p className="text-sm text-ivory-muted">
                {o.status === 'won' ? 'Won' : `Lost (${o.lostReason ? LOST_REASON_LABELS[o.lostReason] : 'no reason'})`} on {formatDate(o.closedAt)} at {o.stage.name}.
              </p>
              {canWrite && (
                <button type="button" className="btn-secondary px-3 py-1.5 text-sm" disabled={busy} onClick={() => void save({ status: 'open' }, 'Reopened.')}>
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  Reopen
                </button>
              )}
            </>
          )}
          {o.lead && <p className="ml-auto text-xs text-ivory-dim">The lead's status follows this opportunity.</p>}
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card
            title="Details"
            action={
              canWrite && (
                <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setDialog('edit')}>
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                  Edit
                </button>
              )
            }
          >
            <dl className="grid gap-4 text-sm sm:grid-cols-2">
              <Detail label="Value" value={formatMoney(o.valueCents)} />
              <Detail label="Expected close" value={o.expectedCloseOn && <CloseDate day={o.expectedCloseOn} open={open} />} />
              <Detail label="Service" value={o.service} />
              <Detail
                label="Property"
                value={
                  o.property && (
                    <span className="inline-flex items-start gap-1.5">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ivory-dim" aria-hidden="true" />
                      {o.property.address}
                    </span>
                  )
                }
              />
              {o.outcomeNote && <Detail label="Outcome note" value={<span className="whitespace-pre-line">{o.outcomeNote}</span>} />}
            </dl>
          </Card>

          <Card title="Timeline">
            {canWrite && <LogActivityForm<OpportunityDetailResponse> path={`/api/opportunities/${o.id}/activities`} onLogged={setData} />}
            <Timeline items={activities.map((a) => ({ id: a.id, ...describeOpportunityActivity(a), occurredAt: a.occurredAt, byline: a.author?.fullName }))} />
          </Card>
        </div>

        <aside className="space-y-6">
          <Card title="Owner">
            {canWrite ? (
              <SelectField
                label="Owner"
                value={o.owner?.id ?? ''}
                disabled={busy}
                onChange={(v) => void save({ ownerUserId: v || null }, v ? 'Owner changed.' : 'Unassigned.')}
                options={[{ value: '', label: 'Unassigned' }, ...owners.map((p) => ({ value: p.id, label: p.fullName }))]}
              />
            ) : (
              <p className="text-sm text-ivory">{o.owner?.fullName ?? 'Unassigned'}</p>
            )}
          </Card>
          {can('estimates:read') && (
            <Card
              title={`Estimates (${estimates.length})`}
              action={
                can('estimates:write') &&
                o.status !== 'lost' && (
                  <button type="button" className="btn-ghost -mr-2 py-1" onClick={() => setDialog('estimate')}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    New
                  </button>
                )
              }
            >
              {estimates.length === 0 ? (
                <p className="text-sm text-ivory-dim">No estimates yet.</p>
              ) : (
                <ul className="space-y-3 text-sm">
                  {estimates.map((e) => (
                    <li key={e.id}>
                      <div className="flex items-center justify-between gap-2">
                        <Link to={`/estimates/${e.id}`} className="min-w-0 truncate text-gold-light hover:underline">
                          E-{e.number} {e.title}
                        </Link>
                        <EstimateStatusBadge status={e.status} />
                      </div>
                      <p className="text-xs text-ivory-dim">
                        Version {e.latestVersion} · {formatMoney(e.totalCents)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {can('projects:read') && <ProjectsCard projects={data.projects} />}
          <Card title="Where it came from">
            <dl className="space-y-3 text-sm">
              <Detail
                label="Lead"
                value={
                  o.lead && (
                    <Link to={`/leads/${o.lead.id}`} className="text-gold-light hover:underline">
                      {o.lead.name}
                    </Link>
                  )
                }
              />
              <Detail label="Source" value={o.source?.name} />
              <Detail label="Created" value={`${formatDateTime(o.createdAt)}${o.createdBy ? ` by ${o.createdBy.fullName}` : ''}`} />
            </dl>
          </Card>
        </aside>
      </div>

      {dialog === 'won' && (
        <WonDialog
          opportunity={o}
          onClose={() => setDialog(null)}
          onConfirm={async (valueCents, note) => {
            if (await save({ status: 'won', valueCents, outcomeNote: note }, 'Marked as won.')) setDialog(null);
          }}
        />
      )}
      {dialog === 'lost' && (
        <LostDialog
          onClose={() => setDialog(null)}
          onConfirm={async (reason, note) => {
            if (await save({ status: 'lost', lostReason: reason, outcomeNote: note }, 'Marked as lost.')) setDialog(null);
          }}
        />
      )}
      {dialog === 'estimate' && <NewEstimateDialog onClose={() => setDialog(null)} opportunity={{ id: o.id, title: o.title }} />}
      {dialog === 'edit' && <EditOpportunityDialog opportunity={o} onClose={() => setDialog(null)} onSaved={(d) => (setData(d), setDialog(null), setMessage({ tone: 'success', text: 'Details saved.' }))} />}
    </div>
  );
}

function WonDialog({ opportunity, onClose, onConfirm }: { opportunity: OpportunityDetail; onClose: () => void; onConfirm: (valueCents: number | null, note: string) => Promise<void> }) {
  const [value, setValue] = useState(opportunity.valueCents);
  const [ok, setOk] = useState(true);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title="Mark as won"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || !ok}
            onClick={async () => {
              setBusy(true);
              await onConfirm(value, note);
              setBusy(false);
            }}
          >
            {busy && <Spinner />}
            Mark as won
          </button>
        </>
      }
    >
      <MoneyInput label="Final value ($)" cents={value} onChange={(c, valid) => (setValue(c), setOk(valid))} hint={opportunity.lead ? 'The lead takes this value, so the marketing report counts it.' : undefined} />
      <div>
        <label htmlFor="won-note" className="label">
          Why did we win? (optional)
        </label>
        <textarea id="won-note" className="input min-h-[4rem]" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
      </div>
    </Dialog>
  );
}

function LostDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: (reason: LostReason, note: string) => Promise<void> }) {
  const [reason, setReason] = useState<LostReason>('price');
  const [note, setNote] = useState('');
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
              await onConfirm(reason, note);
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
      <div>
        <label htmlFor="lost-note" className="label">
          Anything to add? (optional)
        </label>
        <textarea id="lost-note" className="input min-h-[4rem]" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
      </div>
      <p className="text-xs text-ivory-dim">Reasons are counted on the Results tab, so patterns show up over time.</p>
    </Dialog>
  );
}

function EditOpportunityDialog({ opportunity: o, onClose, onSaved }: { opportunity: OpportunityDetail; onClose: () => void; onSaved: (d: OpportunityDetailResponse) => void }) {
  const customer = useApiData<CustomerDetailResponse>(`/api/customers/${o.customer.id}`).data;
  const properties = customer?.properties.filter((p) => !p.archived || p.id === o.property?.id) ?? [];
  const [form, setForm] = useState({ title: o.title, service: o.service ?? '', propertyId: o.property?.id ?? '', expectedCloseOn: o.expectedCloseOn ?? '' });
  const [value, setValue] = useState(o.valueCents);
  const [valueOk, setValueOk] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valueOk) return;
    setBusy(true);
    setErrors({});
    try {
      onSaved(
        await apiPatch<OpportunityDetailResponse>(`/api/opportunities/${o.id}`, {
          title: form.title,
          service: form.service,
          propertyId: form.propertyId || null,
          expectedCloseOn: form.expectedCloseOn || null,
          valueCents: value,
        }),
      );
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Edit opportunity"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="edit-opportunity-form" className="btn-primary" disabled={busy || !valueOk}>
            {busy && <Spinner />}
            Save
          </button>
        </>
      }
    >
      <form id="edit-opportunity-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <Field label="Title" value={form.title} onChange={set('title')} error={errors.title} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Service" value={form.service} onChange={set('service')} list="edit-opportunity-services" error={errors.service} />
          <MoneyInput label="Value ($)" cents={value} onChange={(c, ok) => (setValue(c), setValueOk(ok))} error={errors.valueCents} />
        </div>
        <datalist id="edit-opportunity-services">
          {RENOVATION_TYPES.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
        <SelectField
          label="Property"
          value={form.propertyId}
          onChange={(v) => setForm((f) => ({ ...f, propertyId: v }))}
          options={[{ value: '', label: 'Not chosen' }, ...properties.map((p) => ({ value: p.id, label: [p.label, formatAddress(p)].filter(Boolean).join(': ') }))]}
        />
        <Field label="Expected close" type="date" value={form.expectedCloseOn} onChange={set('expectedCloseOn')} error={errors.expectedCloseOn} />
      </form>
    </Dialog>
  );
}
