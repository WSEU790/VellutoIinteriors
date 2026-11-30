/**
 * Invoices, allocations, receipts and statements (Milestone 8): the
 * calculations the API, the dashboard and the PDFs share. See
 * docs/INVOICES.md. Money is integer cents; dates are YYYY-MM-DD.
 *
 * Invoices bill the project billing schedule; payments are allocated to
 * invoices. Nothing here creates revenue or a payment.
 */
import type { CustomerRef } from './customers.js';
import type { PersonRef } from './leads.js';
import type { PaymentMethod, ProjectRef } from './projects.js';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const INVOICE_KINDS = ['deposit', 'progress', 'final', 'change_order'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
export const INVOICE_KIND_LABELS: Record<InvoiceKind, string> = {
  deposit: 'Deposit invoice',
  progress: 'Progress invoice',
  final: 'Final invoice',
  change_order: 'Change order invoice',
};

export const INVOICE_STATUSES = ['draft', 'issued', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** What an invoice looks like to people: issued invoices are open, partly paid, paid or overdue. */
export type InvoiceState = 'draft' | 'open' | 'partly_paid' | 'paid' | 'overdue' | 'void';
export const INVOICE_STATE_LABELS: Record<InvoiceState, string> = {
  draft: 'Draft',
  open: 'Open',
  partly_paid: 'Part paid',
  paid: 'Paid',
  overdue: 'Overdue',
  void: 'Void',
};

export const AGING_BUCKETS = ['current', 'days_1_30', 'days_31_60', 'days_61_90', 'days_over_90'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_BUCKET_LABELS: Record<AgingBucket, string> = {
  current: 'Current',
  days_1_30: '1–30 days',
  days_31_60: '31–60 days',
  days_61_90: '61–90 days',
  days_over_90: 'Over 90 days',
};

export const INVOICE_EVENT_KINDS = ['created', 'saved', 'issued', 'voided', 'pdf_generated', 'allocation_added', 'allocation_voided'] as const;
export type InvoiceEventKind = (typeof INVOICE_EVENT_KINDS)[number];

export function invoiceNumber(n: number | null): string {
  return n === null ? 'Draft' : `INV-${n}`;
}

export function receiptNumber(n: number): string {
  return `RCT-${n}`;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const dayNumber = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000;

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: string, b: string): number {
  return Math.round(dayNumber(b) - dayNumber(a));
}

/** A date `days` after `d`. */
export function addDays(d: string, days: number): string {
  return new Date((dayNumber(d) + days) * 86_400_000).toISOString().slice(0, 10);
}

export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const late = daysBetween(dueDate, asOf);
  if (late <= 0) return 'current';
  if (late <= 30) return 'days_1_30';
  if (late <= 60) return 'days_31_60';
  if (late <= 90) return 'days_61_90';
  return 'days_over_90';
}

// ---------------------------------------------------------------------------
// Invoice balances
// ---------------------------------------------------------------------------

export interface InvoiceBalance {
  state: InvoiceState;
  paidCents: number;
  balanceCents: number;
  /** Days past the due date while a balance remains; 0 otherwise. */
  daysOverdue: number;
}

export function invoiceBalance(inv: { status: InvoiceStatus; totalCents: number; paidCents: number; dueDate: string | null }, today: string): InvoiceBalance {
  const balance = inv.status === 'issued' ? inv.totalCents - inv.paidCents : 0;
  const late = inv.status === 'issued' && balance > 0 && inv.dueDate ? Math.max(0, daysBetween(inv.dueDate, today)) : 0;
  let state: InvoiceState;
  if (inv.status !== 'issued') state = inv.status;
  else if (balance <= 0) state = 'paid';
  else if (late > 0) state = 'overdue';
  else state = inv.paidCents > 0 ? 'partly_paid' : 'open';
  return { state, paidCents: inv.status === 'issued' ? inv.paidCents : 0, balanceCents: balance, daysOverdue: late };
}

// ---------------------------------------------------------------------------
// What can still be invoiced
// ---------------------------------------------------------------------------

export interface BillableItem {
  paymentItemId: string;
  position: number;
  label: string;
  kind: 'deposit' | 'progress' | 'final' | 'change_order';
  /** The billing item's amount (negative for a credit). */
  amountCents: number;
  /** Already billed on issued invoices. */
  invoicedCents: number;
  /** Still to invoice, same sign as the amount. */
  remainingCents: number;
  /** Change-order items billed with the final payment (and credits) belong on the final invoice. */
  withFinal: boolean;
}

export function billableItems(
  items: { id: string; position: number; label: string; kind: BillableItem['kind']; amountCents: number; withFinal?: boolean }[],
  invoicedByItem: Record<string, number>,
): BillableItem[] {
  return [...items]
    .sort((a, b) => a.position - b.position)
    .map((i) => {
      const invoiced = invoicedByItem[i.id] ?? 0;
      return {
        paymentItemId: i.id,
        position: i.position,
        label: i.label,
        kind: i.kind,
        amountCents: i.amountCents,
        invoicedCents: invoiced,
        remainingCents: i.amountCents - invoiced,
        withFinal: i.kind === 'final' || i.amountCents < 0 || !!i.withFinal,
      };
    });
}

/** The kind of an invoice from what it bills. */
export function invoiceKindFor(items: Pick<BillableItem, 'kind' | 'amountCents'>[]): InvoiceKind {
  if (items.some((i) => i.kind === 'final')) return 'final';
  const charges = items.filter((i) => i.amountCents > 0);
  if (charges.length && charges.every((i) => i.kind === 'deposit')) return 'deposit';
  if (charges.length && charges.every((i) => i.kind === 'change_order')) return 'change_order';
  return 'progress';
}

// ---------------------------------------------------------------------------
// Allocation
// ---------------------------------------------------------------------------

/** Applies an amount to open invoices, oldest first; returns the allocations and what is left over. */
export function allocateOldestFirst(
  amountCents: number,
  invoices: { id: string; issueDate: string; number: number; balanceCents: number }[],
): { allocations: { invoiceId: string; amountCents: number }[]; unallocatedCents: number } {
  let left = amountCents;
  const allocations: { invoiceId: string; amountCents: number }[] = [];
  for (const inv of [...invoices].sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.number - b.number)) {
    if (left <= 0) break;
    if (inv.balanceCents <= 0) continue;
    const take = Math.min(left, inv.balanceCents);
    allocations.push({ invoiceId: inv.id, amountCents: take });
    left -= take;
  }
  return { allocations, unallocatedCents: left };
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

export interface StatementInvoice {
  id: string;
  number: number;
  projectNumber: number;
  issueDate: string;
  dueDate: string;
  totalCents: number;
  /** Paid by allocations (all to date). */
  paidCents: number;
}

export interface StatementPayment {
  id: string;
  receiptNumber: number;
  receivedOn: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string | null;
  projectNumber: number;
}

export interface StatementEntry {
  date: string;
  type: 'invoice' | 'payment';
  id: string;
  reference: string;
  description: string;
  /** Charges are positive, payments negative. */
  amountCents: number;
  balanceCents: number;
}

export interface StatementTotals {
  openingBalanceCents: number;
  invoicedCents: number;
  paidCents: number;
  closingBalanceCents: number;
  /** Open invoices by age at the statement date. */
  aging: Record<AgingBucket, number>;
  /** Payments not yet applied to an invoice. */
  unallocatedCreditCents: number;
}

/**
 * A customer's statement for a period: opening balance, invoices issued and
 * payments received in the period with a running balance, the closing
 * balance, and open invoices by age. Balance = invoiced − paid.
 */
export function buildStatement(input: {
  invoices: StatementInvoice[];
  payments: StatementPayment[];
  allocatedCents: number;
  from: string;
  to: string;
}): StatementTotals & { entries: StatementEntry[]; openInvoices: (StatementInvoice & { balanceCents: number; daysOverdue: number; bucket: AgingBucket })[] } {
  const before = (d: string) => d < input.from;
  const within = (d: string) => d >= input.from && d <= input.to;
  const opening =
    input.invoices.filter((i) => before(i.issueDate)).reduce((a, i) => a + i.totalCents, 0) - input.payments.filter((p) => before(p.receivedOn)).reduce((a, p) => a + p.amountCents, 0);
  const rows: Omit<StatementEntry, 'balanceCents'>[] = [
    ...input.invoices
      .filter((i) => within(i.issueDate))
      .map((i) => ({ date: i.issueDate, type: 'invoice' as const, id: i.id, reference: invoiceNumber(i.number), description: `Invoice, project P-${i.projectNumber}, due ${i.dueDate}`, amountCents: i.totalCents })),
    ...input.payments
      .filter((p) => within(p.receivedOn))
      .map((p) => ({ date: p.receivedOn, type: 'payment' as const, id: p.id, reference: receiptNumber(p.receiptNumber), description: `Payment received, project P-${p.projectNumber}${p.reference ? ` (${p.reference})` : ''}`, amountCents: -p.amountCents })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.type === b.type ? a.reference.localeCompare(b.reference) : a.type === 'invoice' ? -1 : 1));
  let running = opening;
  const entries = rows.map((r) => {
    running += r.amountCents;
    return { ...r, balanceCents: running };
  });
  const aging = Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0])) as Record<AgingBucket, number>;
  const openInvoices = input.invoices
    .filter((i) => i.issueDate <= input.to && i.totalCents - i.paidCents > 0)
    .map((i) => {
      const bucket = agingBucket(i.dueDate, input.to);
      const balance = i.totalCents - i.paidCents;
      aging[bucket] += balance;
      return { ...i, balanceCents: balance, daysOverdue: Math.max(0, daysBetween(i.dueDate, input.to)), bucket };
    })
    .sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.number - b.number);
  const paidAll = input.payments.reduce((a, p) => a + p.amountCents, 0);
  return {
    openingBalanceCents: opening,
    invoicedCents: rows.filter((r) => r.type === 'invoice').reduce((a, r) => a + r.amountCents, 0),
    paidCents: -rows.filter((r) => r.type === 'payment').reduce((a, r) => a + r.amountCents, 0),
    closingBalanceCents: running,
    aging,
    unallocatedCreditCents: paidAll - input.allocatedCents,
    entries,
    openInvoices,
  };
}

