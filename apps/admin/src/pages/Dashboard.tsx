import { Link } from 'react-router-dom';
import { ArrowUpRight, Check } from 'lucide-react';
import { modules } from '../modules';
import { PageHeader } from '../components/PageHeader';
import { StatusPanel } from '../components/StatusPanel';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { useAuth, useSession } from '../auth/AuthProvider';
import { LeadsCard } from '../components/LeadsCard';
import { PipelineCard } from '../components/PipelineCard';

const IN_PLACE = [
  'Staff sign-in with roles, invitation links and an audit log',
  'Lead inbox and marketing reports for owners, administrators and sales',
  'Customer records with properties, maintenance plans and one combined history',
  'A sales pipeline with configurable stages, forecasts and win/loss results',
  'Estimates with a price catalogue, revisions and branded PDF proposals',
  'Projects from accepted estimates: schedules, crews, change orders, payments and job costs',
  'Invoices, receipts and customer statements that reconcile with each project, with overdue tracking',
  'Versioned database migrations and a nightly backup job for the server',
  'Website consultation requests flow straight into the CRM',
];

function greeting(date = new Date()): string {
  const h = date.getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export default function Dashboard() {
  useDocumentTitle('Dashboard');
  const { user } = useSession();
  const { can } = useAuth();
  const roadmap = modules.filter((m) => m.path).sort((a, b) => a.milestone - b.milestone || a.number - b.number);

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Overview" title={`${greeting()}, ${user.fullName.split(' ')[0]}`}>
        Velluto Interiors' business platform: leads, customers, estimates, projects and payments in one place.
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-3">
        {can('leads:read') ? <LeadsCard /> : (
        <section className="card relative overflow-hidden p-5 sm:p-7 lg:col-span-2" aria-labelledby="foundation-heading">
          <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-600/10 blur-3xl" aria-hidden="true" />
          <span className="badge-teal">Milestones 1–8 complete</span>
          <h2 id="foundation-heading" className="mt-4 font-display text-[1.75rem] font-light leading-tight text-ivory">
            Your account is ready
          </h2>
          <p className="mt-2 max-w-xl text-ivory-muted">
            Business modules arrive one milestone at a time, and each one below shows when. Ask an owner if you need access to something you can't see.
          </p>
          <ul className="mt-6 grid gap-3 sm:grid-cols-2">
            {IN_PLACE.map((item) => (
              <li key={item} className="flex gap-3 text-sm text-ivory-muted">
                <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
                {item}
              </li>
            ))}
          </ul>
        </section>
        )}

        <StatusPanel />
        {can('pipeline:read') && <PipelineCard />}
      </div>

      <section className="mt-10" aria-labelledby="modules-heading">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <h2 id="modules-heading" className="section-title">
            Modules
          </h2>
          <p className="text-xs text-ivory-dim">In planned order of delivery</p>
        </div>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {roadmap.map(({ id, path, label, summary, milestone, status, icon: Icon }) => (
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
                {status === 'available' ? (
                  <span className="badge-teal mt-4 self-start">Available</span>
                ) : (
                  <span className="badge-neutral mt-4 self-start">Milestone {milestone}</span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
