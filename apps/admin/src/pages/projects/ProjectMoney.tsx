import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { InvoiceStateBadge } from '../../components/invoices';
import { Download, Eye, Plus, Send, Trash } from 'lucide-react';
import {
  APPROVAL_METHOD_LABELS,
  APPROVAL_METHODS,
  CHANGE_ORDER_BILLING,
  CHANGE_ORDER_BILLING_LABELS,
  COST_CATEGORIES,
  COST_CATEGORY_LABELS,
  LINE_KIND_LABELS,
  LINE_KINDS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  calculateChangeOrder,
  changeOrderNumber,
  changeOrderProblems,
  formatMargin,
  formatSignedUsd,
  formatUsd,
  invoiceNumber,
  receiptNumber,
  INVOICE_KIND_LABELS,
  type ApprovalMethod,
  type ChangeOrderBilling,
  type ChangeOrderContent,
  type ChangeOrderDetail,
  type CostCategory,
  type LineKind,
  type PaymentMethod,
  type ProjectDetailResponse,
  type ProjectReconciliation,
} from '@velluto/shared';
import { apiGet, apiPatch, apiPost, apiPut } from '../../lib/api';
import { centsToInput, parseMoney } from '../../lib/format';
import { bpToInput, parsePercent } from '../../components/estimates';
import { isoDay } from '../../components/pipeline';
import { Card, errorText } from '../../components/record';
import { ReasonDialog } from '../../components/ReasonDialog';
import { ChangeOrderStatusBadge, Money, PaymentStatusBadge, day, parseSignedMoney, signedCentsToInput, useAction } from '../../components/projects';
import { Alert, Dialog, Field, SelectField, Spinner, formatDateTime } from '../../components/ui';
import type { Act, TabProps } from './ProjectWork';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
const path = (data: ProjectDetailResponse, rest = '') => `/api/projects/${data.project.id}${rest}`;

// ---------------------------------------------------------------------------
// The contract, reconciled
// ---------------------------------------------------------------------------