// ---------------------------------------------------------------------------
// API contracts
// ---------------------------------------------------------------------------

export interface BillingSettings {
  /** Days from issue to due; null means due on receipt. */
  defaultDueDays: number | null;
  invoiceNotes: string | null;
  statementNotes: string | null;
  updatedAt: string;
}

export interface InvoiceListItem {
  id: string;
  number: number | null;
  kind: InvoiceKind;
  status: InvoiceStatus;
  project: ProjectRef;
  customer: CustomerRef;
  issueDate: string | null;
  dueDate: string | null;
  totalCents: number;
  balance: InvoiceBalance;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/invoices */
export interface InvoiceListResponse {
  items: InvoiceListItem[];
  total: number;
}

export interface InvoiceLine {
  id: string;
  position: number;
  paymentItemId: string;
  description: string;
  amountCents: number;
}

export interface InvoiceAllocation {
  id: string;
  paymentId: string;
  receiptNumber: number;
  receivedOn: string;
  method: PaymentMethod;
  amountCents: number;
  createdBy: PersonRef;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export interface InvoiceEvent {
  id: string;
  kind: InvoiceEventKind;
  occurredAt: string;
  actor: PersonRef | null;
  details: Record<string, unknown>;
}

export interface BillTo {
  name: string;
  companyName: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
}

/** The project's money as an invoice states it. */
export interface ContractSummary {
  originalContractCents: number;
  approvedChangeOrdersCents: number;
  revisedContractCents: number;
  contractTaxCents: number;
  invoicedCents: number;
  notInvoicedCents: number;
  paidCents: number;
  outstandingCents: number;
}

/** GET /api/invoices/:id */
export interface InvoiceDetail extends InvoiceListItem {
  lines: InvoiceLine[];
  notes: string | null;
  billTo: BillTo | null;
  allocations: InvoiceAllocation[];
  /** For drafts: what the project can still invoice, to choose lines from. */
  billable: BillableItem[];
  contract: ContractSummary;
  /** Reasons a draft can't be issued yet. */
  problems: string[];
  issuedAt: string | null;
  issuedBy: PersonRef | null;
  voidedAt: string | null;
  voidedBy: PersonRef | null;
  voidReason: string | null;
  createdBy: PersonRef | null;
  events: InvoiceEvent[];
}

export interface PaymentListItem {
  id: string;
  receiptNumber: number;
  project: ProjectRef;
  customer: CustomerRef;
  receivedOn: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string | null;
  allocatedCents: number;
  unallocatedCents: number;
  allocations: { invoiceId: string; invoiceNumber: number; amountCents: number; allocationId: string }[];
  recordedBy: PersonRef;
  recordedAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

/** GET /api/payments */
export interface PaymentListResponse {
  items: PaymentListItem[];
  total: number;
}

/** GET /api/invoices/summary */
export interface ReceivablesSummary {
  asOf: string;
  receivableCents: number;
  overdueCents: number;
  aging: Record<AgingBucket, number>;
  openInvoices: number;
  overdueInvoices: number;
  unallocatedCreditCents: number;
  /** Revised contracts of active projects not yet invoiced. */
  notInvoicedCents: number;
  customers: { customer: CustomerRef; receivableCents: number; overdueCents: number; oldestDueDate: string | null }[];
}

/** GET /api/customers/:id/statement */
export interface CustomerStatement extends StatementTotals {
  customer: CustomerRef & { email: string | null; phone: string | null; address: string | null };
  from: string;
  to: string;
  generatedAt: string;
  entries: StatementEntry[];
  openInvoices: (StatementInvoice & { balanceCents: number; daysOverdue: number; bucket: AgingBucket })[];
  projects: (ProjectRef & ContractSummary)[];
  notes: string | null;
}
