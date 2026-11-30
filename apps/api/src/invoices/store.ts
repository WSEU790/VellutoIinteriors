/**
 * Data access for invoices, allocations, receipts and statements
 * (docs/INVOICES.md). Invoices reference project_payment_items; allocations
 * reference project_payments. Nothing here writes revenue or payments.
 */
import {
  invoiceBalance,
  type BillTo,
  type BillingSettings,
  type InvoiceAllocation,
  type InvoiceEvent,
  type InvoiceEventKind,
  type InvoiceKind,
  type InvoiceLine,
  type InvoiceListItem,
  type InvoiceStatus,
  type PaymentListItem,
  type PaymentMethod,
  type ProjectStatus,
} from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import { cleanIp } from '../identity/sessions.js';
import type { RequestMeta } from '../identity/service.js';

const day = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;
const person = (id: string | null, name: string | null) => (id ? { id, fullName: name ?? '' } : null);

// ---------------------------------------------------------------------------
// Numbering and settings
// ---------------------------------------------------------------------------

/** Takes the next number of a kind. Run inside the transaction that issues the document: the row lock keeps numbers gapless. */
export async function takeNumber(db: Queryable, kind: 'invoice' | 'receipt'): Promise<number> {
  const { rows } = await db.query<{ n: number }>('UPDATE document_counters SET next_number = next_number + 1 WHERE kind = $1 RETURNING next_number - 1 AS n', [kind]);
  return rows[0]!.n;
}

export async function getBillingSettings(db: Queryable): Promise<BillingSettings> {
  const { rows } = await db.query<{ default_due_days: number | null; invoice_notes: string | null; statement_notes: string | null; updated_at: Date }>('SELECT * FROM billing_settings');
  const r = rows[0]!;
  return { defaultDueDays: r.default_due_days, invoiceNotes: r.invoice_notes, statementNotes: r.statement_notes, updatedAt: r.updated_at.toISOString() };
}

