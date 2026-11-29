import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import type { LeadSummary } from '@velluto/shared';
import { useApiData } from '../lib/useApiData';
import { Spinner } from './ui';

/** Dashboard home: what is waiting in the lead inbox. */
export function LeadsCard() {
  const { data, error } = useApiData<LeadSummary>('/api/leads/summary');
  const tiles: { label: string; value: number | undefined; to: string; urgent?: boolean }[] = [
    { label: 'New', value: data?.new, to: '/leads?status=new', urgent: !!data?.new },
    { label: 'Follow-ups due', value: data?.followUpsDue, to: '/leads?due=true&sort=follow_up', urgent: !!data?.followUpsDue },
    { label: 'Unassigned', value: data?.unassigned, to: '/leads?owner=unassigned' },
    { label: 'Mine (open)', value: data?.mine, to: '/leads?owner=me' },
  ];
  return (
    <section className="card p-5 sm:p-7 lg:col-span-2" aria-labelledby="leads-card-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="leads-card-heading" className="section-title">
          Leads
        </h2>
        <Link to="/leads" className="btn-ghost -mr-2 py-1 text-sm">
          Open inbox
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
          <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {tiles.map((t) => (
              <li key={t.label}>
                <Link to={t.to} className="block rounded-lg border border-white/[0.07] bg-onyx-900/60 p-4 transition-colors hover:border-gold/30">
                  <span className={`block font-display text-4xl font-light tabular ${t.urgent ? 'text-gold-light' : 'text-ivory'}`}>{t.value}</span>
                  <span className="mt-1 block text-sm text-ivory-muted">{t.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-ivory-dim">{data.open} open lead{data.open === 1 ? '' : 's'} in total.</p>
        </>
      )}
    </section>
  );
}
