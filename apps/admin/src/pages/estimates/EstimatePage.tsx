import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Ban, CircleCheck, CircleX, Copy, Download, Eye, Hammer, Trash } from 'lucide-react';
import {
  ACCEPTANCE_METHOD_LABELS,
  ACCEPTANCE_METHODS,
  alternativeDifferences,
  calculateEstimate,
  customerNumber,
  estimateNumber,
  formatDifference,
  formatUsd,
  projectNumber,
  SECTION_KIND_LABELS,
  selectionProblem,
  type AcceptanceMethod,
  type CustomerDetailResponse,
  type EstimateDetailResponse,
  type EstimateVersionDetail,
  type OpportunityDetailResponse,
  type PipelineStagesResponse,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPost, api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { bpToInput, describeEstimateEvent, EstimateStatusBadge, VersionStatusBadge } from '../../components/estimates';
import { dayToDate } from '../../components/pipeline';
import { businessToday } from '../../lib/dates';
import { Card, errorText, Timeline } from '../../components/record';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import { EstimateEditor } from './EstimateEditor';
import { ReasonDialog } from '../../components/ReasonDialog';
import { ProjectStatusBadge } from '../../components/projects';
import { CreateProjectDialog } from '../projects/CreateProjectDialog';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
const day = (d: string | null) => (d ? formatDate(dayToDate(d).toISOString()) : '—');

export default function EstimatePage() {
  const { id } = useParams();
  const { can } = useAuth();
  const canWrite = can('estimates:write');
  const [params, setParams] = useSearchParams();
  const { data, setData, error, reload } = useApiData<EstimateDetailResponse>(`/api/estimates/${id}`);
  const latest = data?.versions[0]?.version;
  const selected = Number(params.get('v')) || latest;
  const version = useApiData<EstimateVersionDetail>(data && selected ? `/api/estimates/${id}/versions/${selected}` : null);
  const customer = useApiData<CustomerDetailResponse>(data ? `/api/customers/${data.estimate.customer.id}` : null).data;
  useDocumentTitle(data ? `${estimateNumber(data.estimate.number)} ${data.estimate.title}` : 'Estimate');

  const [dialog, setDialog] = useState<'issue' | 'accept' | 'decline' | 'void' | 'project' | null>(null);
  const [message, setMessage] = useState<{ tone: 'error' | 'success'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const show = (v: number) => {
    const next = new URLSearchParams(params);
    if (v === latest) next.delete('v');
    else next.set('v', String(v));
    setParams(next, { replace: true });
  };

  /** After a lifecycle step: refresh the estimate and show the version the step returned. */
  const after = async (v: EstimateVersionDetail | null, text: string) => {
    await reload();
    if (v) {
      version.setData(v);
      show(v.version);
    }
    setDialog(null);
    setMessage({ tone: 'success', text });
  };

  const run = async (fn: () => Promise<EstimateVersionDetail>, text: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await after(await fn(), text);
    } catch (err) {
      setMessage({ tone: 'error', text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return <div className="mx-auto max-w-7xl">{error ? <Alert tone="error">{error}</Alert> : <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading estimate…</p>}</div>;
  }

  const e = data.estimate;
  const v = version.data?.version === selected ? version.data : null;
  const locked = e.status === 'accepted' || e.status === 'void';
  const isLatestIssued = v?.status === 'issued' && data.versions.find((x) => x.status !== 'draft')?.version === v.version;
  const pdfUrl = (download: boolean) => `${API_BASE}/api/estimates/${e.id}/versions/${selected}/pdf${download ? '?download=1' : ''}`;

  return (
    <div className="mx-auto max-w-7xl">
      <Link to="/estimates" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All estimates
      </Link>
      <header className="mb-5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{e.title}</h1>
          <span className="badge-gold tabular">{estimateNumber(e.number)}</span>
          <EstimateStatusBadge status={e.status} />
        </div>
        <p className="mt-2 text-sm text-ivory-muted">
          <Link to={`/customers/${e.customer.id}`} className="text-gold-light hover:underline">
            {customerNumber(e.customer.number)} {e.customer.companyName ?? e.customer.name}
          </Link>
          {' · '}
          <Link to={`/pipeline/${e.opportunity.id}`} className="text-gold-light hover:underline">
            {e.opportunity.title}
          </Link>
          <span className="text-ivory-dim"> ({e.opportunity.status === 'open' ? e.opportunity.stageName : e.opportunity.status})</span>
        </p>
        {e.voidedAt && <p className="mt-2 text-sm text-danger">Void since {formatDateTime(e.voidedAt)}: {e.voidReason}</p>}
      </header>

      <nav aria-label="Versions" className="-mx-4 mb-5 overflow-x-auto border-b border-white/[0.07] px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {[...data.versions].reverse().map((x) => (
            <li key={x.version}>
              <button
                type="button"
                aria-current={x.version === selected ? 'page' : undefined}
                onClick={() => {
                  if (dirty && !window.confirm('Leave without saving the draft?')) return;
                  show(x.version);
                }}
                className={`-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm ${x.version === selected ? 'border-gold text-gold-light' : 'border-transparent text-ivory-muted hover:text-ivory'}`}
              >
                Version {x.version}
                <VersionStatusBadge status={x.status} expired={x.expired} />
              </button>
            </li>
          ))}
        </ul>
      </nav>

      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}

      {!v ? (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading version…
        </p>
      ) : v.status === 'draft' && canWrite && !locked ? (
        <>
          <div className="mb-4 flex flex-wrap gap-2">
            <a href={pdfUrl(false)} target="_blank" rel="noopener" className="btn-ghost px-3 py-1.5 text-sm">
              <Eye className="h-4 w-4" aria-hidden="true" />
              Preview PDF (saved draft)
            </a>
            {v.version > 1 && (
              <button
                type="button"
                className="btn-ghost px-3 py-1.5 text-sm"
                disabled={busy}
                onClick={async () => {
                  if (!window.confirm(`Discard the draft of version ${v.version}? Version ${v.version - 1} stays as it is.`)) return;
                  setBusy(true);
                  try {
                    const d = await api<EstimateDetailResponse>('DELETE', `/api/estimates/${e.id}/draft`);
                    setData(d);
                    show(d.versions[0]!.version);
                    setMessage({ tone: 'success', text: 'Draft discarded.' });
                  } catch (err) {
                    setMessage({ tone: 'error', text: errorText(err) });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Trash className="h-4 w-4" aria-hidden="true" />
                Discard this draft
              </button>
            )}
            {v.version === 1 && (
              <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setDialog('void')}>
                <Ban className="h-4 w-4" aria-hidden="true" />
                Void estimate
              </button>
            )}
          </div>
          <EstimateEditor
            version={v}
            properties={customer?.properties.filter((p) => !p.archived || p.id === v.content.propertyId) ?? []}
            onDirtyChange={setDirty}
            onSaved={(saved) => {
              version.setData(saved);
              void reload();
              setMessage({ tone: 'success', text: 'Draft saved.' });
            }}
            onIssue={(saved) => (version.setData(saved), setDialog('issue'))}
          />
        </>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1fr_20rem]">
          <VersionView version={v} />
          <aside className="space-y-4">
            <Card title="Actions">
              <div className="flex flex-col gap-2">
                <a href={pdfUrl(true)} className="btn-primary">
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Download PDF
                </a>
                <a href={pdfUrl(false)} target="_blank" rel="noopener" className="btn-secondary">
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  Open PDF
                </a>
                {canWrite && !locked && isLatestIssued && (
                  <>
                    <button type="button" className="btn-secondary" onClick={() => setDialog('accept')}>
                      <CircleCheck className="h-4 w-4" aria-hidden="true" />
                      Record acceptance
                    </button>
                    <button type="button" className="btn-ghost" onClick={() => setDialog('decline')}>
                      <CircleX className="h-4 w-4" aria-hidden="true" />
                      Record decline
                    </button>
                  </>
                )}
                {canWrite && !locked && !e.hasDraft && v.version === latest && (
                  <button type="button" className="btn-ghost" disabled={busy} onClick={() => void run(() => apiPost(`/api/estimates/${e.id}/revise`), `Version ${(latest ?? 0) + 1} started as a draft.`)}>
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    Revise
                  </button>
                )}
                {canWrite && !locked && (
                  <button type="button" className="btn-ghost" onClick={() => setDialog('void')}>
                    <Ban className="h-4 w-4" aria-hidden="true" />
                    Void estimate
                  </button>
                )}
              </div>
              {v.status === 'superseded' && <p className="mt-3 text-xs text-ivory-dim">Replaced on {formatDateTime(v.supersededAt)}. Kept exactly as it was issued.</p>}
              {e.hasDraft && v.status !== 'draft' && (
                <p className="mt-3 text-xs text-ivory-dim">
                  Version {latest} is being drafted.{' '}
                  <button type="button" className="text-gold-light hover:underline" onClick={() => show(latest!)}>
                    Open it
                  </button>
                </p>
              )}
            </Card>
            {e.status === 'accepted' && (can('projects:read') || can('projects:write')) && (
              <Card title="Projects">
                {data.projects.length === 0 ? (
                  <p className="text-sm text-ivory-muted">No project yet. Starting one copies the accepted scope and payment schedule; this estimate stays as accepted.</p>
                ) : (
                  <ul className="space-y-2 text-sm">
                    {data.projects.map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2">
                        <Link to={`/projects/${p.id}`} className="text-gold-light hover:underline">
                          {projectNumber(p.number)} {p.title}
                        </Link>
                        <ProjectStatusBadge status={p.status} />
                      </li>
                    ))}
                  </ul>
                )}
                {can('projects:write') && data.projects.length === 0 && (
                  <button type="button" className="btn-primary mt-3 w-full" onClick={() => setDialog('project')}>
                    <Hammer className="h-4 w-4" aria-hidden="true" />
                    Create project
                  </button>
                )}
                {can('projects:manage') && data.projects.length > 0 && (
                  <button type="button" className="btn-ghost mt-3 w-full text-sm" onClick={() => setDialog('project')}>
                    Authorize another project…
                  </button>
                )}
              </Card>
            )}
            <Card title="Trail">
              <Timeline items={data.events.map(describeEstimateEvent)} />
            </Card>
          </aside>
        </div>
      )}

      {dialog === 'issue' && v && (
        <IssueDialog
          version={v}
          opportunityId={e.opportunity.id}
          onClose={() => setDialog(null)}
          onIssued={(issued) => void after(issued, `Version ${issued.version} issued. The opportunity's value is now ${formatUsd(issued.totals.totalCents)}.`)}
        />
      )}
      {dialog === 'accept' && v && (
        <AcceptDialog
          version={v}
          defaultSigner={e.customer.name}
          onClose={() => setDialog(null)}
          onAccepted={(a, additional) => void after(a, additional ? `Accepted as additional work: ${formatUsd(a.acceptance!.totalCents)} is added to the opportunity's value.` : `Accepted. The opportunity is won at ${formatUsd(a.acceptance!.totalCents)}.`)}
        />
      )}
      {dialog === 'project' && <CreateProjectDialog estimate={{ id: e.id, number: e.number, opportunityTitle: e.opportunity.title }} existing={data.projects} onClose={() => setDialog(null)} />}
      {dialog === 'decline' && v && <ReasonDialog title={`Record decline of version ${v.version}`} label="Why did the customer decline?" action="Record decline" onClose={() => setDialog(null)} onSubmit={(reason) => apiPost<EstimateVersionDetail>(`/api/estimates/${e.id}/decline`, { version: v.version, reason }).then((d) => after(d, 'Decline recorded. You can revise the estimate.'))} />}
      {dialog === 'void' && (
        <ReasonDialog
          title="Void estimate"
          label="Why is this estimate void?"
          action="Void estimate"
          danger
          note="A void estimate stays on record, read-only, and is hidden from the list."
          onClose={() => setDialog(null)}
          onSubmit={(reason) =>
            apiPost<EstimateDetailResponse>(`/api/estimates/${e.id}/void`, { reason }).then((d) => {
              setData(d);
              setDialog(null);
              setMessage({ tone: 'success', text: 'Estimate voided. It stays on record, read-only.' });
            })
          }
        />
      )}
    </div>
  );
}

