import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, Outlet, useSearchParams } from 'react-router-dom';
import { Download, Eye, Search } from 'lucide-react';
import {
  AGING_BUCKET_LABELS,
  AGING_BUCKETS,
  INVOICE_KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  customerNumber,
  formatSignedUsd,
  formatUsd,
  invoiceNumber,
  projectNumber,
  receiptNumber,
  type BillingSettings,
  type CustomerListResponse,
  type CustomerStatement,
  type InvoiceListResponse,
  type PaymentListItem,
  type PaymentListResponse,
  type ReceivablesSummary,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { apiGet, apiPost, apiPut } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { PageHeader } from '../../components/PageHeader';
import { TabNav } from '../../components/TabNav';
import { InvoiceStateBadge } from '../../components/invoices';
import { day, useAction } from '../../components/projects';
import { Alert, Field, SelectField, Spinner } from '../../components/ui';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export function PaymentsLayout() {
  const { can } = useAuth();
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader eyebrow="Operations" title="Payments & Deposits">
        Invoices from each project's billing schedule, payments applied to them, receipts and customer statements.
      </PageHeader>
      <TabNav
        label="Payments"
        tabs={[
          { to: '/payments', label: 'Receivables', end: true },
          { to: '/payments/invoices', label: 'Invoices' },
          { to: '/payments/received', label: 'Payments' },
          { to: '/payments/statements', label: 'Statements' },
          ...(can('invoices:write') ? [{ to: '/payments/settings', label: 'Billing settings' }] : []),
        ]}
      />
      <Outlet />
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: 'danger' }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-ivory-dim">{label}</p>
      <p className={`mt-1 font-display text-2xl font-light tabular ${tone === 'danger' ? 'text-danger' : 'text-ivory'}`}>{value}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Receivables
// ---------------------------------------------------------------------------

export function ReceivablesPage() {
  useDocumentTitle('Receivables');
  const { data, error } = useApiData<ReceivablesSummary>('/api/invoices/summary');
  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data) return <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading receivables…</p>;
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-4">
        <Figure label={`Receivable (${data.openInvoices} open invoice${data.openInvoices === 1 ? '' : 's'})`} value={formatUsd(data.receivableCents)} />
        <Figure label={`Overdue (${data.overdueInvoices})`} value={formatUsd(data.overdueCents)} tone={data.overdueCents ? 'danger' : undefined} />
        <Figure label="Credit not yet applied" value={formatUsd(data.unallocatedCreditCents)} />
        <Figure label="Contracts not yet invoiced" value={formatUsd(data.notInvoicedCents)} />
      </div>
      <section className="card p-5" aria-label="Aging">
        <h2 className="section-title mb-3">By age</h2>
        <dl className="grid gap-3 sm:grid-cols-5">
          {AGING_BUCKETS.map((b) => (
            <div key={b}>
              <dt className="text-xs text-ivory-dim">{AGING_BUCKET_LABELS[b]}</dt>
              <dd className={`tabular ${b !== 'current' && data.aging[b] ? 'text-danger' : 'text-ivory'}`}>{formatUsd(data.aging[b])}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="card overflow-x-auto" aria-label="Customers with balances">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="text-left text-xs text-ivory-dim">
            <tr className="border-b border-white/[0.07]">
              <th className="px-4 py-3 font-normal">Customer</th>
              <th className="px-4 py-3 text-right font-normal">Receivable</th>
              <th className="px-4 py-3 text-right font-normal">Overdue</th>
              <th className="px-4 py-3 font-normal">Oldest due</th>
              <th className="px-4 py-3 font-normal" />
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {data.customers.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-ivory-muted">
                  Nothing is owed on issued invoices.
                </td>
              </tr>
            )}
            {data.customers.map((c) => (
              <tr key={c.customer.id}>
                <td className="px-4 py-3 text-ivory">
                  {customerNumber(c.customer.number)} {c.customer.name}
                </td>
                <td className="px-4 py-3 text-right tabular">{formatUsd(c.receivableCents)}</td>
                <td className={`px-4 py-3 text-right tabular ${c.overdueCents ? 'text-danger' : ''}`}>{formatUsd(c.overdueCents)}</td>
                <td className="px-4 py-3 text-ivory-muted">{day(c.oldestDueDate)}</td>
                <td className="px-4 py-3 text-right">
                  <Link to={`/payments/statements?customer=${c.customer.id}`} className="text-gold-light hover:underline">
                    Statement
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

const TABS = ['all', 'draft', 'open', 'overdue', 'paid', 'void'] as const;
const TAB_LABEL: Record<(typeof TABS)[number], string> = { all: 'All', draft: 'Drafts', open: 'Open', overdue: 'Overdue', paid: 'Paid', void: 'Void' };

export function InvoicesListPage() {
  useDocumentTitle('Invoices');
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const status = (params.get('status') ?? 'all') as (typeof TABS)[number];
  useEffect(() => {
    const t = window.setTimeout(() => {
      const next = new URLSearchParams(params);
      if (search.trim()) next.set('q', search.trim());
      else next.delete('q');
      if (next.toString() !== params.toString()) setParams(next, { replace: true });
    }, 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const path = useMemo(() => {
    const q = new URLSearchParams({ status, limit: '100' });
    if (params.get('q')) q.set('q', params.get('q')!);
    return `/api/invoices?${q.toString()}`;
  }, [status, params]);
  const { data, error, loading } = useApiData<InvoiceListResponse>(path);
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-1 rounded-lg border border-white/[0.07] bg-onyx-800 p-1" role="group" aria-label="Invoice status">
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            aria-pressed={status === t}
            onClick={() => {
              const next = new URLSearchParams(params);
              if (t === 'all') next.delete('status');
              else next.set('status', t);
              setParams(next, { replace: true });
            }}
            className={`rounded-md px-3 py-1.5 text-sm ${status === t ? 'bg-gold/15 text-gold-light' : 'text-ivory-muted hover:text-ivory'}`}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>
      <label className="relative mb-4 block">
        <span className="sr-only">Search invoices</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ivory-dim" aria-hidden="true" />
        <input type="search" className="input pl-9" placeholder="Search customer, project, INV-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </label>
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <ul className={`card divide-y divide-white/[0.06] ${loading ? 'opacity-60' : ''}`} aria-label="Invoices">
          {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No invoices here. Create one from a project's Payments tab.</li>}
          {data.items.map((i) => (
            <li key={i.id}>
              <Link to={`/payments/invoices/${i.id}`} className="grid gap-1.5 px-5 py-4 transition-colors hover:bg-white/[0.025] md:grid-cols-[1.4fr_1fr_auto] md:items-center md:gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ivory">{invoiceNumber(i.number)}</span>
                    <span className="text-sm text-ivory-muted">{INVOICE_KIND_LABELS[i.kind]}</span>
                    <InvoiceStateBadge state={i.balance.state} daysOverdue={i.balance.daysOverdue} />
                  </div>
                  <p className="mt-0.5 truncate text-sm text-ivory-muted">
                    {customerNumber(i.customer.number)} {i.customer.name} · {projectNumber(i.project.number)} {i.project.title}
                  </p>
                </div>
                <div className="text-sm text-ivory-muted">{i.issueDate ? `Issued ${day(i.issueDate)} · due ${day(i.dueDate)}` : 'Not issued'}</div>
                <div className="text-right text-sm md:min-w-[9rem]">
                  <span className="tabular text-ivory">{formatUsd(i.totalCents)}</span>
                  {i.status === 'issued' && <span className="block text-xs text-ivory-dim">{i.balance.balanceCents > 0 ? `${formatUsd(i.balance.balanceCents)} due` : 'Paid'}</span>}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Payments received
// ---------------------------------------------------------------------------

export function PaymentsListPage() {
  useDocumentTitle('Payments');
  const { can } = useAuth();
  const [onlyCredit, setOnlyCredit] = useState(false);
  const { data, error, reload } = useApiData<PaymentListResponse>(`/api/payments?limit=100${onlyCredit ? '&unallocated=true' : ''}`);
  const [applying, setApplying] = useState<PaymentListItem | null>(null);
  return (
    <div>
      <label className="mb-4 flex items-center gap-2 text-sm text-ivory-muted">
        <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={onlyCredit} onChange={(e) => setOnlyCredit(e.target.checked)} />
        Only payments with credit not yet applied
      </label>
      {error && <Alert tone="error">{error}</Alert>}
      {data && (
        <ul className="card divide-y divide-white/[0.06]" aria-label="Payments">
          {data.items.length === 0 && <li className="px-5 py-10 text-center text-ivory-muted">No payments here.</li>}
          {data.items.map((p) => (
            <li key={p.id} className={`flex flex-wrap items-start justify-between gap-3 px-5 py-4 text-sm ${p.voidedAt ? 'opacity-60' : ''}`}>
              <div className="min-w-0">
                <p className={p.voidedAt ? 'text-ivory-muted line-through' : 'text-ivory'}>
                  {receiptNumber(p.receiptNumber)} · {formatUsd(p.amountCents)} · {PAYMENT_METHOD_LABELS[p.method]}
                  {p.reference ? ` · ${p.reference}` : ''}
                </p>
                <p className="text-xs text-ivory-dim">
                  {day(p.receivedOn)} · {p.customer.name} ·{' '}
                  <Link to={`/projects/${p.project.id}?tab=payments`} className="text-gold-light hover:underline">
                    {projectNumber(p.project.number)}
                  </Link>
                </p>
                <p className="text-xs text-ivory-muted">
                  {p.allocations.length ? `Applied to ${p.allocations.map((a) => `${invoiceNumber(a.invoiceNumber)} (${formatUsd(a.amountCents)})`).join(', ')}` : 'Not applied to an invoice'}
                  {p.unallocatedCents > 0 && <span className="text-gold-light"> · {formatUsd(p.unallocatedCents)} credit</span>}
                </p>
                {p.voidedAt && <p className="text-xs text-danger">Void: {p.voidReason}</p>}
              </div>
              <div className="flex gap-2">
                {can('payments:write') && p.unallocatedCents > 0 && (
                  <button type="button" className="btn-secondary px-3 py-1.5 text-sm" onClick={() => setApplying(p)}>
                    Apply credit
                  </button>
                )}
                <a href={`${API_BASE}/api/payments/${p.id}/receipt`} target="_blank" rel="noopener" className="btn-ghost px-3 py-1.5 text-sm">
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  Receipt
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
      {applying && (
        <ApplyCredit
          payment={applying}
          onDone={() => {
            setApplying(null);
            void reload();
          }}
        />
      )}
    </div>
  );
}

function ApplyCredit({ payment, onDone }: { payment: PaymentListItem; onDone: () => void }) {
  const open = useApiData<InvoiceListResponse>(`/api/invoices?status=open&project=${payment.project.id}`).data?.items ?? [];
  const [invoiceId, setInvoiceId] = useState('');
  const action = useAction();
  return (
    <form
      className="card mt-4 space-y-3 p-5"
      aria-label="Apply credit"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(() => apiPost(`/api/payments/${payment.id}/allocations`, { invoiceId })).then((ok) => ok && onDone());
      }}
    >
      <h2 className="section-title">
        Apply {formatUsd(payment.unallocatedCents)} from {receiptNumber(payment.receiptNumber)}
      </h2>
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      {open.length === 0 ? (
        <p className="text-sm text-ivory-muted">{projectNumber(payment.project.number)} has no open invoice. The credit is applied automatically to its next invoice when it is issued.</p>
      ) : (
        <SelectField
          label="Invoice"
          value={invoiceId}
          onChange={setInvoiceId}
          options={[{ value: '', label: 'Choose…' }, ...open.map((i) => ({ value: i.id, label: `${invoiceNumber(i.number)} · ${formatUsd(i.balance.balanceCents)} due` }))]}
        />
      )}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={action.busy || !invoiceId}>
          {action.busy && <Spinner />}
          Apply
        </button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

export function StatementsPage() {
  useDocumentTitle('Statements');
  const [params, setParams] = useSearchParams();
  const customer = params.get('customer');
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<CustomerListResponse['items']>([]);
  const [period, setPeriod] = useState({ from: params.get('from') ?? '', to: params.get('to') ?? '' });
  useEffect(() => {
    if (search.trim().length < 2) return setResults([]);
    const t = window.setTimeout(() => {
      void apiGet<CustomerListResponse>(`/api/customers?q=${encodeURIComponent(search.trim())}&limit=8`).then((r) => setResults(r.items)).catch(() => setResults([]));
    }, 250);
    return () => window.clearTimeout(t);
  }, [search]);
  const query = new URLSearchParams();
  if (params.get('from')) query.set('from', params.get('from')!);
  if (params.get('to')) query.set('to', params.get('to')!);
  const { data, error, loading } = useApiData<CustomerStatement>(customer ? `/api/customers/${customer}/statement${query.size ? `?${query}` : ''}` : null);
  const choose = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('customer', id);
    setParams(next, { replace: true });
    setSearch('');
  };
  const apply = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams(params);
    for (const k of ['from', 'to'] as const) {
      if (period[k]) next.set(k, period[k]);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };
  const pdf = (download: boolean) => `${API_BASE}/api/customers/${customer}/statement/pdf?${new URLSearchParams({ ...(data ? { from: data.from, to: data.to } : {}), ...(download ? { download: '1' } : {}) })}`;
  return (
    <div className="space-y-5">
      <div className="card space-y-3 p-5">
        <label className="relative block">
          <span className="label">Customer</span>
          <Search className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 text-ivory-dim" aria-hidden="true" />
          <input type="search" className="input pl-9" placeholder="Search by name, email or C-number…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {results.length > 0 && (
          <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.07]" aria-label="Matching customers">
            {results.map((c) => (
              <li key={c.id}>
                <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-white/[0.03]" onClick={() => choose(c.id)}>
                  {customerNumber(c.number)} {c.name}
                  {c.email ? <span className="text-ivory-dim"> · {c.email}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={apply} aria-label="Statement period">
          <Field label="From" type="date" value={period.from} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} hint="Empty: the last 90 days" />
          <Field label="To" type="date" value={period.to} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} hint="Empty: today" />
          <button type="submit" className="btn-secondary" disabled={!customer}>
            Show period
          </button>
        </form>
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      {customer && !data && loading && <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading statement…</p>}
      {data && <StatementView s={data} pdfUrl={pdf} />}
    </div>
  );
}

function StatementView({ s, pdfUrl }: { s: CustomerStatement; pdfUrl: (download: boolean) => string }) {
  return (
    <section className="space-y-4" aria-label="Statement">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-2xl font-light text-ivory">
          {s.customer.name} · {day(s.from)} to {day(s.to)}
        </h2>
        <div className="flex gap-2">
          <a href={pdfUrl(false)} target="_blank" rel="noopener" className="btn-secondary px-3 py-1.5 text-sm">
            <Eye className="h-4 w-4" aria-hidden="true" />
            Open PDF
          </a>
          <a href={pdfUrl(true)} className="btn-ghost px-3 py-1.5 text-sm">
            <Download className="h-4 w-4" aria-hidden="true" />
            Download
          </a>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        <Figure label={`Balance on ${day(s.from)}`} value={formatSignedUsd(s.openingBalanceCents)} />
        <Figure label="Invoiced" value={formatUsd(s.invoicedCents)} />
        <Figure label="Paid" value={formatUsd(s.paidCents)} />
        <Figure label={s.closingBalanceCents < 0 ? 'Credit balance' : 'Balance due'} value={formatUsd(Math.abs(s.closingBalanceCents))} />
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[40rem] text-sm" aria-label="Statement activity">
          <thead className="text-left text-xs text-ivory-dim">
            <tr className="border-b border-white/[0.07]">
              <th className="px-4 py-3 font-normal">Date</th>
              <th className="px-4 py-3 font-normal">Reference</th>
              <th className="px-4 py-3 font-normal">Description</th>
              <th className="px-4 py-3 text-right font-normal">Amount</th>
              <th className="px-4 py-3 text-right font-normal">Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            <tr>
              <td className="px-4 py-2.5 text-ivory-muted">{day(s.from)}</td>
              <td className="px-4 py-2.5" />
              <td className="px-4 py-2.5 text-ivory-muted">Opening balance</td>
              <td className="px-4 py-2.5" />
              <td className="px-4 py-2.5 text-right tabular">{formatSignedUsd(s.openingBalanceCents)}</td>
            </tr>
            {s.entries.map((e) => (
              <tr key={`${e.type}-${e.id}`}>
                <td className="px-4 py-2.5 text-ivory-muted">{day(e.date)}</td>
                <td className="px-4 py-2.5">{e.type === 'invoice' ? <Link to={`/payments/invoices/${e.id}`} className="text-gold-light hover:underline">{e.reference}</Link> : e.reference}</td>
                <td className="px-4 py-2.5 text-ivory-muted">{e.description}</td>
                <td className="px-4 py-2.5 text-right tabular">{formatSignedUsd(e.amountCents)}</td>
                <td className="px-4 py-2.5 text-right tabular">{formatSignedUsd(e.balanceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card p-5" aria-label="Open invoices">
          <h3 className="section-title mb-3">Open invoices</h3>
          {s.openInvoices.length === 0 ? (
            <p className="text-sm text-ivory-dim">No open invoices.</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {s.openInvoices.map((i) => (
                <li key={i.id} className="flex justify-between gap-3">
                  <span className="text-ivory">
                    {invoiceNumber(i.number)} <span className="text-ivory-dim">due {day(i.dueDate)}{i.daysOverdue ? `, ${i.daysOverdue} days late` : ''}</span>
                  </span>
                  <span className="tabular">{formatUsd(i.balanceCents)}</span>
                </li>
              ))}
            </ul>
          )}
          {s.unallocatedCreditCents > 0 && <p className="mt-3 text-xs text-gold-light">{formatUsd(s.unallocatedCreditCents)} received and not yet applied to an invoice.</p>}
        </div>
        <div className="card p-5">
          <h3 className="section-title mb-3">By age</h3>
          <dl className="space-y-1 text-sm">
            {AGING_BUCKETS.map((b) => (
              <div key={b} className="flex justify-between">
                <dt className="text-ivory-muted">{AGING_BUCKET_LABELS[b]}</dt>
                <dd className="tabular">{formatUsd(s.aging[b])}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Billing settings
// ---------------------------------------------------------------------------

export function BillingSettingsPage() {
  useDocumentTitle('Billing settings');
  const { data, setData, error } = useApiData<BillingSettings>('/api/billing/settings');
  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data) return <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading…</p>;
  return <SettingsForm settings={data} onSaved={setData} />;
}

function SettingsForm({ settings, onSaved }: { settings: BillingSettings; onSaved: (s: BillingSettings) => void }) {
  const [form, setForm] = useState({ days: settings.defaultDueDays === null ? '' : String(settings.defaultDueDays), invoiceNotes: settings.invoiceNotes ?? '', statementNotes: settings.statementNotes ?? '' });
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const days = form.days.trim() === '' ? null : Number(form.days);
  const daysOk = days === null || (Number.isInteger(days) && days >= 0 && days <= 365);
  return (
    <form
      className="card max-w-2xl space-y-4 p-5"
      aria-label="Billing settings"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        void action.run(async () => {
          onSaved(await apiPut<BillingSettings>('/api/billing/settings', { defaultDueDays: days, invoiceNotes: form.invoiceNotes, statementNotes: form.statementNotes }));
          setSaved(true);
        });
      }}
    >
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      {saved && <Alert tone="success">Billing settings saved.</Alert>}
      <Field
        label="Payment terms (days)"
        inputMode="numeric"
        value={form.days}
        onChange={(e) => setForm((f) => ({ ...f, days: e.target.value }))}
        hint="Days from the issue date to the due date on new invoices. Leave empty for due on receipt until the business confirms its terms."
        error={daysOk ? undefined : 'Use 0 to 365 days, or leave it empty.'}
      />
      <div>
        <label htmlFor="invoice-notes" className="label">
          Invoice notes
        </label>
        <textarea id="invoice-notes" className="input min-h-[4rem]" placeholder="For example, how to pay. Shown on new invoices." value={form.invoiceNotes} onChange={(e) => setForm((f) => ({ ...f, invoiceNotes: e.target.value }))} maxLength={2000} />
      </div>
      <div>
        <label htmlFor="statement-notes" className="label">
          Statement notes
        </label>
        <textarea id="statement-notes" className="input min-h-[4rem]" value={form.statementNotes} onChange={(e) => setForm((f) => ({ ...f, statementNotes: e.target.value }))} maxLength={2000} />
      </div>
      <button type="submit" className="btn-primary" disabled={action.busy || !daysOk}>
        {action.busy && <Spinner />}
        Save settings
      </button>
    </form>
  );
}
