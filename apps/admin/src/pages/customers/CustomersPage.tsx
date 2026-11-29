import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Building, ChevronLeft, ChevronRight, House, Plus, Search } from 'lucide-react';
import { customerNumber, MAINTENANCE_PLAN_LABELS, type CustomerListResponse } from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { PageHeader } from '../../components/PageHeader';
import { Alert, Spinner } from '../../components/ui';
import { NewCustomerDialog } from './NewCustomerDialog';

const PAGE_SIZE = 25;
const STATUS_TABS = [
  ['active', 'Active'],
  ['archived', 'Archived'],
  ['all', 'All'],
] as const;

export default function CustomersPage() {
  useDocumentTitle('Customers');
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(params.get('q') ?? '');

  const status = params.get('status') ?? 'active';
  const plan = params.get('plan') ?? '';
  const sort = params.get('sort') ?? 'name';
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
    const q = new URLSearchParams({ status, sort, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (plan) q.set('plan', plan);
    if (params.get('q')) q.set('q', params.get('q')!);
    return `/api/customers?${q.toString()}`;
  }, [status, plan, sort, page, params]);

  const { data, error, loading } = useApiData<CustomerListResponse>(apiPath);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Sales" title="Customer Management">
        Every client, their properties and their history in one place.
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Customer status">
          {STATUS_TABS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={status === value}
              onClick={() => update({ status: value === 'active' ? null : value })}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${status === value ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {can('customers:write') && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New customer
          </button>
        )}
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Search customers</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
          <input type="search" className="input pl-9" placeholder="Search name, company, email, phone, address, C-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select className="input" aria-label="Maintenance plan" value={plan} onChange={(e) => update({ plan: e.target.value || null })}>
          <option value="">Any plan or none</option>
          <option value="any">On a maintenance plan</option>
          <option value="quarterly">{MAINTENANCE_PLAN_LABELS.quarterly}</option>
          <option value="semiannual">{MAINTENANCE_PLAN_LABELS.semiannual}</option>
          <option value="annual">{MAINTENANCE_PLAN_LABELS.annual}</option>
        </select>
        <select className="input" aria-label="Sort" value={sort} onChange={(e) => update({ sort: e.target.value === 'name' ? null : e.target.value })}>
          <option value="name">Name A–Z</option>
          <option value="recent">Newest first</option>
        </select>
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading customers…
        </p>
      )}

      {data && (
        <>
          <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No customers match these filters.</li>}
            {data.items.map((c) => (
              <li key={c.id}>
                <Link to={`/customers/${c.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.5fr_1.4fr_auto] md:items-center md:gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      {c.kind === 'business' && <Building className="h-4 w-4 text-ivory-dim" aria-label="Business" />}
                      <span className="font-medium text-ivory">{c.kind === 'business' && c.companyName ? c.companyName : c.name}</span>
                      <span className="text-xs tabular text-ivory-dim">{customerNumber(c.number)}</span>
                      {c.status === 'archived' && <span className="badge-neutral">Archived</span>}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ivory-muted">
                      {[c.kind === 'business' && c.companyName ? c.name : null, c.phone, c.email].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="min-w-0 text-sm text-ivory-muted">
                    {c.primaryAddress ? (
                      <span className="flex items-center gap-1.5 truncate">
                        <House className="h-3.5 w-3.5 shrink-0 text-ivory-dim" aria-hidden="true" />
                        <span className="truncate">{c.primaryAddress}</span>
                      </span>
                    ) : (
                      <span className="text-ivory-dim">No property yet</span>
                    )}
                    {c.propertyCount > 1 && <span className="block text-xs text-ivory-dim">+{c.propertyCount - 1} more {c.propertyCount === 2 ? 'property' : 'properties'}</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 md:justify-end">
                    {c.onMaintenancePlan && <span className="badge-teal">Maintenance</span>}
                    {c.openLeadCount > 0 && (
                      <span className="badge-gold">
                        {c.openLeadCount} open lead{c.openLeadCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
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

      {creating && <NewCustomerDialog onClose={() => setCreating(false)} />}
    </div>
  );
}
