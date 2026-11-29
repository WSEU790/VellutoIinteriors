import type { ReactNode } from 'react';
import { Activity, Database, RefreshCw, Server, Timer } from 'lucide-react';
import { useHealth, type HealthState } from '../lib/useHealth';
import { formatDuration, formatTime } from '../lib/format';

type Tone = 'ok' | 'bad' | 'pending';

function Dot({ tone }: { tone: Tone }) {
  const color = tone === 'ok' ? 'bg-teal-400' : tone === 'bad' ? 'bg-danger' : 'bg-ivory-dim';
  return (
    <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
      {tone === 'ok' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-40" />}
      <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${color}`} />
    </span>
  );
}

function Row({ icon, label, value, tone }: { icon: ReactNode; label: string; value: ReactNode; tone?: Tone }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <dt className="flex items-center gap-2.5 text-ivory-muted">
        {icon}
        {label}
      </dt>
      <dd className="flex items-center gap-2 text-right text-ivory tabular">
        {tone && <Dot tone={tone} />}
        {value}
      </dd>
    </div>
  );
}

function summary(state: HealthState): { tone: Tone; text: string } {
  if (state.phase === 'loading') return { tone: 'pending', text: 'Checking…' };
  if (state.phase === 'unreachable') return { tone: 'bad', text: 'API unreachable' };
  return state.data.status === 'ok' ? { tone: 'ok', text: 'All systems operational' } : { tone: 'bad', text: 'Degraded' };
}

const iconClass = 'h-4 w-4 text-ivory-dim';

export function StatusPanel() {
  const { state, checking, refresh } = useHealth();
  const overall = summary(state);
  const data = state.phase === 'ready' ? state.data : undefined;
  const db = data?.checks.database;

  return (
    <section className="card p-5 sm:p-6" aria-labelledby="status-heading">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="status-heading" className="section-title">
            System status
          </h2>
          <p className="mt-2 flex items-center gap-2 text-base font-medium text-ivory" role="status" aria-live="polite">
            <Dot tone={overall.tone} />
            {overall.text}
          </p>
        </div>
        <button
          type="button"
          className="icon-btn -mr-2 -mt-2 shrink-0 disabled:opacity-50"
          onClick={() => void refresh()}
          disabled={checking}
          aria-label="Refresh system status"
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
        </button>
      </div>

      <dl className="mt-4 divide-y divide-white/[0.06] border-t border-white/[0.06] text-sm">
        <Row
          icon={<Server className={iconClass} aria-hidden="true" />}
          label="API"
          tone={state.phase === 'loading' ? 'pending' : state.phase === 'ready' ? 'ok' : 'bad'}
          value={state.phase === 'loading' ? '—' : state.phase === 'ready' ? 'Online' : 'Unreachable'}
        />
        <Row
          icon={<Database className={iconClass} aria-hidden="true" />}
          label="Database"
          tone={!db ? 'pending' : db.status === 'up' ? 'ok' : 'bad'}
          value={!db ? '—' : db.status === 'up' ? `Connected · ${db.latencyMs} ms` : 'Unavailable'}
        />
        <Row icon={<Activity className={iconClass} aria-hidden="true" />} label="Version" value={data ? `${data.version} · ${data.environment}` : '—'} />
        <Row icon={<Timer className={iconClass} aria-hidden="true" />} label="API uptime" value={data ? formatDuration(data.uptimeSeconds) : '—'} />
      </dl>

      <p className="mt-3 text-xs text-ivory-dim">
        {state.phase === 'loading'
          ? 'Contacting the API…'
          : state.phase === 'unreachable'
            ? `${state.message} Last checked ${formatTime(state.checkedAt)}.`
            : `Last checked ${formatTime(state.checkedAt)} · refreshes every 30 s`}
      </p>
    </section>
  );
}
