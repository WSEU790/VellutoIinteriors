import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Link, Outlet, useOutletContext, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, GripVertical, Plus, Search } from 'lucide-react';
import {
  LOST_REASON_LABELS,
  type OpportunityListItem,
  type OpportunityListResponse,
  type PipelineBoard,
  type PipelineResults,
  type PipelineStagesResponse,
  type PipelineSummary,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { apiPatch } from '../../lib/api';
import { formatDate, formatMoney, formatPercent } from '../../lib/format';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';
import { CloseDate, isoDay, OpportunityBadge } from '../../components/pipeline';
import { errorText } from '../../components/record';
import { Alert, Spinner } from '../../components/ui';
import { NewOpportunityDialog } from './NewOpportunityDialog';

interface PipelineContext {
  owner: string;
  /** Called after a change so the headline figures refresh. */
  refreshSummary: () => void;
}

const customerName = (c: OpportunityListItem['customer']) => c.companyName ?? c.name;

function Figure({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-white/[0.07] bg-onyx-800 p-4">
      <dt className="text-xs uppercase tracking-wider text-ivory-dim">{label}</dt>
      <dd className="mt-1 font-display text-3xl font-light tabular text-ivory">{value}</dd>
      {sub && <dd className="mt-0.5 text-xs text-ivory-dim">{sub}</dd>}
    </div>
  );
}

export function PipelineLayout() {
  useDocumentTitle('Sales pipeline');
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const owner = params.get('owner') === 'me' ? 'me' : '';
  const [creating, setCreating] = useState(false);
  const summary = useApiData<PipelineSummary>('/api/opportunities/summary');
  const keep = owner ? '?owner=me' : '';

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader eyebrow="Sales" title="Sales Pipeline">
        Every job being sold, by stage, with what it is worth.
      </PageHeader>

      {summary.data && (
        <dl className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Figure label="Open value" value={formatMoney(summary.data.valueCents)} sub={`${summary.data.count} open opportunit${summary.data.count === 1 ? 'y' : 'ies'}`} />
          <Figure label="Weighted forecast" value={formatMoney(summary.data.weightedCents)} sub="Value × stage probability" />
          <Figure label="Closing this month" value={formatMoney(summary.data.closingThisMonth.valueCents)} sub={`${summary.data.closingThisMonth.count} expected`} />
          <Figure label="Past close date" value={summary.data.overdue} sub={summary.data.overdue ? <Link to={`/pipeline/list?closing=overdue`} className="text-gold-light hover:underline">Review them</Link> : 'All on schedule'} />
        </dl>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Whose opportunities">
          {[
            ['', 'Everyone'],
            ['me', 'Mine'],
          ].map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={owner === value}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (value) next.set('owner', value);
                else next.delete('owner');
                setParams(next, { replace: true });
              }}
              className={`rounded-md px-3 py-1.5 text-sm transition-colors ${owner === value ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
            >
              {label}
            </button>
          ))}
        </div>
        {can('pipeline:write') && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New opportunity
          </button>
        )}
      </div>

      <TabNav
        label="Pipeline views"
        tabs={[
          { to: `/pipeline${keep}`, label: 'Board', end: true },
          { to: `/pipeline/list${keep}`, label: 'List' },
          { to: '/pipeline/results', label: 'Results' },
        ]}
      />
      <Outlet context={{ owner, refreshSummary: () => void summary.reload() } satisfies PipelineContext} />
      {creating && <NewOpportunityDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

export function PipelineBoardView() {
  const { owner, refreshSummary } = useOutletContext<PipelineContext>();
  const { can } = useAuth();
  const canMove = can('pipeline:write');
  const { data, setData, error, loading, reload } = useApiData<PipelineBoard>(`/api/opportunities/board${owner ? '?owner=me' : ''}`);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const move = async (oppId: string, stageId: string) => {
    if (!data) return;
    const from = data.columns.find((c) => c.items.some((i) => i.id === oppId));
    const to = data.columns.find((c) => c.stage.id === stageId);
    if (!from || !to || from === to) return;
    const item = from.items.find((i) => i.id === oppId)!;
    const before = data;
    // Move the card straight away; the server's answer follows.
    setData({
      ...data,
      columns: data.columns.map((c) =>
        c === from ? { ...c, items: c.items.filter((i) => i.id !== oppId) } : c === to ? { ...c, items: [...c.items, { ...item, stage: { id: to.stage.id, name: to.stage.name, probability: to.stage.probability } }] } : c,
      ),
    });
    setMessage(null);
    try {
      await apiPatch(`/api/opportunities/${oppId}`, { stageId });
      void reload();
      refreshSummary();
    } catch (err) {
      setData(before);
      setMessage(errorText(err));
    }
  };

  if (!data) {
    return error ? (
      <Alert tone="error">{error}</Alert>
    ) : loading ? (
      <p className="flex items-center gap-2 text-ivory-muted" role="status">
        <Spinner /> Loading the board…
      </p>
    ) : null;
  }

  return (
    <div>
      {message && (
        <div className="mb-3">
          <Alert tone="error">{message}</Alert>
        </div>
      )}
      {canMove && <p className="mb-3 hidden text-xs text-ivory-dim md:block">Drag a card to move it to another stage, or open it to move it from its page.</p>}
      <div className="-mx-4 flex snap-x gap-4 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0" aria-label="Pipeline board">
        {data.columns.map((col) => (
          <section
            key={col.stage.id}
            aria-label={`${col.stage.name}, ${col.items.length} opportunit${col.items.length === 1 ? 'y' : 'ies'}`}
            className={`flex w-72 shrink-0 snap-start flex-col rounded-xl border bg-onyx-900/60 transition-colors ${over === col.stage.id ? 'border-gold/50 bg-gold/[0.04]' : 'border-white/[0.06]'}`}
            onDragOver={(e: DragEvent) => {
              if (!dragging) return;
              e.preventDefault();
              setOver(col.stage.id);
            }}
            onDragLeave={() => setOver((o) => (o === col.stage.id ? null : o))}
            onDrop={(e: DragEvent) => {
              e.preventDefault();
              const id = e.dataTransfer.getData('text/plain') || dragging;
              setOver(null);
              setDragging(null);
              if (id) void move(id, col.stage.id);
            }}
          >
            <header className="border-b border-white/[0.06] px-3.5 py-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-medium text-ivory">{col.stage.name}</h2>
                <span className="text-xs tabular text-ivory-dim">{col.stage.probability}%</span>
              </div>
              <p className="mt-0.5 text-xs tabular text-ivory-dim">
                {col.items.length} · {formatMoney(col.valueCents)} · weighted {formatMoney(col.weightedCents)}
              </p>
            </header>
            <ul className="flex min-h-[6rem] flex-1 flex-col gap-2 p-2">
              {col.items.map((o) => (
                <li
                  key={o.id}
                  draggable={canMove}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', o.id);
                    e.dataTransfer.effectAllowed = 'move';
                    setDragging(o.id);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  className={`group rounded-lg border border-white/[0.07] bg-onyx-800 transition-colors hover:border-gold/30 ${dragging === o.id ? 'opacity-50' : ''}`}
                >
                  <Link to={`/pipeline/${o.id}`} className="block p-3" draggable={false}>
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium leading-snug text-ivory">{o.title}</span>
                      {canMove && <GripVertical className="mt-0.5 hidden h-4 w-4 shrink-0 cursor-grab text-ivory-dim md:block" aria-hidden="true" />}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-ivory-muted">{customerName(o.customer)}</p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                      <span className="tabular text-gold-light">{formatMoney(o.valueCents)}</span>
                      <CloseDate day={o.expectedCloseOn} open />
                    </div>
                    {o.owner && <p className="mt-1 text-[0.7rem] text-ivory-dim">{o.owner.fullName}</p>}
                  </Link>
                </li>
              ))}
              {col.items.length === 0 && <li className="px-2 py-6 text-center text-xs text-ivory-dim">Nothing here</li>}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-1 text-xs text-ivory-dim">
        {data.totals.count} open · {formatMoney(data.totals.valueCents)} · weighted {formatMoney(data.totals.weightedCents)}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

const PAGE_SIZE = 25;
const STATUS_TABS = [
  ['open', 'Open'],
  ['won', 'Won'],
  ['lost', 'Lost'],
  ['all', 'All'],
] as const;

export function PipelineListView() {
  const { owner } = useOutletContext<PipelineContext>();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? 'open';
  const stage = params.get('stage') ?? '';
  const closing = params.get('closing') ?? '';
  const sort = params.get('sort') ?? 'close_date';
  const page = Math.max(0, Number(params.get('page') ?? 0) || 0);
  const stages = useApiData<PipelineStagesResponse>('/api/pipeline/stages').data?.items ?? [];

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
    if (owner) q.set('owner', owner);
    if (stage) q.set('stage', stage);
    if (closing) q.set('closing', closing);
    if (params.get('q')) q.set('q', params.get('q')!);
    return `/api/opportunities?${q.toString()}`;
  }, [status, sort, page, owner, stage, closing, params]);
  const { data, error, loading } = useApiData<OpportunityListResponse>(apiPath);

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1 sm:w-fit" role="group" aria-label="Outcome">
        {STATUS_TABS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => update({ status: value === 'open' ? null : value })}
            className={`rounded-md px-3 py-1.5 text-sm transition-colors ${status === value ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]">
        <label className="relative block">
          <span className="sr-only">Search opportunities</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
          <input type="search" className="input pl-9" placeholder="Search title, service, customer or C-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <select className="input" aria-label="Stage" value={stage} onChange={(e) => update({ stage: e.target.value || null })}>
          <option value="">All stages</option>
          {stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.active ? '' : ' (inactive)'}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Expected close" value={closing} onChange={(e) => update({ closing: e.target.value || null })}>
          <option value="">Any close date</option>
          <option value="overdue">Past close date</option>
          <option value="this_month">Closing this month</option>
          <option value="next_30_days">Next 30 days</option>
        </select>
        <select className="input" aria-label="Sort" value={sort} onChange={(e) => update({ sort: e.target.value === 'close_date' ? null : e.target.value })}>
          <option value="close_date">Close date</option>
          <option value="value">Highest value</option>
          <option value="recent">Newest</option>
          <option value="updated">Recently updated</option>
        </select>
      </div>

      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading opportunities…
        </p>
      )}
      {data && (
        <>
          <p className="mb-2 text-sm text-ivory-muted">
            {data.totals.count} opportunit{data.totals.count === 1 ? 'y' : 'ies'} · {formatMoney(data.totals.valueCents)}
            {data.totals.weightedCents > 0 && ` · weighted ${formatMoney(data.totals.weightedCents)}`}
          </p>
          <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No opportunities match these filters.</li>}
            {data.items.map((o) => (
              <li key={o.id}>
                <Link to={`/pipeline/${o.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.6fr_1fr_auto] md:items-center md:gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ivory">{o.title}</span>
                      <OpportunityBadge status={o.status} stageName={o.stage.name} />
                    </div>
                    <p className="mt-0.5 truncate text-sm text-ivory-muted">{[customerName(o.customer), o.service].filter(Boolean).join(' · ')}</p>
                  </div>
                  <div className="text-sm">
                    {o.status === 'open' ? <CloseDate day={o.expectedCloseOn} open /> : <span className="text-ivory-dim">Closed {formatDate(o.closedAt)}</span>}
                    <span className="block text-xs text-ivory-dim">{o.owner?.fullName ?? 'Unassigned'}</span>
                  </div>
                  <span className="tabular text-gold-light md:text-right">{formatMoney(o.valueCents)}</span>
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
    </div>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

const PRESETS = [
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
  { label: 'Last 12 months', days: 365 },
];

export function PipelineResultsView() {
  useDocumentTitle('Pipeline results');
  const [range, setRange] = useState(() => {
    const to = new Date();
    return { from: isoDay(new Date(to.getFullYear(), to.getMonth(), to.getDate() - 89)), to: isoDay(to) };
  });
  const { data, error, loading } = useApiData<PipelineResults>(`/api/opportunities/results?from=${range.from}&to=${range.to}`);
  const setPreset = (days: number) => {
    const to = new Date();
    setRange({ from: isoDay(new Date(to.getFullYear(), to.getMonth(), to.getDate() - (days - 1))), to: isoDay(to) });
  };
  const maxLost = Math.max(1, ...(data?.lostByReason.map((r) => r.count) ?? []));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="text-sm text-ivory-dim">
          Opportunities won or lost {formatDate(`${range.from}T12:00:00`)} – {formatDate(`${range.to}T12:00:00`)}.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          {PRESETS.map((p) => (
            <button key={p.days} type="button" className="btn-secondary px-2.5 py-1.5 text-xs" onClick={() => setPreset(p.days)}>
              {p.label}
            </button>
          ))}
          <label className="text-xs text-ivory-dim">
            From
            <input type="date" className="input mt-1 py-1.5 text-sm" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))} />
          </label>
          <label className="text-xs text-ivory-dim">
            To
            <input type="date" className="input mt-1 py-1.5 text-sm" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))} />
          </label>
        </div>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {!data && loading && (
        <p className="flex items-center gap-2 text-ivory-muted" role="status">
          <Spinner /> Loading results…
        </p>
      )}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure label="Won" value={formatMoney(data.won.valueCents)} sub={`${data.won.count} job${data.won.count === 1 ? '' : 's'}`} />
            <Figure label="Lost" value={formatMoney(data.lost.valueCents)} sub={`${data.lost.count} job${data.lost.count === 1 ? '' : 's'}`} />
            <Figure label="Win rate" value={formatPercent(data.winRate)} sub="Won ÷ (won + lost)" />
            <Figure label="Days to win" value={data.averageDaysToWin === null ? '—' : data.averageDaysToWin.toFixed(data.averageDaysToWin < 10 ? 1 : 0)} sub="Average, from creation" />
          </dl>
          <div className="grid gap-6 lg:grid-cols-2">
            <section className="card p-5" aria-labelledby="lost-reasons">
              <h2 id="lost-reasons" className="section-title mb-3">
                Why jobs were lost
              </h2>
              {data.lostByReason.length === 0 ? (
                <p className="text-sm text-ivory-dim">No losses in this period.</p>
              ) : (
                <ul className="space-y-3">
                  {data.lostByReason.map((r) => (
                    <li key={r.reason} className="text-sm">
                      <div className="flex justify-between gap-2">
                        <span className="text-ivory">{LOST_REASON_LABELS[r.reason]}</span>
                        <span className="tabular text-ivory-muted">
                          {r.count} · {formatMoney(r.valueCents)}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/[0.05]" aria-hidden="true">
                        <div className="h-full rounded-full bg-danger/70" style={{ width: `${(r.count / maxLost) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card overflow-hidden" aria-labelledby="by-stage">
              <h2 id="by-stage" className="section-title px-5 pt-5">
                Stage reached when closed
              </h2>
              {data.byStage.length === 0 ? (
                <p className="px-5 pb-5 pt-3 text-sm text-ivory-dim">Nothing closed in this period.</p>
              ) : (
                <table className="mt-3 w-full text-sm">
                  <thead>
                    <tr className="border-b border-white/[0.07] text-left text-xs text-ivory-dim">
                      <th scope="col" className="px-5 py-2 font-normal">
                        Stage
                      </th>
                      <th scope="col" className="px-5 py-2 text-right font-normal">
                        Won
                      </th>
                      <th scope="col" className="px-5 py-2 text-right font-normal">
                        Lost
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {data.byStage.map((r) => (
                      <tr key={r.stage.id}>
                        <th scope="row" className="px-5 py-2.5 text-left font-normal text-ivory">
                          {r.stage.name}
                        </th>
                        <td className="px-5 py-2.5 text-right tabular text-teal-300">{r.won}</td>
                        <td className="px-5 py-2.5 text-right tabular text-ivory-muted">{r.lost}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
