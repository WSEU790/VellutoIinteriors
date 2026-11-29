import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import type { ModuleDef } from '../modules';
import { PageHeader } from '../components/PageHeader';
import { useDocumentTitle } from '../lib/useDocumentTitle';

/** Placeholder for a module that is planned but not yet built. */
export default function ModulePage({ module }: { module: ModuleDef }) {
  useDocumentTitle(module.label);
  const Icon = module.icon;

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader eyebrow={module.group} title={module.label} />

      <section className="card p-5 sm:p-8" aria-labelledby="module-plan-heading">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <span className="icon-tile h-12 w-12">
            <Icon className="h-6 w-6" strokeWidth={1.5} aria-hidden="true" />
          </span>
          <div>
            <span className="badge-teal">Planned · Milestone {module.milestone}</span>
            <p className="mt-3 text-lg text-ivory">{module.summary}</p>
          </div>
        </div>

        <h2 id="module-plan-heading" className="section-title mt-8">
          What this module will do
        </h2>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {module.capabilities.map((c) => (
            <li key={c} className="flex gap-3 text-sm text-ivory-muted">
              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-gold" aria-hidden="true" />
              {c}
            </li>
          ))}
        </ul>
      </section>

      <Link to="/" className="btn-ghost mt-6 -ml-3">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to dashboard
      </Link>
    </div>
  );
}
