import { Link } from 'react-router-dom';
import { ArrowUpRight, Check } from 'lucide-react';
import { modules } from '../modules';
import { PageHeader } from '../components/PageHeader';
import { StatusPanel } from '../components/StatusPanel';
import { useDocumentTitle } from '../lib/useDocumentTitle';

const FOUNDATION = [
  'One API and one PostgreSQL database shared by the website and this dashboard',
  'Versioned database migrations and a nightly backup job for the server',
  'Health monitoring and structured logs with a request ID on every call',
  'Website consultation requests keep arriving exactly as before',
];

export default function Dashboard() {
  useDocumentTitle('Dashboard');
  const roadmap = modules.filter((m) => m.path).sort((a, b) => a.milestone - b.milestone || a.number - b.number);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Overview" title="Growth Engine">
        Velluto Interiors' business platform: leads, customers, estimates, projects and payments in one place.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="card relative overflow-hidden p-5 sm:p-7 lg:col-span-2" aria-labelledby="foundation-heading">
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-600/10 blur-3xl" aria-hidden="true" />
          <span className="badge-teal">Milestone 1 · Foundation</span>
          <h2 id="foundation-heading" className="mt-4 font-display text-[1.75rem] font-light leading-tight text-ivory">
            The platform foundation is in place
          </h2>
          <p className="mt-2 max-w-xl text-ivory-muted">
            Business modules arrive one milestone at a time. Each module below shows when it is planned. Staff sign-in comes first, in Milestone 2.
          </p>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {FOUNDATION.map((item) => (
              <li key={item} className="flex gap-3 text-sm text-ivory-muted">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </section>

        <StatusPanel />
      </div>

      <section className="mt-10" aria-labelledby="modules-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <h2 id="modules-heading" className="section-title">
            Modules
          </h2>
          <p className="text-xs text-ivory-dim">In planned order of delivery</p>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {roadmap.map(({ id, path, label, summary, milestone, icon: Icon }) => (
            <li key={id}>
              <Link
                to={`/${path}`}
                className="card group flex h-full flex-col p-5 transition-colors hover:border-gold/30 hover:bg-onyx-700/60"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="icon-tile">
                    <Icon className="h-5 w-5" strokeWidth={1.6} aria-hidden="true" />
                  </span>
                  <ArrowUpRight className="h-4 w-4 text-ivory-dim transition-colors group-hover:text-gold" aria-hidden="true" />
                </div>
                <h3 className="mt-4 font-medium text-ivory">{label}</h3>
                <p className="mt-1 flex-1 text-sm text-ivory-muted">{summary}</p>
                <span className="badge-neutral mt-4 self-start">Milestone {milestone}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
