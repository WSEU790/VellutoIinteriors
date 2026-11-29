import type { ReactNode } from 'react';

export function PageHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-8">
      <p className="eyebrow">{eyebrow}</p>
      <h1 className="page-title mt-2">{title}</h1>
      {children && <div className="mt-3 max-w-2xl text-ivory-muted">{children}</div>}
    </header>
  );
}
