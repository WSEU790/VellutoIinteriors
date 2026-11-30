import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Camera, ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import { LEAD_STATUS_INFO, LEAD_STATUSES, OPEN_LEAD_STATUSES, type LeadListResponse, type LeadSourceInfo, type LeadStatus } from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { formatAgo } from '../../lib/format';
import { PageHeader } from '../../components/PageHeader';
import { Alert, Spinner } from '../../components/ui';
import { FollowUpLabel, LeadStatusBadge } from '../../components/leads';
import { NewLeadDialog } from './NewLeadDialog';

const PAGE_SIZE = 25;
type Tab = 'open' | LeadStatus | 'all';
const TABS: Tab[] = ['open', ...LEAD_STATUSES, 'all'];
const tabLabel = (t: Tab) => (t === 'open' ? 'Open' : t === 'all' ? 'All' : LEAD_STATUS_INFO[t].label);

export default function LeadsPage() {
  useDocumentTitle('Leads');
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(params.get('q') ?? '');

  const status = (params.get('status') ?? 'open') as Tab;
  const owner = params.get('owner') ?? '';
  const due = params.get('due') === 'true';
  const source = params.get('source') ?? '';
  const sort = params.get('sort') ?? 'newest';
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

  // Debounce the search box into the URL.
  useEffect(() => {
    const t = window.setTimeout(() => {
      if ((params.get('q') ?? '') !== search.trim()) update({ q: search.trim() || null });
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const apiPath = useMemo(() => {
    const q = new URLSearchParams({ status, sort, limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    if (owner) q.set('owner', owner);
    if (due) q.set('due', 'true');
    if (source) q.set('source', source);
    if (params.get('q')) q.set('q', params.get('q')!);
    return `/api/leads?${q.toString()}`;
  }, [status, sort, page, owner, due, source, params]);

  const { data, error, loading, reload } = useApiData<LeadListResponse>(apiPath);
  const sources = useApiData<{ items: LeadSourceInfo[] }>('/api/marketing/sources').data?.items ?? [];
  const counts = data?.counts;
  const countFor = (t: Tab) => (!counts ? null : t === 'open' ? OPEN_LEAD_STATUSES.reduce((n, s) => n + counts[s], 0) : t === 'all' ? Object.values(counts).reduce((a, b) => a + b, 0) : counts[t]);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Sales" title="Lead Management">
        Every enquiry in one place. Website requests arrive here automatically.
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Whose leads">
          {[
            ['', 'Everyone'],
            ['me', 'Mine'],
            ['unassigned', 'Unassigned'],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={owner === value}
              onClick={() => update({ owner: value || null })}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${owner === value ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {can('leads:write') && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New lead
          </button>
        )}
      </div>

      <nav aria-label="Lead status" className="-mx-4 mb-4 overflow-x-auto border-b border-white/[0.07] px-4 sm:mx-0 sm:px-0">
        <ul className="flex gap-1">
          {TABS.map((t) => (
            <li key={t}>
              <button
                type="button"
                onClick={() => update({ status: t === 'open' ? null : t })}
                aria-current={status === t ? 'page' : undefined}
                aria-label={countFor(t) === null ? undefined : `${tabLabel(t)}, ${countFor(t)} lead${countFor(t) === 1 ? '' : 's'}`}
                className={`-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors ${status === t ? 'border-gold text-gold-light' : 'border-transparent text-ivory-muted hover:text-ivory'}`}
              >
                {tabLabel(t)}
                {countFor(t) !== null && <span className="rounded-full bg-white/[0.06] px-1.5 text-[0.7rem] tabular text-ivory-dim">{countFor(t)}</span>}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Search leads</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
          <input type="search" className="input pl-9" placeholder="Search name, email, phone, place…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select className="input" aria-label="Source" value={source} onChange={(e) => update({ source: e.target.value || null })}>
          <option value="">All sources</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Sort" value={sort} onChange={(e) => update({ sort: e.target.value === 'newest' ? null : e.target.value })}>
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="follow_up">Follow-up date</option>
        </select>
        <label className="flex items-center gap-2 rounded-md border border-white/10 bg-onyx-900 px-3 py-2.5 text-sm text-ivory-muted">
          <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={due} onChange={(e) => update({ due: e.target.checked ? 'true' : null })} />
          Follow-up due
        </label>
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading leads…
        </p>
      )}

      {data && (
        <>
          <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No leads match these filters.</li>}
            {data.items.map((l) => (
              <li key={l.id}>
                <Link to={`/leads/${l.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.6fr_1fr_1fr] md:items-center md:gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ivory">{l.name}</span>
                      <LeadStatusBadge status={l.status} />
                      {l.opportunity?.status === 'open' && <span className="badge-neutral">Pipeline: {l.opportunity.stageName}</span>}
                      {l.attachmentCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs text-ivory-dim" title={`${l.attachmentCount} photo(s)`}>
                          <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                          {l.attachmentCount}
                          <span className="sr-only">photos</span>
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ivory-muted">{[l.service, l.location].filter(Boolean).join(' · ') || l.email || l.phone}</p>
                  </div>
                  <div className="text-sm text-ivory-muted">
                    <span className="text-ivory-dim md:hidden">Source: </span>
                    {l.source.name}
                    {l.campaign && <span className="block truncate text-xs text-ivory-dim">{l.campaign.name}</span>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm md:block">
                    <span className={l.owner ? 'text-ivory-muted' : 'text-gold-light'}>{l.owner ? l.owner.fullName : 'Unassigned'}</span>
                    <span className="block text-xs text-ivory-dim">
                      {l.nextFollowUpAt ? <FollowUpLabel iso={l.nextFollowUpAt} /> : `Received ${formatAgo(l.createdAt).toLowerCase()}`}
                    </span>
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

      {creating && <NewLeadDialog onClose={() => setCreating(false)} onCreated={() => void reload()} />}
    </div>
  );
}