/** The issued (or accepted, declined, superseded) proposal, read-only. */
function VersionView({ version: v }: { version: EstimateVersionDetail }) {
  const differences = alternativeDifferences(v.content);
  const a = v.acceptance;
  const chosen = a ? new Set(a.selectedLineKeys) : null;
  const t = a ?? v.totals;
  return (
    <div className="min-w-0 space-y-5">
      {a && (
        <Alert tone="success">
          Accepted by {a.signerName} on {formatDateTime(a.acceptedAt)} ({ACCEPTANCE_METHOD_LABELS[a.method]}). Recorded by {a.recordedBy.fullName}.{a.acceptedAfterExpiry ? ' Accepted after the proposal expired.' : ''}
          {a.note ? ` Note: ${a.note}` : ''}
        </Alert>
      )}
      {v.declinedAt && <Alert tone="error">Declined on {formatDateTime(v.declinedAt)}: {v.declineReason}</Alert>}
      {v.status === 'issued' && v.expired && <Alert tone="error">This proposal expired on {day(v.content.validUntil)}. Revise it with a new date, or record a late acceptance.</Alert>}
      <section className="card p-5" aria-label="Proposal">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-light text-ivory">{v.content.title}</h2>
            <p className="text-sm text-ivory-dim">
              {v.issuedAt ? `Issued ${formatDateTime(v.issuedAt)}${v.issuedBy ? ` by ${v.issuedBy.fullName}` : ''}` : 'Draft'} · valid until {day(v.content.validUntil)}
              {v.snapshot?.property ? ` · ${v.snapshot.property.address}` : v.property ? ` · ${v.property.address}` : ''}
            </p>
          </div>
          <VersionStatusBadge status={v.status} expired={v.expired} />
        </div>
        {v.content.introduction && <p className="mt-4 whitespace-pre-line text-sm text-ivory-muted">{v.content.introduction}</p>}
      </section>
      {v.content.sections.map((s) => (
        <section key={s.key} className="card p-5" aria-label={s.title}>
          <p className="text-xs uppercase tracking-wider text-gold">{SECTION_KIND_LABELS[s.kind]}</p>
          <h3 className="text-lg text-ivory">{s.title}</h3>
          {s.description && <p className="text-sm text-ivory-dim">{s.description}</p>}
          <ul className="mt-3 divide-y divide-white/[0.06] text-sm">
            {s.lines.map((l) => {
              const on = chosen ? chosen.has(l.key) : l.selected;
              return (
                <li key={l.key} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
                  <div className="min-w-0">
                    <span className={s.kind !== 'included' && !on ? 'text-ivory-muted' : 'text-ivory'}>{l.name}</span>
                    {s.kind !== 'included' && on && <span className="ml-2 text-xs text-gold">{chosen ? 'Selected' : s.kind === 'choice' ? 'Proposed' : 'In proposal'}</span>}
                    {l.description && <span className="block text-xs text-ivory-dim">{l.description}</span>}
                  </div>
                  <span className="tabular text-ivory-muted">
                    {l.quantity} {l.unit} × {formatUsd(l.unitPriceCents)}
                    <span className="ml-4 inline-block min-w-[6rem] text-right text-ivory">{s.kind === 'choice' ? formatDifference(differences[l.key] ?? 0) : formatUsd(v.totals.lineAmounts[l.key] ?? 0)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <section className="card p-5" aria-label="Investment">
        <h3 className="section-title mb-3">{a ? 'Investment as accepted' : 'Investment'}</h3>
        <dl className="space-y-1.5 text-sm">
          <div className="flex justify-between">
            <dt className="text-ivory-muted">Subtotal</dt>
            <dd className="tabular">{formatUsd(t.subtotalCents)}</dd>
          </div>
          {t.discountCents > 0 && (
            <div className="flex justify-between">
              <dt className="text-ivory-muted">{v.content.discount.label || 'Discount'}</dt>
              <dd className="tabular">−{formatUsd(t.discountCents)}</dd>
            </div>
          )}
          {v.content.taxRateBp > 0 && (
            <div className="flex justify-between">
              <dt className="text-ivory-muted">Tax ({bpToInput(v.content.taxRateBp)}%)</dt>
              <dd className="tabular">{formatUsd(t.taxCents)}</dd>
            </div>
          )}
          <div className="flex items-baseline justify-between border-t border-white/[0.08] pt-2">
            <dt className="text-ivory-muted">Total</dt>
            <dd className="font-display text-3xl font-light tabular text-ivory">{formatUsd(t.totalCents)}</dd>
          </div>
        </dl>
        <h4 className="mb-2 mt-5 text-sm text-ivory">Payment schedule</h4>
        <ul className="space-y-1 text-sm">
          {(a?.payments ?? v.totals.payments).map((p, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="text-ivory-muted">
                {p.label}
                {p.due ? ` · ${p.due}` : ''}
              </span>
              <span className="tabular text-ivory">{formatUsd(p.amountCents)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function IssueDialog({ version, opportunityId, onClose, onIssued }: { version: EstimateVersionDetail; opportunityId: string; onClose: () => void; onIssued: (v: EstimateVersionDetail) => void }) {
  const stages = (useApiData<PipelineStagesResponse>('/api/pipeline/stages').data?.items ?? []).filter((s) => s.active);
  const opp = useApiData<OpportunityDetailResponse>(`/api/opportunities/${opportunityId}`).data?.opportunity;
  const [stageId, setStageId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Propose the "Estimate sent" stage when it is ahead of where the job is.
  const proposed = useMemo(() => {
    if (!opp || opp.status !== 'open') return '';
    const current = stages.findIndex((s) => s.id === opp.stage.id);
    const estimate = stages.findIndex((s) => /estimate/i.test(s.name));
    return estimate > current ? stages[estimate]!.id : '';
  }, [opp, stages]);
  useEffect(() => setStageId((s) => s ?? (proposed || null)), [proposed]);
  const total = calculateEstimate(version.content).totalCents;
  return (
    <Dialog
      title={`Issue version ${version.version}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                onIssued(await apiPost<EstimateVersionDetail>(`/api/estimates/${version.estimateId}/issue`, { moveToStageId: stageId || null }));
              } catch (err) {
                setError(err instanceof ApiError ? err.message : 'Something went wrong.');
                setBusy(false);
              }
            }}
          >
            {busy && <Spinner />}
            Issue proposal
          </button>
        </>
      }
    >
      {error && <Alert tone="error">{error}</Alert>}
      <p className="text-sm text-ivory-muted">
        Issuing freezes version {version.version} at <span className="text-ivory">{formatUsd(total)}</span>, valid until {day(version.content.validUntil)}. Any later change becomes a new version; nothing issued is ever overwritten.
        {version.version > 1 && ` Version ${version.version - 1} will be marked as superseded.`}
      </p>
      {opp?.status === 'open' && (
        <SelectField
          label="Move the opportunity to"
          value={stageId ?? ''}
          onChange={(v) => setStageId(v || null)}
          options={[{ value: '', label: `Leave it at ${opp.stage.name}` }, ...stages.filter((s) => s.id !== opp.stage.id).map((s) => ({ value: s.id, label: s.name }))]}
          hint="The opportunity's value becomes this proposal's total."
        />
      )}
    </Dialog>
  );
}

function AcceptDialog({ version: v, defaultSigner, onClose, onAccepted }: { version: EstimateVersionDetail; defaultSigner: string; onClose: () => void; onAccepted: (v: EstimateVersionDetail, additionalWork: boolean) => void }) {
  const choiceSections = v.content.sections.filter((s) => s.kind !== 'included' && s.lines.length);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(v.content.sections.flatMap((s) => (s.kind === 'included' ? [] : s.lines.filter((l) => l.selected).map((l) => l.key)))));
  const [form, setForm] = useState({ signerName: defaultSigner, signerEmail: '', method: 'signed_proposal' as AcceptanceMethod, acceptedAt: businessToday(), note: '' });
  const [lateOk, setLateOk] = useState(false);
  // Set once the API says another estimate on the opportunity is already accepted.
  const [additional, setAdditional] = useState<{ asked: boolean; confirmed: boolean }>({ asked: false, confirmed: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const included = v.content.sections.filter((s) => s.kind === 'included').flatMap((s) => s.lines.map((l) => l.key));
  const selection = new Set([...included, ...chosen]);
  const totals = calculateEstimate(v.content, selection);
  const problem = selectionProblem(v.content, selection) ?? totals.scheduleError;
  const differences = alternativeDifferences(v.content);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (ev: FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      // Today means now; an earlier date is recorded at midday that day.
      const at = form.acceptedAt === businessToday() ? new Date() : new Date(`${form.acceptedAt}T12:00:00`);
      onAccepted(
        await apiPost<EstimateVersionDetail>(`/api/estimates/${v.estimateId}/accept`, {
          version: v.version,
          signerName: form.signerName,
          signerEmail: form.signerEmail,
          method: form.method,
          acceptedAt: at.toISOString(),
          selectedLineIds: [...chosen],
          note: form.note,
          ...(v.expired ? { acceptExpired: lateOk } : {}),
          ...(additional.confirmed ? { additionalWork: true } : {}),
        }),
        additional.confirmed,
      );
    } catch (err) {
      if (err instanceof ApiError && err.fieldErrors.additionalWork) {
        setAdditional({ asked: true, confirmed: false });
        setErrors({});
      } else setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Record acceptance of version ${v.version}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="accept-form" className="btn-primary" disabled={busy || !!problem || (v.expired && !lateOk) || (additional.asked && !additional.confirmed)}>
            {busy && <Spinner />}
            Record acceptance
          </button>
        </>
      }
    >
      <form id="accept-form" className="space-y-4" onSubmit={(ev) => void submit(ev)} noValidate>
        {errors.form && <Alert tone="error">{Object.values(errors).find((x) => x !== errors.form) ?? errors.form}</Alert>}
        {choiceSections.map((s) => (
          <fieldset key={s.key} className="space-y-1.5">
            <legend className="label">
              {s.title} <span className="text-ivory-dim">({s.kind === 'choice' ? 'choose one' : 'choose any'})</span>
            </legend>
            {s.lines.map((l) => (
              <label key={l.key} className="flex items-center gap-3 text-sm">
                <input
                  type={s.kind === 'choice' ? 'radio' : 'checkbox'}
                  name={`accept-${s.key}`}
                  className="h-4 w-4 accent-[#b89a64]"
                  checked={chosen.has(l.key)}
                  onChange={(e) =>
                    setChosen((prev) => {
                      const next = new Set(prev);
                      if (s.kind === 'choice') for (const x of s.lines) next.delete(x.key);
                      if (s.kind === 'choice' || e.target.checked) next.add(l.key);
                      else next.delete(l.key);
                      return next;
                    })
                  }
                />
                <span className="flex-1 text-ivory">{l.name}</span>
                <span className="tabular text-ivory-muted">{s.kind === 'choice' ? formatDifference(differences[l.key] ?? 0) : formatUsd(v.totals.lineAmounts[l.key] ?? 0)}</span>
              </label>
            ))}
          </fieldset>
        ))}
        <div className="rounded-lg border border-gold/30 bg-gold/[0.05] p-3 text-sm" aria-live="polite">
          <div className="flex items-baseline justify-between">
            <span className="text-ivory-muted">Accepted total</span>
            <span className="font-display text-2xl font-light tabular text-ivory">{formatUsd(totals.totalCents)}</span>
          </div>
          <ul className="mt-1 space-y-0.5 text-xs text-ivory-dim">
            {totals.payments.map((p, i) => (
              <li key={i} className="flex justify-between">
                <span>{p.label}</span>
                <span className="tabular">{formatUsd(p.amountCents)}</span>
              </li>
            ))}
          </ul>
          {problem && <p className="mt-2 text-xs text-danger">{problem}</p>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Accepted by" value={form.signerName} onChange={set('signerName')} error={errors.signerName} />
          <Field label="Their email (optional)" type="email" value={form.signerEmail} onChange={set('signerEmail')} error={errors.signerEmail} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="How" value={form.method} onChange={(x) => setForm((f) => ({ ...f, method: x as AcceptanceMethod }))} options={ACCEPTANCE_METHODS.map((m) => ({ value: m, label: ACCEPTANCE_METHOD_LABELS[m] }))} />
          <Field label="Date" type="date" max={businessToday()} value={form.acceptedAt} onChange={set('acceptedAt')} error={errors.acceptedAt} />
        </div>
        <div>
          <label htmlFor="accept-note" className="label">
            Note (optional)
          </label>
          <textarea id="accept-note" className="input min-h-[3.5rem]" value={form.note} onChange={set('note')} maxLength={2000} />
        </div>
        {v.expired && (
          <label className="flex items-start gap-2 text-sm text-ivory-muted">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#b89a64]" checked={lateOk} onChange={(e) => setLateOk(e.target.checked)} />
            This proposal expired on {day(v.content.validUntil)}. The customer accepted it anyway; record that in the trail.
          </label>
        )}
        {additional.asked && (
          <div className="space-y-2 rounded-lg border border-gold/30 bg-gold/[0.05] p-3 text-sm" role="alert">
            <p className="text-ivory">Another estimate on this opportunity has already been accepted.</p>
            <p className="text-ivory-muted">If this is additional work, its total is added to the opportunity's value and it becomes its own project. If it changes work already accepted, don't record it here: make a change order on that project instead.</p>
            <label className="flex items-start gap-2 text-ivory-muted">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#b89a64]" checked={additional.confirmed} onChange={(e) => setAdditional({ asked: true, confirmed: e.target.checked })} />
              This is additional work, accepted separately.
            </label>
          </div>
        )}
        <p className="text-xs text-ivory-dim">Recording acceptance locks the estimate, wins the opportunity and freezes the payment amounts.</p>
      </form>
    </Dialog>
  );
}
