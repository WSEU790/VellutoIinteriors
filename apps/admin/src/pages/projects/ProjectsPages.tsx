import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, Outlet, useSearchParams } from 'react-router-dom';
import { CalendarClock, ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import {
  PROJECT_STATUS_LABELS,
  VENDOR_KIND_LABELS,
  VENDOR_KINDS,
  customerNumber,
  formatMargin,
  formatUsd,
  projectNumber,
  type ProjectListResponse,
  type ProjectReport,
  type Vendor,
  type VendorKind,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { ApiError, apiPatch, apiPost } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';
import { Money, ProjectStatusBadge, day } from '../../components/projects';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';

export function ProjectsLayout() {
  const { can } = useAuth();
  const fieldOnly = !can('projects:read');
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Operations" title="Project Management">
        {fieldOnly ? 'The jobs you are assigned to: schedule, tasks, punch list and progress.' : 'Accepted estimates delivered as projects, from kick-off to the final walkthrough.'}
      </PageHeader>
      {!fieldOnly && (
        <TabNav
          label="Projects"
          tabs={[
            { to: '/projects', label: 'Projects', end: true },
            { to: '/projects/vendors', label: 'Vendors' },
            ...(can('projects:financials') ? [{ to: '/projects/profitability', label: 'Profitability' }] : []),
          ]}
        />
      )}
      <Outlet />
    </div>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

const PAGE_SIZE = 25;
const TABS = ['active', 'completed', 'cancelled', 'all'] as const;
const TAB_LABEL: Record<(typeof TABS)[number], string> = { active: 'Active', completed: 'Completed', cancelled: 'Cancelled', all: 'All' };

export function ProjectsListPage() {
  useDocumentTitle('Projects');
  const { can } = useAuth();
  const fieldOnly = !can('projects:read');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const status = (params.get('status') ?? 'active') as (typeof TABS)[number];
  const mine = params.get('mine') === 'true';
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
    if (mine) q.set('mine', 'true');
    return `/api/projects?${q.toString()}`;
  }, [status, page, params, mine]);
  const { data, error, loading } = useApiData<ProjectListResponse>(apiPath);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Project status">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={status === t}
              onClick={() => update({ status: t === 'active' ? null : t })}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${status === t ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
        {!fieldOnly && (
          <div className="flex gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Whose projects">
            {[
              ['Everyone', false],
              ['Mine', true],
            ].map(([label, value]) => (
              <button
                key={String(label)}
                type="button"
                aria-pressed={mine === value}
                onClick={() => update({ mine: value ? 'true' : null })}
                className={`rounded-md px-3 py-1.5 text-sm ${mine === value ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
              >
                {String(label)}
              </button>
            ))}
          </div>
        )}
      </div>
      <label className="relative mb-4 block">
        <span className="sr-only">Search projects</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
        <input type="search" className="input pl-9" placeholder="Search title, customer, P-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading projects…
        </p>
      )}
      {data && (
        <>
          <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {data.items.length === 0 && (
              <li className="px-5 py-10 text-center text-ivory-muted">
                {fieldOnly ? 'You are not on any projects here yet.' : 'No projects here yet. Create one from an accepted estimate.'}
              </li>
            )}
            {data.items.map((p) => (
              <li key={p.id}>
                <Link to={`/projects/${p.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.6fr_1fr_auto] md:items-center md:gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs tabular text-ivory-dim">{projectNumber(p.number)}</span>
                      <span className="font-medium text-ivory">{p.title}</span>
                      <ProjectStatusBadge status={p.status} />
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ivory-muted">
                      {customerNumber(p.customer.number)} {p.customer.name}
                      {p.projectManager ? ` · ${p.projectManager.fullName}` : ''}
                    </p>
                  </div>
                  <div className="text-sm text-ivory-muted">
                    {p.nextVisitAt ? (
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                        Next visit {formatDateTime(p.nextVisitAt)}
                      </span>
                    ) : p.targetCompletionOn ? (
                      `Target ${day(p.targetCompletionOn)}`
                    ) : (
                      <span className="text-ivory-dim">No dates yet</span>
                    )}
                    <span className="block text-xs text-ivory-dim">
                      {p.openTasks} open task{p.openTasks === 1 ? '' : 's'} · {p.openPunchItems} punch item{p.openPunchItems === 1 ? '' : 's'}
                    </span>
                  </div>
                  {p.revisedContractCents !== null && (
                    <div className="text-right text-sm md:min-w-[9rem]">
                      <span className="tabular text-ivory">{formatUsd(p.revisedContractCents)}</span>
                      <span className="block text-xs text-ivory-dim">{p.outstandingCents! > 0 ? `${formatUsd(p.outstandingCents!)} outstanding` : 'Paid in full'}</span>
                    </div>
                  )}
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
                <button type="button" className="btn-secondary px-3 py-1.5" disabled={page === 0} onClick={() => update({ page: page > 1 ? String(page - 1) : null })}>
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
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vendors
// ---------------------------------------------------------------------------

export function VendorsPage() {
  useDocumentTitle('Vendors');
  const { can } = useAuth();
  const [showInactive, setShowInactive] = useState(false);
  const { data, error, reload } = useApiData<{ items: Vendor[] }>(`/api/vendors${showInactive ? '?includeInactive=true' : ''}`);
  const [editing, setEditing] = useState<Vendor | 'new' | null>(null);
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-ivory-muted">
          <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
          Show inactive vendors
        </label>
        {can('projects:write') && (
          <button type="button" className="btn-primary" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New vendor
          </button>
        )}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <ul className="card divide-y divide-white/[0.06]">
          {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No vendors yet. Add the suppliers and subcontractors you order from.</li>}
          {data.items.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="text-ivory">
                  {v.name} <span className="badge-neutral ml-1">{VENDOR_KIND_LABELS[v.kind]}</span>
                  {!v.active && <span className="badge-danger ml-1">Inactive</span>}
                </p>
                <p className="text-sm text-ivory-muted">{[v.contactName, v.phone, v.email, v.website].filter(Boolean).join(' · ') || 'No contact details'}</p>
              </div>
              {can('projects:write') && (
                <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setEditing(v)}>
                  Edit
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <VendorDialog
          vendor={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function VendorDialog({ vendor, onClose, onSaved }: { vendor: Vendor | null; onClose: () => void; onSaved: (v: Vendor) => void }) {
  const [form, setForm] = useState({
    kind: (vendor?.kind ?? 'supplier') as VendorKind,
    name: vendor?.name ?? '',
    contactName: vendor?.contactName ?? '',
    phone: vendor?.phone ?? '',
    email: vendor?.email ?? '',
    website: vendor?.website ?? '',
    notes: vendor?.notes ?? '',
    active: vendor?.active ?? true,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const { active, ...fields } = form;
      onSaved(vendor ? await apiPatch<Vendor>(`/api/vendors/${vendor.id}`, { ...fields, active }) : await apiPost<Vendor>('/api/vendors', fields));
    } catch (err) {
      setErrors(err instanceof ApiError ? { form: err.message, ...err.fieldErrors } : { form: 'Something went wrong.' });
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={vendor ? `Edit ${vendor.name}` : 'New vendor'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="vendor-form" className="btn-primary" disabled={busy || !form.name.trim()}>
            {busy && <Spinner />}
            Save vendor
          </button>
        </>
      }
    >
      <form id="vendor-form" className="space-y-4" onSubmit={(e) => void submit(e)} noValidate>
        {errors.form && <Alert tone="error">{Object.values(errors).find((x) => x !== errors.form) ?? errors.form}</Alert>}
        <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
          <Field label="Name" value={form.name} onChange={set('name')} error={errors.name} />
          <SelectField label="Kind" value={form.kind} onChange={(v) => setForm((f) => ({ ...f, kind: v as VendorKind }))} options={VENDOR_KINDS.map((k) => ({ value: k, label: VENDOR_KIND_LABELS[k] }))} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Contact" value={form.contactName} onChange={set('contactName')} />
          <Field label="Phone" value={form.phone} onChange={set('phone')} />
          <Field label="Email" type="email" value={form.email} onChange={set('email')} error={errors.email} />
          <Field label="Website" value={form.website} onChange={set('website')} />
        </div>
        <div>
          <label htmlFor="vendor-notes" className="label">
            Notes
          </label>
          <textarea id="vendor-notes" className="input min-h-[3.5rem]" value={form.notes} onChange={set('notes')} maxLength={2000} />
        </div>
        {vendor && (
          <label className="flex items-center gap-2 text-sm text-ivory-muted">
            <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={form.active} onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
            Active (inactive vendors can't be chosen for new orders)
          </label>
        )}
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Profitability
// ---------------------------------------------------------------------------

export function ProfitabilityPage() {
  useDocumentTitle('Project profitability');
  const [status, setStatus] = useState<'all' | 'active' | 'completed'>('all');
  const { data, error } = useApiData<ProjectReport>(`/api/projects/report?status=${status}`);
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Projects in the report">
        {(['all', 'active', 'completed'] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            onClick={() => setStatus(s)}
            className={`rounded-md px-3 py-1.5 text-sm ${status === s ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
          >
            {s === 'all' ? 'All but cancelled' : s === 'active' ? 'Active' : 'Completed'}
          </button>
        ))}
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-4">
            {[
              ['Revenue (before tax)', formatUsd(data.totals.revenueCents)],
              ['Actual costs', formatUsd(data.totals.costCents)],
              ['Gross profit', formatUsd(data.totals.grossProfitCents)],
              ['Margin', formatMargin(data.totals.marginBp)],
            ].map(([k, v]) => (
              <div key={k} className="card p-4">
                <p className="text-xs text-ivory-dim">{k}</p>
                <p className="mt-1 font-display text-2xl font-light tabular text-ivory">{v}</p>
              </div>
            ))}
          </div>
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[46rem] text-sm">
              <caption className="sr-only">Profitability by project</caption>
              <thead className="text-left text-xs text-ivory-dim">
                <tr className="border-b border-white/[0.07]">
                  <th className="px-4 py-3 font-normal">Project</th>
                  <th className="px-4 py-3 text-right font-normal">Revised contract</th>
                  <th className="px-4 py-3 text-right font-normal">Revenue</th>
                  <th className="px-4 py-3 text-right font-normal">Costs</th>
                  <th className="px-4 py-3 text-right font-normal">Profit</th>
                  <th className="px-4 py-3 text-right font-normal">Margin</th>
                  <th className="px-4 py-3 text-right font-normal">Outstanding</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {data.rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-ivory-muted">
                      No projects yet.
                    </td>
                  </tr>
                )}
                {data.rows.map((r) => (
                  <tr key={r.project.id}>
                    <td className="px-4 py-3">
                      <Link to={`/projects/${r.project.id}`} className="text-gold-light hover:underline">
                        {projectNumber(r.project.number)} {r.project.title}
                      </Link>
                      <span className="block text-xs text-ivory-dim">
                        {r.project.customer.name} · {PROJECT_STATUS_LABELS[r.project.status]}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right tabular">{formatUsd(r.revisedContractCents)}</td>
                    <td className="px-4 py-3 text-right tabular">{formatUsd(r.revenueCents)}</td>
                    <td className="px-4 py-3 text-right tabular">{formatUsd(r.costCents)}</td>
                    <td className="px-4 py-3 text-right">
                      <Money cents={r.grossProfitCents} className={r.grossProfitCents < 0 ? '!text-danger' : ''} />
                    </td>
                    <td className="px-4 py-3 text-right tabular">{formatMargin(r.marginBp)}</td>
                    <td className="px-4 py-3 text-right tabular">{formatUsd(r.outstandingCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ivory-dim">
            Revenue is the accepted estimate before tax plus approved change orders. Costs are the recorded job costs; voided entries don't count.
          </p>
        </>
      )}
    </div>
  );
}
