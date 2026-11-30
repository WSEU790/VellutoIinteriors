import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, Outlet, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import {
  CATALOG_KIND_LABELS,
  CATALOG_KINDS,
  customerNumber,
  ESTIMATE_STATUS_LABELS,
  estimateNumber,
  formatUsd,
  type CatalogItem,
  type CatalogKind,
  type EstimateDetailResponse,
  type EstimateListResponse,
  type EstimateSettings,
  type OpportunityListResponse,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiGet, apiPatch, apiPost, apiPut } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';
import { bpToInput, EstimateStatusBadge } from '../../components/estimates';
import { dayToDate, MoneyInput } from '../../components/pipeline';
import { errorText } from '../../components/record';
import { Alert, Dialog, Field, SelectField, Spinner } from '../../components/ui';
import { PaymentScheduleEditor, PercentField } from './EstimateEditor';

export function EstimatesLayout() {
  const { can } = useAuth();
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Sales" title="Estimates & Proposals">
        Priced proposals for each job, issued as Velluto PDFs, with every revision kept.
      </PageHeader>
      <TabNav
        label="Estimates"
        tabs={[
          { to: '/estimates', label: 'Estimates', end: true },
          { to: '/estimates/catalog', label: 'Catalogue' },
          ...(can('estimates:manage') ? [{ to: '/estimates/settings', label: 'Proposal settings' }] : []),
        ]}
      />
      <Outlet />
    </div>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

const PAGE_SIZE = 25;
const TABS = ['active', 'draft', 'issued', 'expired', 'accepted', 'declined', 'void', 'all'] as const;
const tabLabel = (t: (typeof TABS)[number]) => (t === 'active' ? 'Active' : t === 'all' ? 'All' : ESTIMATE_STATUS_LABELS[t]);

export function EstimatesListPage() {
  useDocumentTitle('Estimates');
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const [creating, setCreating] = useState(false);
  const status = (params.get('status') ?? 'active') as (typeof TABS)[number];
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);
  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (!('page' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };
  useEffect(() => {
    const t = window.setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) update({ q: search.trim() || null });
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const apiPath = useMemo(() => {
    const q = new URLSearchParams({ status, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (params.get('q')) q.set('q', params.get('q')!);
    return `/api/estimates?${q.toString()}`;
  }, [status, page, params]);
  const { data, error, loading } = useApiData<EstimateListResponse>(apiPath);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Estimate status">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={status === t}
              onClick={() => update({ status: t === 'active' ? null : t })}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${status === t ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
            >
              {tabLabel(t)}
            </button>
          ))}
        </div>
        {can('estimates:write') && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New estimate
          </button>
        )}
      </div>
      <label className="relative mb-4 block">
        <span className="sr-only">Search estimates</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
        <input type="search" className="input pl-9" placeholder="Search title, customer, job, E-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading estimates…
        </p>
      )}
      {data && (
        <>
          <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No estimates here yet. Start one from an opportunity, or with New estimate.</li>}
            {data.items.map((e) => (
              <li key={e.id}>
                <Link to={`/estimates/${e.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.6fr_1fr_auto] md:items-center md:gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs tabular text-ivory-dim">{estimateNumber(e.number)}</span>
                      <span className="font-medium text-ivory">{e.title}</span>
                      <EstimateStatusBadge status={e.status} />
                      {e.hasDraft && e.status !== 'draft' && <span className="badge-neutral">Revising</span>}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ivory-muted">
                      {customerNumber(e.customer.number)} {e.customer.companyName ?? e.customer.name} · {e.opportunity.title}
                    </p>
                  </div>
                  <div className="text-sm text-ivory-dim">
                    Version {e.latestVersion}
                    {e.validUntil && e.status === 'issued' && <span className="block text-xs">Valid until {formatDate(dayToDate(e.validUntil).toISOString())}</span>}
                  </div>
                  <span className="tabular text-gold-light md:text-right">{formatUsd(e.totalCents)}</span>
                </Link>
              </li>
            ))}
          </ul>
          {data.total > PAGE_SIZE && (
            <div className="mt-4 flex items-center justify-between text-sm text-ivory-muted">
              <span>
                {page * PAGE_SIZE + 1}–{Math.min(data.total, (page + 1) * PAGE_SIZE)} of {data.total}
              </span>
              <div className="flex gap-2">
                <button type="button" className="btn-secondary px-3 py-1.5" disabled={page === 0} onClick={() => update({ page: page - 1 ? String(page - 1) : null })}>
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  Previous
                </button>
                <button type="button" className="btn-secondary px-3 py-1.5" disabled={(page + 1) * PAGE_SIZE >= data.total} onClick={() => update({ page: String(page + 1) })}>
                  Next
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {creating && <NewEstimateDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

/** Starts an estimate for an open or won opportunity, found by search. */
export function NewEstimateDialog({ onClose, opportunity }: { onClose: () => void; opportunity?: { id: string; title: string } }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<OpportunityListResponse['items'] | null>(null);
  const [chosen, setChosen] = useState(opportunity ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (opportunity) return;
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      const query = new URLSearchParams({ status: 'all', sort: 'updated', limit: '8' });
      if (q.trim()) query.set('q', q.trim());
      apiGet<OpportunityListResponse>(`/api/opportunities?${query.toString()}`, ctrl.signal)
        .then((r) => setResults(r.items.filter((o) => o.status !== 'lost')))
        .catch(() => {});
    }, 250);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [q, opportunity]);
  const create = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const created = await apiPost<EstimateDetailResponse>('/api/estimates', { opportunityId: chosen.id });
      navigate(`/estimates/${created.estimate.id}`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="New estimate"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" disabled={!chosen || busy} onClick={() => void create()}>
            {busy && <Spinner />}
            Create draft
          </button>
        </>
      }
    >
      {error && <Alert tone="error">{error}</Alert>}
      {chosen ? (
        <p className="text-sm text-ivory-muted">
          A draft estimate for <span className="text-ivory">{chosen.title}</span>, with your standard terms, tax rate, validity and payment schedule.
          {!opportunity && (
            <button type="button" className="ml-2 text-gold-light hover:underline" onClick={() => setChosen(null)}>
              Change
            </button>
          )}
        </p>
      ) : (
        <>
          <label className="relative block">
            <span className="label">Which job is it for?</span>
            <Search className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 text-ivory-dim" aria-hidden="true" />
            <input type="search" className="input pl-9" placeholder="Search opportunities by title or customer" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {results && (
            <ul className="max-h-64 divide-y divide-white/[0.06] overflow-y-auto rounded-md border border-white/[0.07]" aria-label="Opportunities">
              {results.length === 0 && <li className="px-3 py-2.5 text-sm text-ivory-dim">No open or won opportunities match. Estimates start from the sales pipeline.</li>}
              {results.map((o) => (
                <li key={o.id}>
                  <button type="button" className="w-full px-3 py-2.5 text-left text-sm hover:bg-white/[0.04]" onClick={() => setChosen({ id: o.id, title: o.title })}>
                    <span className="text-ivory">{o.title}</span>
                    <span className="block text-xs text-ivory-dim">
                      {customerNumber(o.customer.number)} {o.customer.companyName ?? o.customer.name} · {o.status === 'open' ? o.stage.name : 'Won'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

export function CatalogPage() {
  useDocumentTitle('Catalogue');
  const { can } = useAuth();
  const manage = can('estimates:manage');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'' | CatalogKind>('');
  const [inactive, setInactive] = useState(false);
  const [editing, setEditing] = useState<CatalogItem | 'new' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const path = useMemo(() => {
    const query = new URLSearchParams();
    if (q.trim()) query.set('q', q.trim());
    if (kind) query.set('kind', kind);
    if (inactive) query.set('includeInactive', 'true');
    return `/api/catalog?${query.toString()}`;
  }, [q, kind, inactive]);
  const { data, error, reload } = useApiData<{ items: CatalogItem[] }>(path);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ivory-muted">Reusable services, labor and materials. Estimates copy the price when a line is added, so changing a price here never alters an estimate already prepared.</p>
        {manage && (
          <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add item
          </button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Search the catalogue</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
          <input type="search" className="input pl-9" placeholder="Search name, code or description" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <select className="input" aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as '' | CatalogKind)}>
          <option value="">All kinds</option>
          {CATALOG_KINDS.map((k) => (
            <option key={k} value={k}>
              {CATALOG_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2 rounded-md border border-white/10 bg-onyx-900 px-3 py-2.5 text-sm text-ivory-muted">
          <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
          Show inactive
        </label>
      </div>
      {message && <Alert tone="success">{message}</Alert>}
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <ul className="card divide-y divide-white/[0.06]" aria-label="Catalogue items">
          {data.items.length === 0 && <li className="px-5 py-8 text-center text-sm text-ivory-muted">No items{manage ? ' yet. Add the services, labor and materials you price most often.' : '.'}</li>}
          {data.items.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className={i.active ? 'text-ivory' : 'text-ivory-dim line-through'}>{i.name}</p>
                <p className="text-xs text-ivory-dim">
                  {CATALOG_KIND_LABELS[i.kind]}
                  {i.code ? ` · ${i.code}` : ''}
                  {i.taxable ? ' · taxable' : ''}
                  {i.description ? ` · ${i.description}` : ''}
                </p>
              </div>
              <span className="tabular text-ivory">
                {formatUsd(i.unitPriceCents)} <span className="text-ivory-dim">/ {i.unit}</span>
              </span>
              {manage && (
                <button type="button" className="btn-ghost px-2.5 py-1 text-sm" onClick={() => setEditing(i)} aria-label={`Edit ${i.name}`}>
                  Edit
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <CatalogItemDialog
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            setMessage(text);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function CatalogItemDialog({ item, onClose, onSaved }: { item: CatalogItem | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [form, setForm] = useState({ kind: item?.kind ?? ('labor' as CatalogKind), code: item?.code ?? '', name: item?.name ?? '', description: item?.description ?? '', unit: item?.unit ?? 'each', taxable: item?.taxable ?? false });
  const [price, setPrice] = useState<number | null>(item?.unitPriceCents ?? null);
  const [priceOk, setPriceOk] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: 'code' | 'name' | 'description' | 'unit') => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async (patch?: Record<string, unknown>) => {
    if (!patch && (!priceOk || price === null)) return setErrors({ unitPriceCents: 'Enter a price.' });
    setBusy(true);
    setErrors({});
    try {
      const body = patch ?? { ...form, unitPriceCents: price };
      if (item) await apiPatch(`/api/catalog/${item.id}`, body);
      else await apiPost('/api/catalog', body);
      onSaved(patch ? (patch.active ? 'Item reactivated.' : 'Item deactivated. Estimates that use it keep their lines.') : item ? 'Item saved.' : 'Item added.');
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={item ? 'Edit catalogue item' : 'Add catalogue item'}
      onClose={onClose}
      footer={
        <>
          {item && (
            <button type="button" className="btn-ghost sm:mr-auto" disabled={busy} onClick={() => void save({ active: !item.active })}>
              {item.active ? 'Deactivate' : 'Reactivate'}
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="catalog-form" className="btn-primary" disabled={busy}>
            {busy && <Spinner />}
            Save
          </button>
        </>
      }
    >
      <form
        id="catalog-form"
        className="space-y-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void save();
        }}
        noValidate
      >
        {errors.form && <Alert tone="error">{errors.form}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label="Kind" value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v as CatalogKind }))} options={CATALOG_KINDS.map((k) => ({ value: k, label: CATALOG_KIND_LABELS[k] }))} />
          <Field label="Code (optional)" value={form.code} onChange={set('code')} error={errors.code} />
        </div>
        <Field label="Name" value={form.name} onChange={set('name')} error={errors.name} />
        <Field label="Description (optional)" value={form.description} onChange={set('description')} error={errors.description} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyInput label="Unit price ($)" cents={price} onChange={(c, ok) => (setPrice(c), setPriceOk(ok))} error={errors.unitPriceCents} />
          <Field label="Unit" placeholder="each, hour, sq ft, linear ft" value={form.unit} onChange={set('unit')} error={errors.unit} />
        </div>
        <label className="flex items-center gap-2 text-sm text-ivory-muted">
          <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={form.taxable} onChange={(e) => setForm((f) => ({ ...f, taxable: e.target.checked }))} />
          Taxable (sales tax applies when an estimate has a tax rate)
        </label>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Proposal settings
// ---------------------------------------------------------------------------

export function EstimateSettingsPage() {
  useDocumentTitle('Proposal settings');
  const { data, setData, error } = useApiData<EstimateSettings>('/api/estimates/settings');
  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data)
    return (
      <p className="flex items-center gap-2 text-ivory-muted" role="status">
        <Spinner /> Loading settings…
      </p>
    );
  return <SettingsForm settings={data} onSaved={setData} />;
}

function SettingsForm({ settings, onSaved }: { settings: EstimateSettings; onSaved: (s: EstimateSettings) => void }) {
  const { updatedAt: _u, ...initial } = settings;
  const [form, setForm] = useState(initial);
  const [taxOk, setTaxOk] = useState(true);
  const [scheduleOk, setScheduleOk] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: 'businessName' | 'tagline' | 'address' | 'phone' | 'email' | 'website' | 'licenseNumber' | 'defaultTerms') => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!taxOk || !scheduleOk) return;
    setBusy(true);
    setErrors({});
    setMessage(null);
    try {
      const saved = await apiPut<EstimateSettings>('/api/estimates/settings', {
        ...form,
        tagline: form.tagline ?? '',
        address: form.address ?? '',
        phone: form.phone ?? '',
        email: form.email ?? '',
        website: form.website ?? '',
        licenseNumber: form.licenseNumber ?? '',
      });
      onSaved(saved);
      setMessage('Settings saved. New estimates and proposals issued from now on use them; issued proposals keep what they printed.');
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: Object.values(err.fieldErrors)[0] ?? err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-6" onSubmit={(e) => void submit(e)} noValidate>
      {errors.form && <Alert tone="error">{errors.form}</Alert>}
      {message && <Alert tone="success">{message}</Alert>}
      <section className="card space-y-4 p-5" aria-label="Business details">
        <h2 className="section-title">Business details on proposals</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business name" value={form.businessName} onChange={set('businessName')} error={errors.businessName} />
          <Field label="Tagline" value={form.tagline ?? ''} onChange={set('tagline')} error={errors.tagline} />
          <Field label="Phone" value={form.phone ?? ''} onChange={set('phone')} error={errors.phone} />
          <Field label="Email" type="email" value={form.email ?? ''} onChange={set('email')} error={errors.email} />
          <Field label="Website" value={form.website ?? ''} onChange={set('website')} error={errors.website} />
          <Field label="License number" value={form.licenseNumber ?? ''} onChange={set('licenseNumber')} error={errors.licenseNumber} />
        </div>
        <Field label="Address" value={form.address ?? ''} onChange={set('address')} error={errors.address} />
      </section>
      <section className="card space-y-4 p-5" aria-label="Defaults">
        <h2 className="section-title">Defaults for new estimates</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <PercentField
            label="Tax rate (%)"
            bp={form.defaultTaxRateBp}
            max={2500}
            onChange={(bp) => {
              setTaxOk(bp !== null);
              if (bp !== null) setForm((f) => ({ ...f, defaultTaxRateBp: bp }));
            }}
          />
          <Field
            label="Valid for (days)"
            inputMode="numeric"
            value={String(form.defaultValidDays)}
            onChange={(e) => setForm((f) => ({ ...f, defaultValidDays: Number(e.target.value.replace(/\D/g, '')) || 0 }))}
            error={errors.defaultValidDays}
          />
        </div>
        <p className="text-xs text-ivory-dim">Currently {bpToInput(form.defaultTaxRateBp)}%. Confirm with your accountant which work and materials are taxable.</p>
        <div>
          <p className="label">Payment schedule</p>
          <PaymentScheduleEditor payments={form.defaultPaymentSchedule} onChange={(p) => setForm((f) => ({ ...f, defaultPaymentSchedule: p }))} onInvalid={(bad) => setScheduleOk(!bad)} />
          {errors.defaultPaymentSchedule && <p className="mt-1.5 text-xs text-danger">{errors.defaultPaymentSchedule}</p>}
        </div>
        <div>
          <label htmlFor="settings-terms" className="label">
            Terms & conditions
          </label>
          <textarea id="settings-terms" className="input min-h-[14rem] text-sm" value={form.defaultTerms} onChange={set('defaultTerms')} maxLength={20000} />
          <p className="mt-1.5 text-xs text-ivory-dim">Have these reviewed by your attorney, including any notices Florida law requires for residential construction contracts.</p>
        </div>
      </section>
      <button type="submit" className="btn-primary" disabled={busy || !taxOk || !scheduleOk}>
        {busy && <Spinner />}
        Save settings
      </button>
    </form>
  );
}