export async function saveBillingSettings(db: Queryable, s: { defaultDueDays: number | null; invoiceNotes: string | null; statementNotes: string | null }, by: string): Promise<void> {
  await db.query('UPDATE billing_settings SET default_due_days = $1, invoice_notes = $2, statement_notes = $3, updated_by = $4, updated_at = now()', [s.defaultDueDays, s.invoiceNotes, s.statementNotes, by]);
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

export interface InvoiceRow {
  id: string;
  number: number | null;
  project_id: string;
  project_number: number;
  project_title: string;
  project_status: ProjectStatus;
  customer_id: string;
  customer_number: number;
  customer_name: string;
  kind: InvoiceKind;
  status: InvoiceStatus;
  issue_date: string | null;
  due_date: string | null;
  notes: string | null;
  total_cents: string;
  paid_cents: string;
  bill_to: BillTo | null;
  business: Record<string, unknown> | null;
  issued_at: Date | null;
  issued_by: string | null;
  issued_by_name: string | null;
  voided_at: Date | null;
  voided_by: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT_INVOICE = `
  SELECT i.id, i.number, i.project_id, p.number AS project_number, p.title AS project_title, p.status AS project_status,
         i.customer_id, c.number AS customer_number, c.name AS customer_name, i.kind, i.status,
         ${day('i.issue_date')} AS issue_date, ${day('i.due_date')} AS due_date, i.notes, i.total_cents,
         coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.invoice_id = i.id AND a.voided_at IS NULL), 0) AS paid_cents,
         i.bill_to, i.business, i.issued_at, i.issued_by, ib.full_name AS issued_by_name, i.voided_at, i.voided_by, vb.full_name AS voided_by_name,
         i.void_reason, i.created_by, cb.full_name AS created_by_name, i.created_at, i.updated_at
    FROM invoices i
    JOIN projects p ON p.id = i.project_id
    JOIN customers c ON c.id = i.customer_id
    LEFT JOIN users ib ON ib.id = i.issued_by
    LEFT JOIN users vb ON vb.id = i.voided_by
    LEFT JOIN users cb ON cb.id = i.created_by`;

export function toInvoiceListItem(r: InvoiceRow, today: string): InvoiceListItem {
  return {
    id: r.id,
    number: r.number,
    kind: r.kind,
    status: r.status,
    project: { id: r.project_id, number: r.project_number, title: r.project_title, status: r.project_status },
    customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name },
    issueDate: r.issue_date,
    dueDate: r.due_date,
    totalCents: Number(r.total_cents),
    balance: invoiceBalance({ status: r.status, totalCents: Number(r.total_cents), paidCents: Number(r.paid_cents), dueDate: r.due_date }, today),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export const invoiceMeta = (r: InvoiceRow) => ({
  issuedBy: person(r.issued_by, r.issued_by_name),
  voidedBy: person(r.voided_by, r.voided_by_name),
  createdBy: person(r.created_by, r.created_by_name),
});

export async function findInvoice(db: Queryable, id: string, opts: { forUpdate?: boolean } = {}): Promise<InvoiceRow | null> {
  if (opts.forUpdate) await db.query('SELECT 1 FROM invoices WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await db.query<InvoiceRow>(`${SELECT_INVOICE} WHERE i.id = $1`, [id]);
  return rows[0] ?? null;
}

export interface InvoiceListFilters {
  status: 'all' | 'draft' | 'open' | 'overdue' | 'paid' | 'void' | 'issued';
  q?: string;
  customer?: string;
  project?: string;
  limit: number;
  offset: number;
}

export async function listInvoices(db: Queryable, f: InvoiceListFilters, today: string): Promise<{ rows: InvoiceRow[]; total: number }> {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  const balance = `(x.total_cents - x.paid_cents)`;
  if (f.status === 'draft' || f.status === 'void' || f.status === 'issued') filters.push(`x.status = ${p(f.status)}`);
  else if (f.status === 'open') filters.push(`x.status = 'issued' AND ${balance} > 0`);
  else if (f.status === 'overdue') filters.push(`x.status = 'issued' AND ${balance} > 0 AND x.due_date < ${p(today)}`);
  else if (f.status === 'paid') filters.push(`x.status = 'issued' AND ${balance} <= 0`);
  if (f.customer) filters.push(`x.customer_id = ${p(f.customer)}`);
  if (f.project) filters.push(`x.project_id = ${p(f.project)}`);
  if (f.q) {
    const like = p(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
    const alternatives = [`x.customer_name ILIKE ${like}`, `x.project_title ILIKE ${like}`];
    const number = /^(?:inv)?-?\s*(\d{1,9})$/i.exec(f.q)?.[1];
    if (number) alternatives.push(`x.number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows } = await db.query<InvoiceRow & { full_count: number }>(
    `SELECT *, count(*) OVER()::int AS full_count FROM (${SELECT_INVOICE}) x ${where}
      ORDER BY (x.status = 'draft') DESC, x.due_date NULLS LAST, x.number DESC NULLS FIRST, x.created_at DESC
      LIMIT ${p(f.limit)} OFFSET ${p(f.offset)}`,
    params,
  );
  return { rows, total: rows[0]?.full_count ?? 0 };
}

export async function projectInvoices(db: Queryable, projectId: string): Promise<InvoiceRow[]> {
  const { rows } = await db.query<InvoiceRow>(`${SELECT_INVOICE} WHERE i.project_id = $1 ORDER BY i.number NULLS LAST, i.created_at`, [projectId]);
  return rows;
}

/** Issued invoices with a balance, oldest first: where payments are applied. */
export async function openProjectInvoices(db: Queryable, projectId: string): Promise<InvoiceRow[]> {
  const { rows } = await db.query<InvoiceRow>(`SELECT * FROM (${SELECT_INVOICE} WHERE i.project_id = $1 AND i.status = 'issued') x WHERE x.total_cents - x.paid_cents > 0 ORDER BY x.issue_date, x.number`, [projectId]);
  return rows;
}

export async function insertInvoice(db: Queryable, i: { projectId: string; customerId: string; kind: InvoiceKind; notes: string | null; createdBy: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>('INSERT INTO invoices (project_id, customer_id, kind, notes, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [
    i.projectId,
    i.customerId,
    i.kind,
    i.notes,
    i.createdBy,
  ]);
  return rows[0]!.id;
}

export async function invoiceLines(db: Queryable, invoiceId: string): Promise<InvoiceLine[]> {
  const { rows } = await db.query<{ id: string; position: number; payment_item_id: string; description: string; amount_cents: string }>(
    'SELECT id, position, payment_item_id, description, amount_cents FROM invoice_lines WHERE invoice_id = $1 ORDER BY position',
    [invoiceId],
  );
  return rows.map((r) => ({ id: r.id, position: r.position, paymentItemId: r.payment_item_id, description: r.description, amountCents: Number(r.amount_cents) }));
}

/** Replaces a draft's lines and settings. */
export async function saveDraft(
  db: Queryable,
  id: string,
  d: { kind: InvoiceKind; dueDate: string | null; notes: string | null; lines: { paymentItemId: string; description: string; amountCents: number }[] },
): Promise<void> {
  await db.query('DELETE FROM invoice_lines WHERE invoice_id = $1', [id]);
  for (const [i, l] of d.lines.entries()) {
    await db.query('INSERT INTO invoice_lines (invoice_id, position, payment_item_id, description, amount_cents) VALUES ($1, $2, $3, $4, $5)', [id, i, l.paymentItemId, l.description, l.amountCents]);
  }
  await db.query('UPDATE invoices SET kind = $2, due_date = $3, notes = $4, total_cents = $5, updated_at = now() WHERE id = $1', [
    id,
    d.kind,
    d.dueDate,
    d.notes,
    d.lines.reduce((a, l) => a + l.amountCents, 0),
  ]);
}

export async function markIssued(db: Queryable, id: string, i: { number: number; issueDate: string; dueDate: string; billTo: BillTo; business: Record<string, unknown>; by: string }): Promise<void> {
  await db.query(
    `UPDATE invoices SET status = 'issued', number = $2, issue_date = $3, due_date = $4, bill_to = $5, business = $6, issued_at = now(), issued_by = $7, updated_at = now() WHERE id = $1`,
    [id, i.number, i.issueDate, i.dueDate, JSON.stringify(i.billTo), JSON.stringify(i.business), i.by],
  );
}

export async function markVoid(db: Queryable, id: string, by: string, reason: string): Promise<void> {
  await db.query(`UPDATE invoices SET status = 'void', voided_at = now(), voided_by = $2, void_reason = $3, updated_at = now() WHERE id = $1`, [id, by, reason]);
}

/** Per billing item: what issued invoices bill of it. */
export async function invoicedByItem(db: Queryable, projectId: string): Promise<Record<string, number>> {
  const { rows } = await db.query<{ payment_item_id: string; total: string }>(
    `SELECT l.payment_item_id, sum(l.amount_cents) AS total
       FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
      WHERE v.project_id = $1 AND v.status = 'issued'
      GROUP BY l.payment_item_id`,
    [projectId],
  );
  return Object.fromEntries(rows.map((r) => [r.payment_item_id, Number(r.total)]));
}

/** Per billing item: what open drafts bill of it (they don't count until issued, but new drafts leave it out). */
export async function draftedByItem(db: Queryable, projectId: string): Promise<Record<string, number>> {
  const { rows } = await db.query<{ payment_item_id: string; total: string }>(
    `SELECT l.payment_item_id, sum(l.amount_cents) AS total
       FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
      WHERE v.project_id = $1 AND v.status = 'draft'
      GROUP BY l.payment_item_id`,
    [projectId],
  );
  return Object.fromEntries(rows.map((r) => [r.payment_item_id, Number(r.total)]));
}

/** Per billing item: the issued invoice numbers that bill it. */
export async function invoiceNumbersByItem(db: Queryable, projectId: string): Promise<Record<string, number[]>> {
  const { rows } = await db.query<{ payment_item_id: string; numbers: number[] }>(
    `SELECT l.payment_item_id, array_agg(v.number ORDER BY v.number) AS numbers
       FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
      WHERE v.project_id = $1 AND v.status = 'issued'
      GROUP BY l.payment_item_id`,
    [projectId],
  );
  return Object.fromEntries(rows.map((r) => [r.payment_item_id, r.numbers]));
}

export async function insertInvoiceEvent(db: Queryable, e: { invoiceId: string; kind: InvoiceEventKind; actorId: string | null; meta?: RequestMeta; details?: Record<string, unknown> }): Promise<void> {
  await db.query('INSERT INTO invoice_events (invoice_id, kind, actor_user_id, ip, user_agent, details) VALUES ($1, $2, $3, $4::inet, $5, $6)', [
    e.invoiceId,
    e.kind,
    e.actorId,
    cleanIp(e.meta?.ip),
    e.meta?.userAgent?.slice(0, 300) ?? null,
    JSON.stringify(e.details ?? {}),
  ]);
}

export async function listInvoiceEvents(db: Queryable, invoiceId: string): Promise<InvoiceEvent[]> {
  const { rows } = await db.query<{ id: string; kind: InvoiceEventKind; occurred_at: Date; actor_user_id: string | null; actor_name: string | null; details: Record<string, unknown> }>(
    `SELECT e.id::text, e.kind, e.occurred_at, e.actor_user_id, u.full_name AS actor_name, e.details
       FROM invoice_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.invoice_id = $1 ORDER BY e.id DESC`,
    [invoiceId],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, occurredAt: r.occurred_at.toISOString(), actor: person(r.actor_user_id, r.actor_name), details: r.details }));
}

// ---------------------------------------------------------------------------
// Allocations, payments and receipts
// ---------------------------------------------------------------------------

export async function insertAllocation(db: Queryable, a: { paymentId: string; invoiceId: string; amountCents: number; by: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>('INSERT INTO payment_allocations (payment_id, invoice_id, amount_cents, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [
    a.paymentId,
    a.invoiceId,
    a.amountCents,
    a.by,
  ]);
  return rows[0]!.id;
}

/** Voids allocations (of a payment, or of an invoice); returns what was voided. */
export async function voidAllocations(db: Queryable, where: { paymentId?: string; invoiceId?: string; id?: string }, by: string, reason: string) {
  const [col, val] = where.id ? ['id', where.id] : where.paymentId ? ['payment_id', where.paymentId] : ['invoice_id', where.invoiceId];
  const { rows } = await db.query<{ id: string; payment_id: string; invoice_id: string; amount_cents: string }>(
    `UPDATE payment_allocations SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE ${col} = $1 AND voided_at IS NULL RETURNING id, payment_id, invoice_id, amount_cents`,
    [val, by, reason],
  );
  return rows.map((r) => ({ id: r.id, paymentId: r.payment_id, invoiceId: r.invoice_id, amountCents: Number(r.amount_cents) }));
}

export async function invoiceAllocations(db: Queryable, invoiceId: string): Promise<InvoiceAllocation[]> {
  const { rows } = await db.query<{
    id: string;
    payment_id: string;
    receipt_number: number;
    received_on: string;
    method: PaymentMethod;
    amount_cents: string;
    created_by: string;
    created_by_name: string;
    created_at: Date;
    voided_at: Date | null;
    void_reason: string | null;
  }>(
    `SELECT a.id, a.payment_id, r.number AS receipt_number, ${day('p.received_on')} AS received_on, p.method, a.amount_cents,
            a.created_by, u.full_name AS created_by_name, a.created_at, a.voided_at, a.void_reason
       FROM payment_allocations a
       JOIN project_payments p ON p.id = a.payment_id
       JOIN payment_receipts r ON r.payment_id = p.id
       JOIN users u ON u.id = a.created_by
      WHERE a.invoice_id = $1 ORDER BY a.created_at, a.id`,
    [invoiceId],
  );
  return rows.map((r) => ({
    id: r.id,
    paymentId: r.payment_id,
    receiptNumber: r.receipt_number,
    receivedOn: r.received_on,
    method: r.method,
    amountCents: Number(r.amount_cents),
    createdBy: { id: r.created_by, fullName: r.created_by_name },
    createdAt: r.created_at.toISOString(),
    voidedAt: r.voided_at?.toISOString() ?? null,
    voidReason: r.void_reason,
  }));
}

/** Payments of a project with what is still unallocated, oldest first (non-void only). */
export async function paymentsWithCredit(db: Queryable, projectId: string) {
  const { rows } = await db.query<{ id: string; amount_cents: string; allocated: string; received_on: string }>(
    `SELECT p.id, p.amount_cents, ${day('p.received_on')} AS received_on,
            coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = p.id AND a.voided_at IS NULL), 0) AS allocated
       FROM project_payments p WHERE p.project_id = $1 AND p.voided_at IS NULL ORDER BY p.received_on, p.recorded_at`,
    [projectId],
  );
  return rows.map((r) => ({ id: r.id, receivedOn: r.received_on, amountCents: Number(r.amount_cents), unallocatedCents: Number(r.amount_cents) - Number(r.allocated) }));
}

export async function insertReceipt(db: Queryable, paymentId: string, number: number): Promise<void> {
  await db.query('INSERT INTO payment_receipts (payment_id, number) VALUES ($1, $2)', [paymentId, number]);
}

export interface PaymentRow {
  id: string;
  receipt_number: number;
  project_id: string;
  project_number: number;
  project_title: string;
  project_status: ProjectStatus;
  customer_id: string;
  customer_number: number;
  customer_name: string;
  received_on: string;
  amount_cents: string;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  recorded_by: string;
  recorded_by_name: string;
  recorded_at: Date;
  voided_at: Date | null;
  void_reason: string | null;
  allocations: { invoiceId: string; invoiceNumber: number; amountCents: number; allocationId: string }[];
}

const SELECT_PAYMENT = `
  SELECT p.id, r.number AS receipt_number, p.project_id, pr.number AS project_number, pr.title AS project_title, pr.status AS project_status,
         c.id AS customer_id, c.number AS customer_number, c.name AS customer_name, ${day('p.received_on')} AS received_on, p.amount_cents,
         p.method, p.reference, p.note, p.recorded_by, rb.full_name AS recorded_by_name, p.recorded_at, p.voided_at, p.void_reason,
         coalesce((SELECT json_agg(json_build_object('invoiceId', a.invoice_id, 'invoiceNumber', v.number, 'amountCents', a.amount_cents, 'allocationId', a.id) ORDER BY v.number)
                     FROM payment_allocations a JOIN invoices v ON v.id = a.invoice_id WHERE a.payment_id = p.id AND a.voided_at IS NULL), '[]') AS allocations
    FROM project_payments p
    JOIN payment_receipts r ON r.payment_id = p.id
    JOIN projects pr ON pr.id = p.project_id
    JOIN customers c ON c.id = pr.customer_id
    JOIN users rb ON rb.id = p.recorded_by`;

export function toPaymentListItem(r: PaymentRow): PaymentListItem {
  const allocated = r.allocations.reduce((a, x) => a + Number(x.amountCents), 0);
  return {
    id: r.id,
    receiptNumber: r.receipt_number,
    project: { id: r.project_id, number: r.project_number, title: r.project_title, status: r.project_status },
    customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name },
    receivedOn: r.received_on,
    amountCents: Number(r.amount_cents),
    method: r.method,
    reference: r.reference,
    allocatedCents: allocated,
    unallocatedCents: r.voided_at ? 0 : Number(r.amount_cents) - allocated,
    allocations: r.allocations.map((a) => ({ ...a, amountCents: Number(a.amountCents) })),
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    recordedAt: r.recorded_at.toISOString(),
    voidedAt: r.voided_at?.toISOString() ?? null,
    voidReason: r.void_reason,
  };
}

export async function findPayment(db: Queryable, id: string): Promise<PaymentRow | null> {
  const { rows } = await db.query<PaymentRow>(`${SELECT_PAYMENT} WHERE p.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function listPaymentsAll(db: Queryable, f: { q?: string; customer?: string; project?: string; unallocated?: boolean; limit: number; offset: number }) {
  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  const filters: string[] = [];
  if (f.customer) filters.push(`x.customer_id = ${p(f.customer)}`);
  if (f.project) filters.push(`x.project_id = ${p(f.project)}`);
  if (f.unallocated) filters.push(`x.voided_at IS NULL AND x.amount_cents > (SELECT coalesce(sum(a.amount_cents), 0) FROM payment_allocations a WHERE a.payment_id = x.id AND a.voided_at IS NULL)`);
  if (f.q) {
    const like = p(`%${f.q.replace(/[\\%_]/g, '\\$&')}%`);
    const alternatives = [`x.customer_name ILIKE ${like}`, `x.reference ILIKE ${like}`];
    const number = /^(?:rct)?-?\s*(\d{1,9})$/i.exec(f.q)?.[1];
    if (number) alternatives.push(`x.receipt_number = ${p(Number(number))}`);
    filters.push(`(${alternatives.join(' OR ')})`);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  const { rows } = await db.query<PaymentRow & { full_count: number }>(
    `SELECT *, count(*) OVER()::int AS full_count FROM (${SELECT_PAYMENT}) x ${where} ORDER BY x.received_on DESC, x.receipt_number DESC LIMIT ${p(f.limit)} OFFSET ${p(f.offset)}`,
    params,
  );
  return { rows, total: rows[0]?.full_count ?? 0 };
}

/** Receipt numbers and allocated amounts for a project's payments. */
export async function paymentBilling(db: Queryable, projectId: string): Promise<Record<string, { receiptNumber: number; allocatedCents: number }>> {
  const { rows } = await db.query<{ id: string; number: number; allocated: string }>(
    `SELECT p.id, r.number, coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = p.id AND a.voided_at IS NULL), 0) AS allocated
       FROM project_payments p JOIN payment_receipts r ON r.payment_id = p.id WHERE p.project_id = $1`,
    [projectId],
  );
  return Object.fromEntries(rows.map((r) => [r.id, { receiptNumber: r.number, allocatedCents: Number(r.allocated) }]));
}

// ---------------------------------------------------------------------------
// Contract figures and statements
// ---------------------------------------------------------------------------

/** A project's contract, invoiced and paid totals. */
export async function contractFigures(db: Queryable, projectId: string) {
  const { rows } = await db.query<{ original: string; tax: string; approved: string; invoiced: string; paid: string }>(
    `SELECT p.original_contract_cents AS original,
            p.original_tax_cents + coalesce((SELECT sum(tax_cents) FROM change_orders WHERE project_id = p.id AND status = 'approved'), 0) AS tax,
            coalesce((SELECT sum(total_cents) FROM change_orders WHERE project_id = p.id AND status = 'approved'), 0) AS approved,
            coalesce((SELECT sum(total_cents) FROM invoices WHERE project_id = p.id AND status = 'issued'), 0) AS invoiced,
            coalesce((SELECT sum(amount_cents) FROM project_payments WHERE project_id = p.id AND voided_at IS NULL), 0) AS paid
       FROM projects p WHERE p.id = $1`,
    [projectId],
  );
  const r = rows[0]!;
  const revised = Number(r.original) + Number(r.approved);
  return {
    originalContractCents: Number(r.original),
    approvedChangeOrdersCents: Number(r.approved),
    revisedContractCents: revised,
    contractTaxCents: Number(r.tax),
    invoicedCents: Number(r.invoiced),
    notInvoicedCents: revised - Number(r.invoiced),
    paidCents: Number(r.paid),
    outstandingCents: revised - Number(r.paid),
  };
}

export async function customerStatementData(db: Queryable, customerId: string) {
  const { rows: invoices } = await db.query<{ id: string; number: number; project_number: number; issue_date: string; due_date: string; total_cents: string; paid: string }>(
    `SELECT i.id, i.number, p.number AS project_number, ${day('i.issue_date')} AS issue_date, ${day('i.due_date')} AS due_date, i.total_cents,
            coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.invoice_id = i.id AND a.voided_at IS NULL), 0) AS paid
       FROM invoices i JOIN projects p ON p.id = i.project_id
      WHERE i.customer_id = $1 AND i.status = 'issued' ORDER BY i.issue_date, i.number`,
    [customerId],
  );
  const { rows: payments } = await db.query<{ id: string; number: number; received_on: string; amount_cents: string; method: PaymentMethod; reference: string | null; project_number: number; allocated: string }>(
    `SELECT p.id, r.number, ${day('p.received_on')} AS received_on, p.amount_cents, p.method, p.reference, pr.number AS project_number,
            coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = p.id AND a.voided_at IS NULL), 0) AS allocated
       FROM project_payments p JOIN payment_receipts r ON r.payment_id = p.id JOIN projects pr ON pr.id = p.project_id
      WHERE pr.customer_id = $1 AND p.voided_at IS NULL ORDER BY p.received_on, r.number`,
    [customerId],
  );
  return {
    invoices: invoices.map((i) => ({ id: i.id, number: i.number, projectNumber: i.project_number, issueDate: i.issue_date, dueDate: i.due_date, totalCents: Number(i.total_cents), paidCents: Number(i.paid) })),
    payments: payments.map((p) => ({ id: p.id, receiptNumber: p.number, receivedOn: p.received_on, amountCents: Number(p.amount_cents), method: p.method, reference: p.reference, projectNumber: p.project_number })),
    allocatedCents: payments.reduce((a, p) => a + Number(p.allocated), 0),
  };
}

/** Open receivables across all customers, for the summary. */
export async function receivableInvoices(db: Queryable) {
  const { rows } = await db.query<{ id: string; customer_id: string; customer_number: number; customer_name: string; due_date: string; balance: string }>(
    `SELECT * FROM (
       SELECT i.id, i.customer_id, c.number AS customer_number, c.name AS customer_name, ${day('i.due_date')} AS due_date,
              i.total_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.invoice_id = i.id AND a.voided_at IS NULL), 0) AS balance
         FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'issued') x
      WHERE x.balance > 0`,
  );
  return rows.map((r) => ({ id: r.id, customer: { id: r.customer_id, number: r.customer_number, name: r.customer_name }, dueDate: r.due_date, balanceCents: Number(r.balance) }));
}

export async function totalUnallocatedCredit(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ credit: string }>(
    `SELECT coalesce(sum(p.amount_cents - coalesce((SELECT sum(a.amount_cents) FROM payment_allocations a WHERE a.payment_id = p.id AND a.voided_at IS NULL), 0)), 0) AS credit
       FROM project_payments p WHERE p.voided_at IS NULL`,
  );
  return Number(rows[0]!.credit);
}

export async function totalNotInvoiced(db: Queryable): Promise<number> {
  const { rows } = await db.query<{ total: string }>(
    `SELECT coalesce(sum(p.original_contract_cents
              + coalesce((SELECT sum(total_cents) FROM change_orders WHERE project_id = p.id AND status = 'approved'), 0)
              - coalesce((SELECT sum(total_cents) FROM invoices WHERE project_id = p.id AND status = 'issued'), 0)), 0) AS total
       FROM projects p WHERE p.status <> 'cancelled'`,
  );
  return Number(rows[0]!.total);
}