export function ReconciliationPanel({ data, r }: { data: ProjectDetailResponse; r: ProjectReconciliation }) {
  const t = data.acceptedTotals!;
  const approved = data.changeOrders.filter((c) => c.status === 'approved');
  const Row = ({ label, value, strong = false, less = false }: { label: string; value: number; strong?: boolean; less?: boolean }) => (
    <div className={`flex justify-between gap-3 ${strong ? 'border-t border-white/[0.08] pt-2 text-ivory' : ''}`}>
      <dt className={strong ? '' : 'text-ivory-muted'}>{label}</dt>
      <dd className="tabular">{less ? (value ? `−${formatUsd(value)}` : formatUsd(0)) : <Money cents={value} />}</dd>
    </div>
  );
  return (
    <section className="card p-5" aria-label="Contract">
      <h2 className="section-title mb-3">Contract</h2>
      <dl className="space-y-1.5 text-sm">
        <Row label={`Accepted estimate E-${data.project.estimate.number}`} value={t.totalCents} />
        {t.discountCents > 0 && <p className="pl-3 text-xs text-ivory-dim">Subtotal {formatUsd(t.subtotalCents)}, discount {formatSignedUsd(-t.discountCents)}, tax {formatUsd(t.taxCents)}</p>}
        {approved.map((c) => (
          <Row key={c.id} label={`${changeOrderNumber(c.number)} ${c.title}`} value={c.totalCents} />
        ))}
        <Row label="Revised contract" value={r.revisedContractCents} strong />
        <Row label="Less payments received" value={r.paidCents} less />
        <Row label="Outstanding" value={r.outstandingCents} strong />
      </dl>
      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        {r.dueNowCents > 0 && <span className="badge-gold">{formatUsd(r.dueNowCents)} due now</span>}
        {r.overdueCents > 0 && <span className="badge-danger">{formatUsd(r.overdueCents)} overdue</span>}
        {r.reconciles ? (
          <span className="badge-teal">Billing schedule matches the contract</span>
        ) : (
          <span className="badge-danger">Billing schedule differs by {formatSignedUsd(r.revisedContractCents - r.scheduledCents)}</span>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Change orders
// ---------------------------------------------------------------------------

export function ChangeOrdersTab({ data, act, open, selected, onSelect }: TabProps & { selected: number | null; onSelect: (n: number | null) => void }) {
  const write = data.access.write;
  const action = useAction();
  return (
    <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
      <div className="space-y-3">
        <ul className="card divide-y divide-white/[0.06]" aria-label="Change orders">
          {data.changeOrders.length === 0 && <li className="px-4 py-6 text-sm text-ivory-muted">No change orders. Any change to the accepted scope or price is recorded here.</li>}
          {data.changeOrders.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                aria-current={selected === c.number ? 'true' : undefined}
                onClick={() => onSelect(c.number)}
                className={`w-full px-4 py-3 text-left text-sm transition-colors hover:bg-white/[0.025] ${selected === c.number ? 'bg-gold/[0.06]' : ''}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="text-ivory">
                    {changeOrderNumber(c.number)} {c.title}
                  </span>
                  <ChangeOrderStatusBadge status={c.status} />
                </span>
                <span className="mt-0.5 block text-xs text-ivory-dim">
                  <Money cents={c.totalCents} />
                  {c.scheduleImpactDays ? ` · ${c.scheduleImpactDays > 0 ? '+' : ''}${c.scheduleImpactDays} days` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {action.error && <Alert tone="error">{action.error.message}</Alert>}
        {write && open && (
          <button
            type="button"
            className="btn-primary w-full"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                const created = await apiPost<ChangeOrderDetail>(path(data, '/change-orders'), { title: 'Change order' });
                await act(() => apiGet(path(data)), `${changeOrderNumber(created.number)} started as a draft.`);
                onSelect(created.number);
              })
            }
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            New change order
          </button>
        )}
      </div>
      {selected ? <ChangeOrderPanel key={selected} data={data} act={act} number={selected} open={open} /> : <p className="text-sm text-ivory-muted">Choose a change order to see it.</p>}
    </div>
  );
}

type DraftLine = { key: string; kind: LineKind; name: string; description: string; quantity: string; unit: string; price: string; taxable: boolean };

function ChangeOrderPanel({ data, act, number, open }: { data: ProjectDetailResponse; act: Act; number: number; open: boolean }) {
  const [co, setCo] = useState<ChangeOrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'approve' | 'reject' | 'void' | null>(null);
  useEffect(() => {
    apiGet<ChangeOrderDetail>(path(data, `/change-orders/${number}`))
      .then(setCo)
      .catch((err) => setError(errorText(err)));
  }, [number]);
  if (error) return <Alert tone="error">{error}</Alert>;
  if (!co) return <p className="flex items-center gap-2 text-ivory-muted" role="status"><Spinner /> Loading change order…</p>;

  const write = data.access.write && open;
  const refresh = async (next: ChangeOrderDetail, text: string) => {
    setCo(next);
    await act(() => apiGet(path(data)), text);
  };
  const pdf = (download: boolean) => `${API_BASE}${path(data, `/change-orders/${number}/pdf`)}${download ? '?download=1' : ''}`;
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-2xl font-light text-ivory">
          {changeOrderNumber(co.number)} {co.content.title}
        </h2>
        <ChangeOrderStatusBadge status={co.status} />
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={pdf(false)} target="_blank" rel="noopener" className="btn-secondary px-3 py-1.5 text-sm">
          <Eye className="h-4 w-4" aria-hidden="true" />
          {co.status === 'draft' ? 'Preview PDF (saved draft)' : 'Open PDF'}
        </a>
        <a href={pdf(true)} className="btn-ghost px-3 py-1.5 text-sm">
          <Download className="h-4 w-4" aria-hidden="true" />
          Download
        </a>
        {write && co.status === 'sent' && (
          <>
            <button type="button" className="btn-primary px-3 py-1.5 text-sm" onClick={() => setDialog('approve')}>
              Record approval
            </button>
            <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setDialog('reject')}>
              Record rejection
            </button>
          </>
        )}
        {data.access.write && (co.status === 'draft' || co.status === 'sent') && (
          <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={() => setDialog('void')}>
            <Trash className="h-4 w-4" aria-hidden="true" />
            Void
          </button>
        )}
      </div>
      {co.approval && (
        <Alert tone={co.approval.decision === 'approved' ? 'success' : 'error'}>
          {co.approval.decision === 'approved'
            ? `Approved by ${co.approval.signerName} on ${formatDateTime(co.approval.decidedAt)} (${APPROVAL_METHOD_LABELS[co.approval.method!]}).`
            : `Rejected on ${formatDateTime(co.approval.decidedAt)}: ${co.approval.reason}`}{' '}
          Recorded by {co.approval.recordedBy.fullName}.{co.approval.note ? ` Note: ${co.approval.note}` : ''}
        </Alert>
      )}
      {co.status === 'void' && <Alert tone="info">Void: {co.voidReason}</Alert>}
      {co.status === 'sent' && <Alert tone="info">Sent {formatDateTime(co.sentAt)}{co.sentBy ? ` by ${co.sentBy.fullName}` : ''}. It is frozen while the customer decides.</Alert>}
      {co.status === 'draft' && write ? <ChangeOrderEditor co={co} data={data} onSaved={(c, text) => void refresh(c, text)} /> : <ChangeOrderView co={co} />}

      {dialog === 'approve' && <ApproveDialog co={co} data={data} defaultSigner={data.project.customer.name} onClose={() => setDialog(null)} onDone={(c) => void refresh(c, `${changeOrderNumber(c.number)} approved. The revised contract includes it.`).then(() => setDialog(null))} />}
      {dialog === 'reject' && (
        <ReasonDialog
          title={`Record rejection of ${changeOrderNumber(co.number)}`}
          label="Why did the customer reject it?"
          action="Record rejection"
          onClose={() => setDialog(null)}
          onSubmit={(reason) => apiPost<ChangeOrderDetail>(path(data, `/change-orders/${number}/reject`), { reason }).then((c) => refresh(c, 'Rejection recorded.')).then(() => setDialog(null))}
        />
      )}
      {dialog === 'void' && (
        <ReasonDialog
          title={`Void ${changeOrderNumber(co.number)}`}
          label="Why is this change order void?"
          action="Void change order"
          danger
          note="It stays on record, read-only."
          onClose={() => setDialog(null)}
          onSubmit={(reason) => apiPost<ChangeOrderDetail>(path(data, `/change-orders/${number}/void`), { reason }).then((c) => refresh(c, 'Change order voided.')).then(() => setDialog(null))}
        />
      )}
    </div>
  );
}

function ChangeOrderView({ co }: { co: ChangeOrderDetail }) {
  return (
    <section className="card p-5" aria-label="Change order">
      {co.content.reason && <p className="mb-3 whitespace-pre-line text-sm text-ivory-muted">{co.content.reason}</p>}
      <ul className="divide-y divide-white/[0.06] text-sm">
        {co.content.lines.map((l) => (
          <li key={l.key} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2.5">
            <div>
              <span className="text-ivory">{l.name}</span>
              {l.description && <span className="block text-xs text-ivory-dim">{l.description}</span>}
            </div>
            <span className="tabular text-ivory-muted">
              {l.quantity} {l.unit} × {formatSignedUsd(l.unitPriceCents)}
              <span className="ml-4 inline-block min-w-[6rem] text-right text-ivory">
                <Money cents={co.totals.lineAmounts[l.key] ?? 0} />
              </span>
            </span>
          </li>
        ))}
      </ul>
      <Totals co={co.content} />
    </section>
  );
}

function Totals({ co }: { co: Pick<ChangeOrderContent, 'lines' | 'taxRateBp' | 'scheduleImpactDays' | 'billing'> }) {
  const t = calculateChangeOrder(co);
  return (
    <dl className="mt-4 space-y-1 border-t border-white/[0.08] pt-3 text-sm" aria-label="Change order totals">
      <div className="flex justify-between">
        <dt className="text-ivory-muted">Subtotal</dt>
        <dd className="tabular">{formatSignedUsd(t.subtotalCents)}</dd>
      </div>
      {co.taxRateBp > 0 && (
        <div className="flex justify-between">
          <dt className="text-ivory-muted">Tax ({bpToInput(co.taxRateBp)}%)</dt>
          <dd className="tabular">{formatSignedUsd(t.taxCents)}</dd>
        </div>
      )}
      <div className="flex items-baseline justify-between">
        <dt className="text-ivory-muted">{t.totalCents < 0 ? 'Credit' : 'Total'}</dt>
        <dd className="font-display text-2xl font-light tabular text-ivory">{formatSignedUsd(t.totalCents)}</dd>
      </div>
      <p className="text-xs text-ivory-dim">
        {co.scheduleImpactDays ? `Schedule ${co.scheduleImpactDays > 0 ? '+' : ''}${co.scheduleImpactDays} days` : 'No schedule change'} · {t.totalCents < 0 ? 'Credited to the balance' : CHANGE_ORDER_BILLING_LABELS[co.billing]}
      </p>
    </dl>
  );
}

function ChangeOrderEditor({ co, data, onSaved }: { co: ChangeOrderDetail; data: ProjectDetailResponse; onSaved: (c: ChangeOrderDetail, text: string) => void }) {
  const [title, setTitle] = useState(co.content.title);
  const [reason, setReason] = useState(co.content.reason);
  const [days, setDays] = useState(String(co.content.scheduleImpactDays));
  const [tax, setTax] = useState(bpToInput(co.content.taxRateBp));
  const [billing, setBilling] = useState<ChangeOrderBilling>(co.content.billing);
  const [lines, setLines] = useState<DraftLine[]>(() =>
    co.content.lines.map((l) => ({ key: l.key, kind: l.kind, name: l.name, description: l.description, quantity: l.quantity, unit: l.unit, price: signedCentsToInput(l.unitPriceCents), taxable: l.taxable })),
  );
  const action = useAction();
  const taxBp = parsePercent(tax);
  const parsed = lines.map((l) => ({ ...l, unitPriceCents: parseSignedMoney(l.price) }));
  const content: ChangeOrderContent = {
    title,
    reason,
    scheduleImpactDays: Number(days) || 0,
    taxRateBp: taxBp ?? 0,
    billing,
    lines: parsed.map((l) => ({ key: l.key, kind: l.kind, name: l.name, description: l.description, quantity: l.quantity, unit: l.unit, unitPriceCents: l.unitPriceCents ?? 0, taxable: l.taxable })),
  };
  const badPrice = parsed.findIndex((l) => l.unitPriceCents === undefined || l.unitPriceCents === null);
  const problems = [
    ...(taxBp === null ? ['Enter a tax rate like 7 or 6.5.'] : []),
    ...(!/^-?\d{1,3}$/.test(days.trim()) ? ['Enter the schedule impact in whole days (negative to shorten).'] : []),
    ...(badPrice >= 0 ? [`Line ${badPrice + 1} needs a price (negative for a credit).`] : []),
    ...changeOrderProblems(content),
  ];
  const body = () => ({
    title,
    reason: reason || null,
    scheduleImpactDays: Number(days) || 0,
    taxRateBp: taxBp ?? 0,
    billing,
    lines: content.lines.map(({ key: _key, description, ...l }) => ({ ...l, description: description || null })),
  });
  const save = () => action.run(async () => onSaved(await apiPut<ChangeOrderDetail>(path(data, `/change-orders/${co.number}`), body()), 'Change order saved.'));
  const send = () =>
    action.run(async () => {
      await apiPut<ChangeOrderDetail>(path(data, `/change-orders/${co.number}`), body());
      onSaved(await apiPost<ChangeOrderDetail>(path(data, `/change-orders/${co.number}/send`)), `${changeOrderNumber(co.number)} sent. It is now frozen; record the customer's decision when you have it.`);
    });
  const setLine = (i: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <section className="card space-y-4 p-5" aria-label="Change order editor">
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <Field label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <div>
        <label htmlFor="co-reason" className="label">
          Reason for the change
        </label>
        <textarea id="co-reason" className="input min-h-[4rem]" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Schedule impact (days)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
        <Field label="Tax rate (%)" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
        <SelectField label="Billing" value={billing} onChange={(v) => setBilling(v as ChangeOrderBilling)} options={CHANGE_ORDER_BILLING.map((b) => ({ value: b, label: CHANGE_ORDER_BILLING_LABELS[b] }))} />
      </div>
      <fieldset className="space-y-3">
        <legend className="label">Lines (a negative price is a credit)</legend>
        {lines.map((l, i) => (
          <div key={l.key} className="grid gap-2 rounded-lg border border-white/[0.07] p-3 sm:grid-cols-[7rem_1fr_5rem_5rem_7rem_auto] sm:items-end" role="group" aria-label={`Line ${i + 1}`}>
            <SelectField label="Kind" value={l.kind} onChange={(v) => setLine(i, { kind: v as LineKind })} options={LINE_KINDS.map((k) => ({ value: k, label: LINE_KIND_LABELS[k] }))} />
            <Field label={`Line ${i + 1} description`} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} />
            <Field label="Qty" inputMode="decimal" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} />
            <Field label="Unit" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} />
            <Field label="Unit price" inputMode="decimal" value={l.price} onChange={(e) => setLine(i, { price: e.target.value })} />
            <div className="flex items-center gap-2 pb-2">
              <label className="flex items-center gap-1 text-xs text-ivory-muted">
                <input type="checkbox" className="h-4 w-4 accent-[#b89a64]" checked={l.taxable} onChange={(e) => setLine(i, { taxable: e.target.checked })} />
                Taxable
              </label>
              <button type="button" className="icon-btn" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                <Trash className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          className="btn-secondary px-3 py-1.5 text-sm"
          onClick={() => setLines((ls) => [...ls, { key: `new-${Date.now()}-${ls.length}`, kind: 'custom', name: '', description: '', quantity: '1', unit: 'each', price: '', taxable: false }])}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add line
        </button>
      </fieldset>
      <Totals co={content} />
      {problems.length > 0 && (
        <ul className="space-y-0.5 text-xs text-danger" aria-label="Before sending">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-secondary" disabled={action.busy || taxBp === null || badPrice >= 0} onClick={() => void save()}>
          {action.busy && <Spinner />}
          Save draft
        </button>
        <button type="button" className="btn-primary" disabled={action.busy || problems.length > 0} onClick={() => void send()}>
          <Send className="h-4 w-4" aria-hidden="true" />
          Save and send
        </button>
      </div>
      <p className="text-xs text-ivory-dim">Sending freezes the change order. The accepted estimate is never changed; the project's revised contract includes this change once the customer approves it.</p>
    </section>
  );
}

function ApproveDialog({ co, data, defaultSigner, onClose, onDone }: { co: ChangeOrderDetail; data: ProjectDetailResponse; defaultSigner: string; onClose: () => void; onDone: (c: ChangeOrderDetail) => void }) {
  const [form, setForm] = useState({ signerName: defaultSigner, method: 'signed_change_order' as ApprovalMethod, date: isoDay(new Date()), note: '' });
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      const at = form.date === isoDay(new Date()) ? new Date() : new Date(`${form.date}T12:00:00`);
      onDone(await apiPost<ChangeOrderDetail>(path(data, `/change-orders/${co.number}/approve`), { signerName: form.signerName, method: form.method, decidedAt: at.toISOString(), note: form.note || null }));
    });
  };
  return (
    <Dialog
      title={`Record approval of ${changeOrderNumber(co.number)}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="approve-form" className="btn-primary" disabled={action.busy || !form.signerName.trim()}>
            {action.busy && <Spinner />}
            Record approval
          </button>
        </>
      }
    >
      <form id="approve-form" className="space-y-4" onSubmit={submit} noValidate>
        {action.error && <Alert tone="error">{action.error.message}</Alert>}
        <p className="text-sm text-ivory-muted">
          Approving adds this change to the project's scope and billing: <span className="text-ivory">{formatSignedUsd(co.totals.totalCents)}</span>
          {co.content.scheduleImpactDays ? `, and moves the target completion by ${co.content.scheduleImpactDays} days` : ''}.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Approved by" value={form.signerName} onChange={(e) => setForm((f) => ({ ...f, signerName: e.target.value }))} error={action.error?.fields.signerName} />
          <SelectField label="How" value={form.method} onChange={(v) => setForm((f) => ({ ...f, method: v as ApprovalMethod }))} options={APPROVAL_METHODS.map((m) => ({ value: m, label: APPROVAL_METHOD_LABELS[m] }))} />
        </div>
        <Field label="Date" type="date" max={isoDay(new Date())} value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} error={action.error?.fields.decidedAt} />
        <Field label="Note (optional)" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export function PaymentsTab({ data, act, quick }: TabProps) {
  const r = data.reconciliation!;
  const items = data.paymentItems!;
  const canSchedule = data.access.write || data.access.payments;
  const [voiding, setVoiding] = useState<string | null>(null);
  const { can } = useAuth();
  const navigate = useNavigate();
  const creating = useAction();
  const invoices = data.invoices ?? [];
  const uninvoiced = items.some((i) => i.amountCents !== i.invoicedCents);
  const draft = (body: Record<string, unknown>) =>
    creating.run(async () => {
      const inv = await apiPost<{ id: string }>(path(data, '/invoices'), body);
      navigate(`/payments/invoices/${inv.id}`);
    });
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-6">
        <Card title="Invoices">
          {creating.error && <Alert tone="error">{creating.error.message}</Alert>}
          {invoices.length === 0 && <p className="text-sm text-ivory-dim">No invoices yet. Invoices bill the schedule below.</p>}
          <ul className="divide-y divide-white/[0.06]">
            {invoices.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                <Link to={`/payments/invoices/${inv.id}`} className="text-gold-light hover:underline">
                  {invoiceNumber(inv.number)} · {INVOICE_KIND_LABELS[inv.kind]}
                </Link>
                <span className="flex items-center gap-3">
                  <span className="tabular">{formatUsd(inv.totalCents)}</span>
                  <InvoiceStateBadge state={inv.balance.state} daysOverdue={inv.balance.daysOverdue} />
                </span>
              </li>
            ))}
          </ul>
          {can('invoices:write') && uninvoiced && data.project.status !== 'cancelled' && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary px-3 py-1.5 text-sm" disabled={creating.busy} onClick={() => void draft({})}>
                Invoice next payment
              </button>
              <button type="button" className="btn-ghost px-3 py-1.5 text-sm" disabled={creating.busy} onClick={() => void draft({ final: true })}>
                Final invoice (everything left)
              </button>
            </div>
          )}
        </Card>
        <Card title="Billing schedule">
          <ul className="divide-y divide-white/[0.06]">
            {items.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                <div className="min-w-0">
                  <p className="text-ivory">{i.label}</p>
                  <p className="text-xs text-ivory-dim">{[i.dueText, i.dueOn ? `due ${day(i.dueOn)}` : null, i.milestoneId ? `when "${data.milestones.find((m) => m.id === i.milestoneId)?.title}" is done` : null].filter(Boolean).join(' · ')}</p>
                  {canSchedule && i.amountCents > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label className="text-xs text-ivory-muted">
                        <span className="sr-only">Due date for {i.label}</span>
                        <input type="date" className="input py-1 text-xs" value={i.dueOn ?? ''} onChange={(e) => void quick(() => apiPatch(path(data, `/payment-items/${i.id}`), { dueOn: e.target.value || null }), 'Due date updated.')} />
                      </label>
                      <label className="text-xs text-ivory-muted">
                        <span className="sr-only">Milestone for {i.label}</span>
                        <select className="input py-1 text-xs" value={i.milestoneId ?? ''} onChange={(e) => void quick(() => apiPatch(path(data, `/payment-items/${i.id}`), { milestoneId: e.target.value || null }), 'Payment linked.')}>
                          <option value="">No milestone</option>
                          {data.milestones.map((m) => (
                            <option key={m.id} value={m.id}>
                              Due when: {m.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                </div>
                <div className="text-right">
                  <Money cents={i.amountCents} className="text-ivory" />
                  {i.state.netCents !== Math.max(i.amountCents, 0) && <span className="block text-xs text-ivory-dim">{formatUsd(i.state.netCents)} after credits</span>}
                  {i.state.paidCents > 0 && <span className="block text-xs text-ivory-dim">{formatUsd(i.state.paidCents)} paid</span>}
                  <span className="block text-xs text-ivory-dim">
                    {i.invoiceNumbers.length ? `Invoiced on ${i.invoiceNumbers.map((n) => invoiceNumber(n)).join(', ')}` : 'Not invoiced'}
                  </span>
                  <span className="mt-1 inline-block">
                    <PaymentStatusBadge status={i.state.status} />
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Payments received">
          {data.payments!.length === 0 && <p className="text-sm text-ivory-dim">No payments recorded yet.</p>}
          <ul className="divide-y divide-white/[0.06]">
            {data.payments!.map((p) => (
              <li key={p.id} className={`flex flex-wrap items-center justify-between gap-3 py-3 text-sm ${p.voidedAt ? 'opacity-60' : ''}`}>
                <div>
                  <p className={p.voidedAt ? 'text-ivory-muted line-through' : 'text-ivory'}>
                    {p.receiptNumber ? `${receiptNumber(p.receiptNumber)} · ` : ''}
                    {formatUsd(p.amountCents)} · {PAYMENT_METHOD_LABELS[p.method]}
                    {p.reference ? ` · ${p.reference}` : ''}
                  </p>
                  <p className="text-xs text-ivory-dim">
                    Received {day(p.receivedOn)}
                    {p.paymentItemId ? ` · ${items.find((i) => i.id === p.paymentItemId)?.label ?? ''}` : ''} · recorded by {p.recordedBy.fullName}
                  </p>
                  {!p.voidedAt && (
                    <p className="text-xs text-ivory-muted">
                      {p.allocatedCents >= p.amountCents ? 'Applied to invoices' : p.allocatedCents > 0 ? `${formatUsd(p.amountCents - p.allocatedCents)} credit not yet applied` : 'Credit, not yet applied to an invoice'}
                    </p>
                  )}
                  {p.voidedAt && <p className="text-xs text-danger">Void: {p.voidReason} ({p.voidedBy?.fullName})</p>}
                </div>
                {p.receiptNumber && (
                  <a href={`${API_BASE}/api/payments/${p.id}/receipt`} target="_blank" rel="noopener" className="btn-ghost px-2 py-1 text-xs">
                    Receipt
                  </a>
                )}
                {data.access.payments && !p.voidedAt && (
                  <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setVoiding(p.id)}>
                    Void
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <div className="space-y-6">
        <ReconciliationPanel data={data} r={r} />
        {data.access.payments && <PaymentForm key={`${r.paidCents}-${data.payments!.length}-${r.revisedContractCents}`} data={data} act={act} />}
      </div>
      {voiding && (
        <ReasonDialog
          title="Void payment"
          label="Why is this payment void?"
          action="Void payment"
          danger
          note="The payment stays on record, crossed out. Payments are never edited."
          onClose={() => setVoiding(null)}
          onSubmit={(reason) => act(() => apiPost(path(data, `/payments/${voiding}/void`), { reason }), 'Payment voided.').then(() => setVoiding(null))}
        />
      )}
    </div>
  );
}

function PaymentForm({ data, act }: Pick<TabProps, 'data' | 'act'>) {
  // With open invoices the payment is applied to one (the oldest by default); otherwise it is kept as credit for the next invoice.
  const open = (data.invoices ?? []).filter((i) => i.status === 'issued' && i.balance.balanceCents > 0);
  const due = data.paymentItems!.find((i) => i.state.outstandingCents > 0 && i.state.isDue) ?? data.paymentItems!.find((i) => i.state.outstandingCents > 0);
  const blank = () => ({
    invoiceId: open[0]?.id ?? '',
    paymentItemId: open.length ? '' : (due?.id ?? ''),
    receivedOn: isoDay(new Date()),
    amount: open[0] ? centsToInput(open[0].balance.balanceCents) : due ? centsToInput(due.state.outstandingCents) : '',
    method: 'check' as PaymentMethod,
    reference: '',
    note: '',
  });
  const [form, setForm] = useState(blank);
  const [confirm, setConfirm] = useState(false);
  const action = useAction();
  const cents = parseMoney(form.amount);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action
      .run(() =>
        act(
          () =>
            apiPost(path(data, '/payments'), {
              invoiceId: form.invoiceId || null,
              paymentItemId: form.paymentItemId || null,
              receivedOn: form.receivedOn,
              amountCents: cents,
              method: form.method,
              reference: form.reference || null,
              note: form.note || null,
              ...(confirm ? { confirmOverpayment: true } : {}),
            }),
          `Payment of ${formatUsd(cents ?? 0)} recorded.`,
        ),
      )
      .then((ok) => {
        if (ok) {
          setForm(blank());
          setConfirm(false);
        }
      });
  };
  return (
    <form className="card space-y-3 p-5" aria-label="Record a payment" onSubmit={submit}>
      <h2 className="section-title">Record a payment</h2>
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      {open.length ? (
        <SelectField
          label="Apply to"
          value={form.invoiceId}
          onChange={(v) => setForm((f) => ({ ...f, invoiceId: v, amount: v ? centsToInput(open.find((i) => i.id === v)!.balance.balanceCents) : f.amount }))}
          options={[{ value: '', label: 'The oldest open invoices' }, ...open.map((i) => ({ value: i.id, label: `${invoiceNumber(i.number)} (${formatUsd(i.balance.balanceCents)} due)` }))]}
          hint="Any amount beyond the invoice goes to the next open invoice, or is kept as credit."
        />
      ) : (
        <SelectField
          label="For"
          value={form.paymentItemId}
          onChange={(v) => setForm((f) => ({ ...f, paymentItemId: v }))}
          options={[{ value: '', label: 'The balance (earliest open items first)' }, ...data.paymentItems!.filter((i) => i.amountCents > 0).map((i) => ({ value: i.id, label: `${i.label} (${formatUsd(i.state.outstandingCents)} open)` }))]}
          hint="No invoice is open: the payment is kept as credit and applied when the next invoice is issued."
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} error={cents === undefined ? 'Enter an amount like 1250 or 1,250.50.' : undefined} />
        <Field label="Received" type="date" max={isoDay(new Date())} value={form.receivedOn} onChange={(e) => setForm((f) => ({ ...f, receivedOn: e.target.value }))} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label="Method" value={form.method} onChange={(v) => setForm((f) => ({ ...f, method: v as PaymentMethod }))} options={PAYMENT_METHODS.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }))} />
        <Field label="Reference" placeholder="Check 1042" value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} />
      </div>
      {action.error?.fields.amountCents && (
        <label className="flex items-start gap-2 text-sm text-ivory-muted">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#b89a64]" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          Record it anyway: the customer paid more than the outstanding balance.
        </label>
      )}
      <button type="submit" className="btn-primary" disabled={action.busy || !cents}>
        {action.busy && <Spinner />}
        Record payment
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Costs and profit
// ---------------------------------------------------------------------------

export function CostsTab({ data, act, vendors }: TabProps & { vendors: { id: string; name: string; active: boolean }[] }) {
  const p = data.profitability!;
  const [voiding, setVoiding] = useState<string | null>(null);
  const [budgets, setBudgets] = useState<Record<CostCategory, string>>(() => Object.fromEntries(COST_CATEGORIES.map((c) => [c, centsToInput(data.budgets!.find((b) => b.category === c)?.budgetCents ?? null)])) as Record<CostCategory, string>);
  const budgetAction = useAction();
  const saveBudget = () =>
    budgetAction.run(() => act(() => apiPut(path(data, '/budget'), { budgets: COST_CATEGORIES.map((c) => ({ category: c, budgetCents: parseMoney(budgets[c]) ?? null })) }), 'Budget saved.'));
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <div className="space-y-6">
        <section className="card p-5" aria-label="Profitability">
          <h2 className="section-title mb-3">Profitability</h2>
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ['Revenue (before tax)', formatUsd(p.revenueCents)],
              ['Actual costs', formatUsd(p.costCents)],
              ['Gross profit', formatSignedUsd(p.grossProfitCents)],
              ['Margin', formatMargin(p.marginBp)],
            ].map(([k, v]) => (
              <div key={k}>
                <p className="text-xs text-ivory-dim">{k}</p>
                <p className="font-display text-2xl font-light tabular text-ivory">{v}</p>
              </div>
            ))}
          </div>
          <table className="mt-4 w-full text-sm">
            <caption className="sr-only">Budget against actual</caption>
            <thead className="text-left text-xs text-ivory-dim">
              <tr>
                <th className="py-2 font-normal">Category</th>
                <th className="py-2 text-right font-normal">Budget</th>
                <th className="py-2 text-right font-normal">Actual</th>
                <th className="py-2 text-right font-normal">Variance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.05]">
              {p.categories.map((c) => (
                <tr key={c.category}>
                  <td className="py-2 text-ivory-muted">{COST_CATEGORY_LABELS[c.category]}</td>
                  <td className="py-2 text-right">
                    <label>
                      <span className="sr-only">{COST_CATEGORY_LABELS[c.category]} budget</span>
                      <input className="input w-28 py-1 text-right text-sm" inputMode="decimal" value={budgets[c.category]} onChange={(e) => setBudgets((b) => ({ ...b, [c.category]: e.target.value }))} />
                    </label>
                  </td>
                  <td className="py-2 text-right tabular">{formatSignedUsd(c.actualCents)}</td>
                  <td className={`py-2 text-right tabular ${c.varianceCents !== null && c.varianceCents < 0 ? 'text-danger' : ''}`}>{c.varianceCents === null ? '—' : formatSignedUsd(c.varianceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {budgetAction.error && <Alert tone="error">{budgetAction.error.message}</Alert>}
          <button type="button" className="btn-secondary mt-3" disabled={budgetAction.busy || COST_CATEGORIES.some((c) => parseMoney(budgets[c]) === undefined)} onClick={() => void saveBudget()}>
            {budgetAction.busy && <Spinner />}
            Save budget
          </button>
        </section>
        <Card title="Cost ledger">
          {data.costs!.length === 0 && <p className="text-sm text-ivory-dim">No costs recorded yet.</p>}
          <ul className="divide-y divide-white/[0.06]">
            {data.costs!.map((c) => (
              <li key={c.id} className={`flex flex-wrap items-center justify-between gap-3 py-3 text-sm ${c.voidedAt ? 'opacity-60' : ''}`}>
                <div>
                  <p className={c.voidedAt ? 'text-ivory-muted line-through' : 'text-ivory'}>
                    {c.description} · <Money cents={c.amountCents} />
                  </p>
                  <p className="text-xs text-ivory-dim">
                    {COST_CATEGORY_LABELS[c.category]} · {day(c.incurredOn)}
                    {c.vendor ? ` · ${c.vendor.name}` : ''}
                    {c.reference ? ` · ${c.reference}` : ''} · {c.recordedBy.fullName}
                  </p>
                  {c.voidedAt && <p className="text-xs text-danger">Void: {c.voidReason}</p>}
                </div>
                {!c.voidedAt && (
                  <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setVoiding(c.id)}>
                    Void
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <CostForm data={data} act={act} vendors={vendors} />
      {voiding && (
        <ReasonDialog
          title="Void cost"
          label="Why is this cost void?"
          action="Void cost"
          danger
          note="The entry stays on record, crossed out. Costs are never edited."
          onClose={() => setVoiding(null)}
          onSubmit={(reason) => act(() => apiPost(path(data, `/costs/${voiding}/void`), { reason }), 'Cost voided.').then(() => setVoiding(null))}
        />
      )}
    </div>
  );
}

function CostForm({ data, act, vendors }: { data: ProjectDetailResponse; act: Act; vendors: { id: string; name: string; active: boolean }[] }) {
  const blank = { category: 'materials' as CostCategory, incurredOn: isoDay(new Date()), description: '', amount: '', vendorId: '', reference: '' };
  const [form, setForm] = useState(blank);
  const action = useAction();
  const cents = parseSignedMoney(form.amount);
  return (
    <form
      className="card h-fit space-y-3 p-5"
      aria-label="Record a cost"
      onSubmit={(e) => {
        e.preventDefault();
        void action
          .run(() =>
            act(
              () => apiPost(path(data, '/costs'), { category: form.category, incurredOn: form.incurredOn, description: form.description, amountCents: cents, vendorId: form.vendorId || null, reference: form.reference || null }),
              'Cost recorded.',
            ),
          )
          .then((ok) => ok && setForm(blank));
      }}
    >
      <h2 className="section-title">Record a cost</h2>
      {action.error && <Alert tone="error">{action.error.message}</Alert>}
      <SelectField label="Category" value={form.category} onChange={(v) => setForm((f) => ({ ...f, category: v as CostCategory }))} options={COST_CATEGORIES.map((c) => ({ value: c, label: COST_CATEGORY_LABELS[c] }))} />
      <Field label="Description" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount" inputMode="decimal" hint="Negative for a vendor credit." value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} error={cents === undefined ? 'Enter an amount like 1250 or -40.' : undefined} />
        <Field label="Date" type="date" max={isoDay(new Date())} value={form.incurredOn} onChange={(e) => setForm((f) => ({ ...f, incurredOn: e.target.value }))} />
      </div>
      <SelectField label="Vendor" value={form.vendorId} onChange={(v) => setForm((f) => ({ ...f, vendorId: v }))} options={[{ value: '', label: 'None' }, ...vendors.map((v) => ({ value: v.id, label: v.name }))]} />
      <Field label="Reference" placeholder="Invoice 5521" value={form.reference} onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))} />
      <button type="submit" className="btn-primary" disabled={action.busy || !cents || !form.description.trim()}>
        {action.busy && <Spinner />}
        Record cost
      </button>
    </form>
  );
}
