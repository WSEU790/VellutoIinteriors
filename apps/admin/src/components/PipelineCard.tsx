import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import type { PipelineSummary } from '@velluto/shared';
import { formatMoney } from '../lib/format';
import { useApiData } from '../lib/useApiData';
import { Spinner } from './ui';

/** Dashboard home: the open pipeline at a glance. */
export function PipelineCard() {
  const { data, error } = useApiData<PipelineSummary>('/api/opportunities/summary');
  const tiles: { label: string; value: string | number | undefined; to: string; urgent?: boolean }[] = [
    { label: 'Open value', value: data ? formatMoney(data.valueCents) : undefined, to: '/pipeline' },
    { label: 'Weighted forecast', value: data ? formatMoney(data.weightedCents) : undefined, to: '/pipeline' },
    { label: 'Closing this month', value: data ? formatMoney(data.closingThisMonth.valueCents) : undefined, to: '/pipeline/list?closing=this_month' },
    { label: 'Past close date', value: data?.overdue, to: '/pipeline/list?closing=overdue', urgent: !!data?.overdue },
  ];
  return (
    <section className="card p-5 sm:p-7 lg:col-span-3" aria-labelledby="pipeline-card-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="pipeline-card-heading" className="section-title">
          Sales pipeline
        </h2>
        <Link to="/pipeline" className="btn-ghost -mr-2 py-1 text-sm">
          Open board
          <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
      {error ? (
        <p className="mt-3 text-sm text-danger">{error}</p>
      ) : !data ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-ivory-muted" role="status">
          <Spinner /> Loading…
        </p>
      ) : (
        <>
          <ul className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {tiles.map((t) => (
              <li key={t.label}>
                <Link to={t.to} className="block rounded-lg border border-white/[0.07] bg-onyx-900/60 p-4 transition-colors hover:border-gold/30">
                  <span className={`block font-display text-3xl font-light tabular ${t.urgent ? 'text-danger' : 'text-ivory'}`}>{t.value}</span>
                  <span className="mt-1 block text-sm text-ivory-muted">{t.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-ivory-dim">
            {data.count} open opportunit{data.count === 1 ? 'y' : 'ies'}, {data.mine} of them yours.
          </p>
        </>
      )}
    </section>
  );
}
