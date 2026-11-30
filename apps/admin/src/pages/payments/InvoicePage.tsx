import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, Eye, Send, Trash } from 'lucide-react';
import {
  INVOICE_KIND_LABELS,
  PAYMENT_METHOD_LABELS,
  customerNumber,
  formatSignedUsd,
  formatUsd,
  invoiceNumber,
  projectNumber,
  receiptNumber,
  type InvoiceDetail,
} from '@velluto/shared';
import { useAuth } from '../../auth/AuthProvider';
import { apiGet, apiPost, apiPut } from '../../lib/api';
import { useApiData } from '../../lib/useApiData';
import { useDocumentTitle } from '../../lib/useDocumentTitle';
import { describeInvoiceEvent, InvoiceStateBadge } from '../../components/invoices';
import { day, parseSignedMoney, signedCentsToInput, useAction } from '../../components/projects';
import { isoDay } from '../../components/pipeline';
import { Card, Timeline } from '../../components/record';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Alert, Dialog, Field, Spinner, formatDateTime } from '../../components/ui';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

export default function InvoicePage() {
  const { id } = useParams();
  const { can } = useAuth();
  const { data, setData, error } = useApiData<InvoiceDetail>(`/api/invoices/${id}`);
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [dialog, setDialog] = useState<'issue' | 'void' | 'unapply' | null>(null);
  const [unapply, setUnapply] = useState<{ paymentId: string; allocationId: string } | null>(null);
  useDocumentTitle(data ? (data.number ? invoiceNumber(data.number) : 'Draft invoice') : 'Invoice');
  if (!data) return <div className="mx-auto max-w-6xl">{error ? <Alert tone="error">{error}</Alert> : <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading invoice…</p>}</div>;

  const inv = data;
  const write = can('invoices:write');
  const pdf = (download: boolean) => `${API_BASE}/api/invoices/${inv.id}/pdf${download ? '?download=1' : ''}`;
  const done = (next: InvoiceDetail, text: string) => {
    setData(next);
    setDialog(null);
    setMessage({ tone: 'success', text });
  };

  return (
    <div className="mx-auto max-w-6xl">
      <Link to="/payments/invoices" className="btn-ghost -ml-3 mb-2">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All invoices
      </Link>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="page-title">{inv.number ? invoiceNumber(inv.number) : 'Draft invoice'}</h1>
            <span className="badge-neutral">{INVOICE_KIND_LABELS[inv.kind]}</span>
            <InvoiceStateBadge state={inv.balance.state} daysOverdue={inv.balance.daysOverdue} />
          </div>
          <p className="mt-2 text-sm text-ivory-muted">
            {can('customers:read') ? (
              <Link to={`/customers/${inv.customer.id}`} className="text-gold-light hover:underline">
                {customerNumber(inv.customer.number)} {inv.customer.name}
              </Link>
            ) : (
              inv.customer.name
            )}
            {' · '}
            <Link to={`/projects/${inv.project.id}?tab=payments`} className="text-gold-light hover:underline">
              {projectNumber(inv.project.number)} {inv.project.title}
            </Link>
            {inv.issueDate && ` · issued ${day(inv.issueDate)}, due ${day(inv.dueDate)}`}
          </p>
          {inv.voidedAt && <p className="mt-2 text-sm text-danger">Void since {formatDateTime(inv.voidedAt)}: {inv.voidReason}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={pdf(false)} target="_blank" rel="noopener" className="btn-secondary">
            <Eye className="h-4 w-4" aria-hidden="true" />
            {inv.status === 'draft' ? 'Preview PDF' : 'Open PDF'}
          </a>
          <a href={pdf(true)} className="btn-ghost">
            <Download className="h-4 w-4" aria-hidden="true" />
            Download
          </a>
          {write && inv.status !== 'void' && (
            <button type="button" className="btn-ghost" onClick={() => setDialog('void')}>
              <Trash className="h-4 w-4" aria-hidden="true" />
              {inv.status === 'draft' ? 'Discard draft' : 'Void'}
            </button>
          )}
        </div>
      </header>
      {message && (
        <div className="mb-4">
          <Alert tone={message.tone}>{message.text}</Alert>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          {inv.status === 'draft' && write ? (
            <DraftEditor inv={inv} onSaved={(n) => done(n, 'Draft saved.')} onIssue={() => setDialog('issue')} />
          ) : (
            <section className="card p-5" aria-label="Invoice lines">
              <ul className="divide-y divide-white/[0.06] text-sm">
                {inv.lines.map((l) => (
                  <li key={l.id} className="flex justify-between gap-4 py-2.5">
                    <span className="text-ivory">{l.description}</span>
                    <span className="tabular">{formatSignedUsd(l.amountCents)}</span>
                  </li>
                ))}
              </ul>
              <dl className="mt-3 space-y-1 border-t border-white/[0.08] pt-3 text-sm">
                <div className="flex justify-between">
                  <dt className="text-ivory-muted">Invoice total</dt>
                  <dd className="tabular">{formatUsd(inv.totalCents)}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-ivory-muted">Payments applied</dt>
                  <dd className="tabular">{inv.balance.paidCents ? `−${formatUsd(inv.balance.paidCents)}` : formatUsd(0)}</dd>
                </div>
                <div className="flex items-baseline justify-between">
                  <dt className="text-ivory-muted">Balance due</dt>
                  <dd className="font-display text-2xl font-light tabular text-ivory">{formatUsd(inv.balance.balanceCents)}</dd>
                </div>
              </dl>
              {inv.notes && <p className="mt-3 whitespace-pre-line text-xs text-ivory-dim">{inv.notes}</p>}
            </section>
          )}
          {inv.status !== 'draft' && (
            <Card title="Payments applied">
              {inv.allocations.length === 0 && <p className="text-sm text-ivory-dim">No payments applied yet.</p>}
              <ul className="space-y-2 text-sm">
                {inv.allocations.map((a) => (
                  <li key={a.id} className={`flex flex-wrap items-center justify-between gap-2 ${a.voidedAt ? 'opacity-60' : ''}`}>
                    <span className={a.voidedAt ? 'line-through' : ''}>
                      {receiptNumber(a.receiptNumber)} · {day(a.receivedOn)} · {PAYMENT_METHOD_LABELS[a.method]}
                      {a.voidedAt && <span className="block text-xs text-ivory-dim no-underline">Removed: {a.voidReason}</span>}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular">{formatUsd(a.amountCents)}</span>
                      {can('payments:write') && !a.voidedAt && inv.status === 'issued' && (
                        <button
                          type="button"
                          className="btn-ghost px-2 py-1 text-xs"
                          onClick={() => {
                            setUnapply({ paymentId: a.paymentId, allocationId: a.id });
                            setDialog('unapply');
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
        <aside className="space-y-6">
          <section className="card p-5" aria-label="Contract">
            <h2 className="section-title mb-3">Contract</h2>
            <dl className="space-y-1.5 text-sm">
              {(
                [
                  ['Original contract', formatUsd(inv.contract.originalContractCents)],
                  ['Approved change orders', formatSignedUsd(inv.contract.approvedChangeOrdersCents)],
                  ['Revised contract', formatUsd(inv.contract.revisedContractCents)],
                  ['Invoiced to date', formatUsd(inv.contract.invoicedCents)],
                  ['Not yet invoiced', formatSignedUsd(inv.contract.notInvoicedCents)],
                  ['Paid to date', formatUsd(inv.contract.paidCents)],
                  ['Remaining on the contract', formatSignedUsd(inv.contract.outstandingCents)],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-ivory-muted">{k}</dt>
                  <dd className="tabular">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-ivory-dim">Amounts include sales tax as accepted (contract tax {formatUsd(inv.contract.contractTaxCents)}).</p>
          </section>
          {inv.billTo && (
            <Card title="Bill to">
              <p className="text-sm text-ivory">{inv.billTo.companyName ?? inv.billTo.name}</p>
              <p className="text-xs text-ivory-muted">{[inv.billTo.address, inv.billTo.email, inv.billTo.phone].filter(Boolean).join(' · ')}</p>
              {inv.status === 'draft' && <p className="mt-2 text-xs text-ivory-dim">Taken from the customer record when the invoice is issued.</p>}
            </Card>
          )}
          <Card title="Trail">
            <Timeline items={inv.events.map(describeInvoiceEvent)} />
          </Card>
        </aside>
      </div>

      {dialog === 'issue' && <IssueDialog inv={inv} onClose={() => setDialog(null)} onIssued={(n) => done(n, `Issued as ${invoiceNumber(n.number)}.${n.balance.paidCents ? ` ${formatUsd(n.balance.paidCents)} of credit already received was applied.` : ''}`)} />}
      {dialog === 'void' && (
        <ReasonDialog
          title={inv.status === 'draft' ? 'Discard draft' : `Void ${invoiceNumber(inv.number)}`}
          label={inv.status === 'draft' ? 'Why is the draft not needed?' : 'Why is the invoice void?'}
          action={inv.status === 'draft' ? 'Discard draft' : 'Void invoice'}
          danger
          note={inv.status === 'draft' ? 'The draft stays on record without a number.' : 'It keeps its number and stays on record. Payments applied to it become credit again, ready for a corrected invoice.'}
          onClose={() => setDialog(null)}
          onSubmit={(reason) => apiPost<InvoiceDetail>(`/api/invoices/${inv.id}/void`, { reason }).then((n) => done(n, inv.status === 'draft' ? 'Draft discarded.' : 'Invoice voided.'))}
        />
      )}
      {dialog === 'unapply' && unapply && (
        <ReasonDialog
          title="Remove payment from this invoice"
          label="Why?"
          action="Remove payment"
          note="The payment stays recorded; the amount becomes credit that can be applied to another invoice."
          onClose={() => setDialog(null)}
          onSubmit={(reason) =>
            apiPost(`/api/payments/${unapply.paymentId}/allocations/${unapply.allocationId}/void`, { reason }).then(async () => {
              done(await apiGet<InvoiceDetail>(`/api/invoices/${inv.id}`), 'Payment removed from the invoice.');
            })
          }
        />
      )}
    </div>
  );
}

type Row = { paymentItemId: string; on: boolean; description: string; amount: string };

function DraftEditor({ inv, onSaved, onIssue }: { inv: InvoiceDetail; onSaved: (n: InvoiceDetail) => void; onIssue: () => void }) {
  // Every billing item with something left to invoice, plus those already on this draft.
  const candidates = inv.billable.filter((b) => b.remainingCents !== 0 || inv.lines.some((l) => l.paymentItemId === b.paymentItemId));
  const [rows, setRows] = useState<Row[]>(() =>
    candidates.map((b) => {
      const line = inv.lines.find((l) => l.paymentItemId === b.paymentItemId);
      return { paymentItemId: b.paymentItemId, on: !!line, description: line?.description ?? b.label, amount: signedCentsToInput(line?.amountCents ?? b.remainingCents) };
    }),
  );
  const [dueDate, setDueDate] = useState(inv.dueDate ?? '');
  const [notes, setNotes] = useState(inv.notes ?? '');
  const action = useAction();
  const chosen = rows.filter((r) => r.on);
  const parsed = chosen.map((r) => ({ ...r, cents: parseSignedMoney(r.amount) }));
  const total = parsed.reduce((a, r) => a + (r.cents ?? 0), 0);
  const bad = parsed.some((r) => r.cents === undefined || r.cents === null || r.cents === 0);
  const body = () => ({ lines: parsed.map((r) => ({ paymentItemId: r.paymentItemId, description: r.description, amountCents: r.cents })), dueDate: dueDate || null, notes });
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <section className="card space-y-4 p-5" aria-label="Invoice editor">
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <fieldset className="space-y-2">
        <legend className="label">Bill from the project's billing schedule</legend>
        {rows.map((r, i) => {
          const b = candidates[i]!;
          return (
            <div key={r.paymentItemId} className="grid gap-2 rounded-lg border border-white/[0.07] p-3 sm:grid-cols-[auto_1fr_9rem] sm:items-end" role="group" aria-label={b.label}>
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={r.on} onChange={(e) => set(i, { on: e.target.checked })} aria-label={`Bill ${b.label}`} />
              </label>
              <div>
                <Field label="Description" value={r.description} onChange={(e) => set(i, { description: e.target.value })} disabled={!r.on} />
                <p className="mt-1 text-xs text-ivory-dim">
                  {formatSignedUsd(b.amountCents)} scheduled · {formatSignedUsd(b.invoicedCents)} invoiced · {formatSignedUsd(b.remainingCents)} left
                </p>
              </div>
              <Field label="Amount" inputMode="decimal" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} disabled={!r.on} />
            </div>
          );
        })}
        {rows.length === 0 && <p className="text-sm text-ivory-dim">Everything on the billing schedule is invoiced.</p>}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} hint="Empty: from the billing settings when issued" />
      </div>
      <div>
        <label htmlFor="invoice-notes" className="label">
          Notes on the invoice
        </label>
        <textarea id="invoice-notes" className="input min-h-[3.5rem]" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
      </div>
      <div className="flex items-baseline justify-between border-t border-white/[0.08] pt-3">
        <span className="text-ivory-muted">Invoice total</span>
        <span className="font-display text-2xl font-light tabular text-ivory">{formatSignedUsd(total)}</span>
      </div>
      {inv.problems.length > 0 && (
        <ul className="space-y-0.5 text-xs text-danger" aria-label="Before issuing">
          {inv.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" disabled={action.busy || bad || !chosen.length} onClick={() => void action.run(async () => onSaved(await apiPut<InvoiceDetail>(`/api/invoices/${inv.id}`, body())))}>
          {action.busy && <Spinner />}
          Save draft
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={action.busy || bad || !chosen.length || total < 0}
          onClick={() =>
            void action.run(async () => {
              onSaved(await apiPut<InvoiceDetail>(`/api/invoices/${inv.id}`, body()));
              onIssue();
            })
          }
        >
          <Send className="h-4 w-4" aria-hidden="true" />
          Save and issue…
        </button>
      </div>
      <p className="text-xs text-ivory-dim">Issuing gives the invoice the next number and freezes it. Credit the customer already paid on this project is applied to it.</p>
    </section>
  );
}

function IssueDialog({ inv, onClose, onIssued }: { inv: InvoiceDetail; onClose: () => void; onIssued: (n: InvoiceDetail) => void }) {
  const [issueDate, setIssueDate] = useState(isoDay(new Date()));
  const [dueDate, setDueDate] = useState(inv.dueDate ?? '');
  const action = useAction();
  return (
    <Dialog
      title="Issue invoice"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={action.busy}
            onClick={() => void action.run(async () => onIssued(await apiPost<InvoiceDetail>(`/api/invoices/${inv.id}/issue`, { issueDate, ...(dueDate ? { dueDate } : {}) })))}
          >
            {action.busy && <Spinner />}
            Issue {formatUsd(inv.totalCents)}
          </button>
        </>
      }
    >
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <p className="text-sm text-ivory-muted">The invoice gets the next number and can't be changed afterwards; a mistake is corrected by voiding it and issuing a new one.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Issue date" type="date" max={isoDay(new Date())} value={issueDate} onChange={(e) => setIssueDate(e.target.value)} error={action.error?.fields.issueDate} />
        <Field label="Due date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} hint="Empty: from the billing settings" error={action.error?.fields.dueDate} />
      </div>
    </Dialog>
  );
}
