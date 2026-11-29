import type { ReactNode } from 'react';
import { BrandMark } from '../../components/BrandMark';

/** Full-screen, branded frame for sign-in and set-password pages. */
export function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-onyx-950 px-4 py-12">
      <div className="pointer-events-none absolute -left-40 top-1/4 h-96 w-96 rounded-full bg-teal-600/10 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -right-40 bottom-0 h-96 w-96 rounded-full bg-gold/10 blur-3xl" aria-hidden="true" />
      <main className="relative w-full max-w-md">
        <div className="mb-8 flex justify-center">
          <BrandMark />
        </div>
        <div className="card p-6 sm:p-8">
          <h1 className="font-display text-[2rem] font-light leading-tight text-ivory">{title}</h1>
          {subtitle && <div className="mt-2 text-sm text-ivory-muted">{subtitle}</div>}
          <div className="mt-6">{children}</div>
        </div>
        <p className="mt-6 text-center text-xs text-ivory-dim">Velluto Interiors LLC · Staff access only</p>
      </main>
    </div>
  );
}
