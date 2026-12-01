/**
 * Invoices, allocations, receipts and statements (docs/INVOICES.md).
 * Invoices bill the project billing schedule and payments are allocated to
 * them: no revenue or payment is ever recorded here twice.
 */
import type pg from 'pg';
import {
  AGING_BUCKETS,
  addDays,
  agingBucket,
  billableItems,
  buildStatement,
  invoiceKindFor,
  invoiceNumber,
  isItemDue,
  projectNumber,
  receiptNumber,
  type AgingBucket,
  type BillTo,
  type BillableItem,
  type BillingSettings,
  type CustomerStatement,
  type InvoiceDetail,
  type InvoiceListResponse,
  type PaymentListItem,
  type PaymentListResponse,
  type ReceivablesSummary,
} from '@velluto/shared';
import { queryAll, withTransaction, type Queryable } from '../db/transaction.js';
import { recordAudit } from '../identity/audit.js';
import type { AuthContext, RequestMeta } from '../identity/service.js';
import { findCustomer } from '../customers/store.js';
import { getSettings } from '../estimates/store.js';
import { HttpError } from '../middleware/errors.js';
import { findProject, insertProjectEvent, listPaymentItems, projectRefsWhere, propertyFor } from '../projects/store.js';
import { applyCredit, recordAllocation } from './allocate.js';
import { renderInvoicePdf, renderReceiptPdf, renderStatementPdf } from './pdf.js';
import type { AllocationInput, BillingSettingsInput, InvoiceCreateInput, InvoiceDraftInput, InvoiceIssueInput } from './schemas.js';
import {
  contractFigures,
  customerStatementData,
  draftedByItem,
  findInvoice,
  findPayment,
  getBillingSettings,
  insertAllocation,
  insertInvoice,
  insertInvoiceEvent,
  invoiceAllocations,
  invoiceLines,
  invoiceMeta,
  invoicedByItem,
  listInvoiceEvents,
  listInvoices,
  listPaymentsAll,
  markIssued,
  markVoid,
  receivableInvoices,
  saveBillingSettings,
  saveDraft,
  takeNumber,
  toInvoiceListItem,
  toPaymentListItem,
  totalNotInvoiced,
  totalUnallocatedCredit,
  voidAllocations,
  type InvoiceListFilters,
  type InvoiceRow,
} from './store.js';

type Db = pg.PoolClient;
const REVIEW = 'Please review the highlighted fields.';
const invalid = (fieldErrors: Record<string, string>) => new HttpError(422, REVIEW, fieldErrors);
const actorOf = (auth: AuthContext) => ({ id: auth.user.id, email: auth.user.email });
const pgMessage = (err: unknown) => (typeof err === 'object' && err !== null && (err as { code?: string }).code === '23514' ? String((err as { message?: string }).message ?? '') : null);

export class InvoiceService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly options: { timeZone: string },
  ) {}

  private async today(db: Queryable): Promise<string> {
    const { rows } = await db.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE $1)::date, 'YYYY-MM-DD') AS d`, [this.options.timeZone]);
    return rows[0]!.d;
  }

  private async event(db: Db, invoiceId: string, kind: Parameters<typeof insertInvoiceEvent>[1]['kind'], auth: AuthContext, meta: RequestMeta, details: Record<string, unknown> = {}) {
    await insertInvoiceEvent(db, { invoiceId, kind, actorId: auth.user.id, meta, details });
  }

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  settings(): Promise<BillingSettings> {
    return getBillingSettings(this.pool);
  }

  async updateSettings(auth: AuthContext, input: BillingSettingsInput, meta: RequestMeta): Promise<BillingSettings> {
    return withTransaction(this.pool, async (db) => {
      const before = await getBillingSettings(db);
      await saveBillingSettings(db, { defaultDueDays: input.defaultDueDays, invoiceNotes: input.invoiceNotes ?? null, statementNotes: input.statementNotes ?? null }, auth.user.id);
      const after = await getBillingSettings(db);
      const changed = (['defaultDueDays', 'invoiceNotes', 'statementNotes'] as const).filter((k) => before[k] !== after[k]);
      if (changed.length) await recordAudit(db, { action: 'billing.settings_updated', actor: actorOf(auth), ...meta, details: { changed, defaultDueDays: after.defaultDueDays } });
      return after;
    });
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  async list(q: InvoiceListFilters): Promise<InvoiceListResponse> {
    const today = await this.today(this.pool);
    const { rows, total } = await listInvoices(this.pool, q, today);
    return { items: rows.map((r) => toInvoiceListItem(r, today)), total };
  }

  async get(id: string, db: Queryable = this.pool): Promise<InvoiceDetail> {
    const row = await findInvoice(db, id);
    if (!row) throw new HttpError(404, 'Invoice not found.');
    return this.detailOf(db, row);
  }

  private async billable(db: Queryable, projectId: string): Promise<BillableItem[]> {
    return (await this.billableWithDue(db, projectId, null)).billable;
  }

  /** Billable items, and (given today and the project's state) the ones due now. */
  private async billableWithDue(db: Queryable, projectId: string, when: { today: string; completed: boolean } | null): Promise<{ billable: BillableItem[]; due: Set<string> }> {
    const [items, invoiced] = await queryAll(db, [() => listPaymentItems(db, projectId), () => invoicedByItem(db, projectId)]);
    const billable = billableItems(
      items.map((i) => ({ id: i.id, position: i.position, label: i.label, kind: i.kind, amountCents: Number(i.amount_cents), withFinal: i.co_billing === 'with_final' })),
      invoiced,
    );
    const due = new Set(
      when ? items.filter((i) => isItemDue({ kind: i.kind, dueOn: i.due_on, milestoneCompleted: i.milestone_completed, billing: i.co_billing }, when.today, when.completed).due).map((i) => i.id) : [],
    );
    return { billable, due };
  }

  private async billToFor(db: Queryable, row: { customer_id: string; project_id: string }): Promise<BillTo> {
    const [customer, project] = await queryAll(db, [() => findCustomer(db, row.customer_id), () => findProject(db, row.project_id)]);
    const property = await propertyFor(db, project?.property_id ?? null);
    return {
      name: customer!.name,
      companyName: customer!.company_name,
      email: customer!.email,
      phone: customer!.phone,
      address: customer!.billing_address ?? property?.address ?? null,
    };
  }

  private async detailOf(db: Queryable, row: InvoiceRow): Promise<InvoiceDetail> {
    const today = await this.today(db);
    const [lines, allocations, events, billable, contract] = await queryAll(db, [
      () => invoiceLines(db, row.id),
      () => invoiceAllocations(db, row.id),
      () => listInvoiceEvents(db, row.id),
      () => this.billable(db, row.project_id),
      () => contractFigures(db, row.project_id),
    ]);
    const problems: string[] = [];
    if (row.status === 'draft') {
      if (row.project_status === 'cancelled') problems.push('The project was cancelled.');
      if (!lines.length) problems.push('Add at least one line.');
      for (const l of lines) {
        const item = billable.find((b) => b.paymentItemId === l.paymentItemId);
        if (!item) continue;
        if (Math.sign(l.amountCents) !== Math.sign(item.amountCents) || Math.abs(l.amountCents) > Math.abs(item.remainingCents)) {
          problems.push(`"${item.label}" has ${item.remainingCents === 0 ? 'already been invoiced in full' : `only ${(item.remainingCents / 100).toFixed(2)} left to invoice`}.`);
        }
      }
      if (lines.reduce((a, l) => a + l.amountCents, 0) < 0) problems.push('The credits are larger than the charges. Add the charge they apply to.');
    }
    return {
      ...toInvoiceListItem(row, today),
      ...invoiceMeta(row),
      lines,
      notes: row.notes,
      billTo: row.bill_to ?? (row.status === 'draft' ? await this.billToFor(db, row) : null),
      allocations,
      billable,
      contract,
      problems,
      issuedAt: row.issued_at?.toISOString() ?? null,
      voidedAt: row.voided_at?.toISOString() ?? null,
      voidReason: row.void_reason,
      events,
    };
  }

  async summary(): Promise<ReceivablesSummary> {
    const today = await this.today(this.pool);
    const [open, credit, notInvoiced] = await Promise.all([receivableInvoices(this.pool), totalUnallocatedCredit(this.pool), totalNotInvoiced(this.pool)]);
    const aging = Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0])) as Record<AgingBucket, number>;
    const byCustomer = new Map<string, ReceivablesSummary['customers'][number]>();
    let overdue = 0;
    let overdueCount = 0;
    for (const i of open) {
      const bucket = agingBucket(i.dueDate, today);
      aging[bucket] += i.balanceCents;
      const late = bucket !== 'current';
      if (late) {
        overdue += i.balanceCents;
        overdueCount++;
      }
      const c = byCustomer.get(i.customer.id) ?? { customer: i.customer, receivableCents: 0, overdueCents: 0, oldestDueDate: null };
      c.receivableCents += i.balanceCents;
      if (late) c.overdueCents += i.balanceCents;
      if (!c.oldestDueDate || i.dueDate < c.oldestDueDate) c.oldestDueDate = i.dueDate;
      byCustomer.set(i.customer.id, c);
    }
    return {
      asOf: today,
      receivableCents: open.reduce((a, i) => a + i.balanceCents, 0),
      overdueCents: overdue,
      aging,
      openInvoices: open.length,
      overdueInvoices: overdueCount,
      unallocatedCreditCents: credit,
      notInvoicedCents: notInvoiced,
      customers: [...byCustomer.values()].sort((a, b) => b.overdueCents - a.overdueCents || b.receivableCents - a.receivableCents),
    };
  }

  // ---------------------------------------------------------------------------
  // Drafts
  // ---------------------------------------------------------------------------

  /** A draft billing what's chosen: given items, or the next item due, or everything left (final). */
  async create(auth: AuthContext, projectId: string, input: InvoiceCreateInput, meta: RequestMeta): Promise<InvoiceDetail> {
    const id = await withTransaction(this.pool, async (db) => {
      const project = await findProject(db, projectId, { forUpdate: true });
      if (!project) throw new HttpError(404, 'Project not found.');
      if (project.status === 'cancelled') throw new HttpError(409, `${projectNumber(project.number)} was cancelled; it isn't invoiced.`);
      const { billable, due } = await this.billableWithDue(db, projectId, { today: await this.today(db), completed: project.status === 'completed' });
      // Choosing automatically leaves out what other drafts already bill.
      const drafted = await draftedByItem(db, projectId);
      const open = billable
        .map((b) => ({ ...b, remainingCents: Math.sign(b.remainingCents) === Math.sign(b.remainingCents - (drafted[b.paymentItemId] ?? 0)) ? b.remainingCents - (drafted[b.paymentItemId] ?? 0) : 0 }))
        .filter((b) => b.remainingCents !== 0);
      let chosen: BillableItem[];
      if (input.final) chosen = open;
      else if (input.paymentItemIds) {
        chosen = input.paymentItemIds.map((pid) => {
          const item = billable.find((b) => b.paymentItemId === pid);
          if (!item) throw invalid({ paymentItemIds: "Choose items of this project's billing schedule." });
          if (item.remainingCents === 0) throw invalid({ paymentItemIds: `"${item.label}" has already been invoiced in full.` });
          return item;
        });
      } else {
        // The earliest item due now (a deposit, a reached milestone, a change order on approval), else the next in the schedule.
        const candidates = open.filter((b) => !b.withFinal && b.remainingCents > 0);
        const next = candidates.find((b) => due.has(b.paymentItemId)) ?? candidates[0] ?? null;
        chosen = next ? [next] : open;
      }
      if (!chosen.length) {
        throw new HttpError(409, billable.some((b) => b.remainingCents !== 0) ? 'Everything left to invoice is already on a draft. Issue or void that draft first.' : `Everything on ${projectNumber(project.number)}'s billing schedule has been invoiced.`);
      }
      const settings = await getBillingSettings(db);
      const invoiceId = await insertInvoice(db, { projectId, customerId: project.customer_id, kind: invoiceKindFor(chosen), notes: input.notes ?? settings.invoiceNotes, createdBy: auth.user.id });
      await saveDraft(db, invoiceId, {
        kind: invoiceKindFor(chosen),
        dueDate: null,
        notes: input.notes ?? settings.invoiceNotes,
        lines: chosen.map((b) => ({ paymentItemId: b.paymentItemId, description: b.label, amountCents: b.remainingCents })),
      });
      await this.event(db, invoiceId, 'created', auth, meta, { project: projectNumber(project.number), lines: chosen.length, totalCents: chosen.reduce((a, b) => a + b.remainingCents, 0) });
      return invoiceId;
    });
    return this.get(id);
  }

  async save(auth: AuthContext, id: string, input: InvoiceDraftInput, meta: RequestMeta): Promise<InvoiceDetail> {
    await withTransaction(this.pool, async (db) => {
      const row = await this.lockDraft(db, id);
      const billable = await this.billable(db, row.project_id);
      for (const [i, l] of input.lines.entries()) {
        const item = billable.find((b) => b.paymentItemId === l.paymentItemId);
        if (!item) throw invalid({ [`lines.${i}.paymentItemId`]: "Choose an item of this project's billing schedule." });
        if (Math.sign(l.amountCents) !== Math.sign(item.amountCents) || Math.abs(l.amountCents) > Math.abs(item.remainingCents)) {
          throw invalid({ [`lines.${i}.amountCents`]: item.remainingCents === 0 ? `"${item.label}" has already been invoiced in full.` : `Bill at most ${(Math.abs(item.remainingCents) / 100).toFixed(2)} of "${item.label}".` });
        }
      }
      if (input.dueDate && row.issue_date && input.dueDate < row.issue_date) throw invalid({ dueDate: 'The due date must be on or after the issue date.' });
      const kind = invoiceKindFor(input.lines.map((l) => billable.find((b) => b.paymentItemId === l.paymentItemId)!));
      await saveDraft(db, id, { kind, dueDate: input.dueDate ?? null, notes: input.notes ?? null, lines: input.lines });
      await this.event(db, id, 'saved', auth, meta, { lines: input.lines.length, totalCents: input.lines.reduce((a, l) => a + l.amountCents, 0) });
    });
    return this.get(id);
  }

  private async lockDraft(db: Db, id: string): Promise<InvoiceRow> {
    const row = await findInvoice(db, id, { forUpdate: true });
    if (!row) throw new HttpError(404, 'Invoice not found.');
    if (row.status !== 'draft') throw new HttpError(409, `${invoiceNumber(row.number)} was ${row.status === 'void' ? 'voided' : 'issued'} and can't be changed.`);
    return row;
  }

  // ---------------------------------------------------------------------------
  // Issue and void
  // ---------------------------------------------------------------------------

  async issue(auth: AuthContext, id: string, input: InvoiceIssueInput, meta: RequestMeta): Promise<InvoiceDetail> {
    try {
      await withTransaction(this.pool, async (db) => {
        const row = await this.lockDraft(db, id);
        await findProject(db, row.project_id, { forUpdate: true });
        const detail = await this.detailOf(db, row);
        if (detail.problems.length) throw new HttpError(422, detail.problems[0]!, { problems: detail.problems.join('\n') });
        const today = await this.today(db);
        const issueDate = input.issueDate ?? today;
        if (issueDate > today) throw invalid({ issueDate: "An invoice can't be issued in the future." });
        const settings = await getBillingSettings(db);
        const dueDate = input.dueDate ?? detail.dueDate ?? addDays(issueDate, settings.defaultDueDays ?? 0);
        if (dueDate < issueDate) throw invalid({ dueDate: 'The due date must be on or after the issue date.' });
        const business = await getSettings(db);
        const number = await takeNumber(db, 'invoice');
        await markIssued(db, id, {
          number,
          issueDate,
          dueDate,
          billTo: await this.billToFor(db, row),
          business: {
            businessName: business.businessName,
            tagline: business.tagline,
            address: business.address,
            phone: business.phone,
            email: business.email,
            website: business.website,
            licenseNumber: business.licenseNumber,
          },
          by: auth.user.id,
        });
        const details = { number, invoice: invoiceNumber(number), kind: row.kind, totalCents: Number(row.total_cents), issueDate, dueDate, project: projectNumber(row.project_number) };
        await this.event(db, id, 'issued', auth, meta, details);
        await insertProjectEvent(db, { projectId: row.project_id, kind: 'invoice_issued', actorId: auth.user.id, meta, details });
        await recordAudit(db, { action: 'invoice.issued', actor: actorOf(auth), ...meta, details: { invoiceId: id, ...details } });
        // Credit the customer already paid goes to the new invoice.
        await applyCredit(db, { projectId: row.project_id, actorId: auth.user.id, meta, firstInvoiceId: id });
      });
    } catch (err) {
      const message = pgMessage(err);
      if (message?.includes('invoiced beyond')) throw new HttpError(409, `${message.charAt(0).toUpperCase()}${message.slice(1)}. Another invoice was issued for it.`);
      throw err;
    }
    return this.get(id);
  }

  /** Voids an invoice. Payments applied to it become unallocated credit again. A draft voided this way never gets a number. */
  async void(auth: AuthContext, id: string, reason: string, meta: RequestMeta): Promise<InvoiceDetail> {
    await withTransaction(this.pool, async (db) => {
      const row = await findInvoice(db, id, { forUpdate: true });
      if (!row) throw new HttpError(404, 'Invoice not found.');
      if (row.status === 'void') throw new HttpError(409, 'This invoice is already void.');
      const released = row.status === 'issued' ? await voidAllocations(db, { invoiceId: id }, auth.user.id, `${invoiceNumber(row.number)} voided: ${reason}`.slice(0, 500)) : [];
      for (const a of released) {
        const details = { allocationId: a.id, paymentId: a.paymentId, amountCents: a.amountCents, invoice: invoiceNumber(row.number), reason: 'Invoice voided' };
        await this.event(db, id, 'allocation_voided', auth, meta, details);
        await insertProjectEvent(db, { projectId: row.project_id, kind: 'allocation_voided', actorId: auth.user.id, meta, details });
      }
      await markVoid(db, id, auth.user.id, reason);
      const details = { invoice: invoiceNumber(row.number), reason, from: row.status, releasedCents: released.reduce((a, r) => a + r.amountCents, 0) };
      await this.event(db, id, 'voided', auth, meta, details);
      if (row.status === 'issued') {
        await insertProjectEvent(db, { projectId: row.project_id, kind: 'invoice_voided', actorId: auth.user.id, meta, details });
        await recordAudit(db, { action: 'invoice.voided', actor: actorOf(auth), ...meta, details: { invoiceId: id, ...details } });
      }
    });
    return this.get(id);
  }

  async pdf(auth: AuthContext, id: string, meta: RequestMeta): Promise<{ buffer: Buffer; filename: string }> {
    const detail = await this.get(id);
    const row = (await findInvoice(this.pool, id))!;
    const business = (row.business as Parameters<typeof renderInvoicePdf>[0]['business'] | null) ?? (await getSettings(this.pool));
    const buffer = await renderInvoicePdf({ invoice: detail, business, projectNumber: row.project_number, projectTitle: row.project_title, timeZone: this.options.timeZone, today: await this.today(this.pool) });
    await withTransaction(this.pool, (db) => this.event(db, id, 'pdf_generated', auth, meta, { status: detail.status, bytes: buffer.length }));
    return { buffer, filename: `Velluto-Invoice-${detail.number ? invoiceNumber(detail.number) : 'DRAFT'}${detail.status === 'void' ? '-VOID' : ''}.pdf` };
  }

  // ---------------------------------------------------------------------------
  // Payments, allocations and receipts
  // ---------------------------------------------------------------------------

  async payments(q: { q?: string; customer?: string; project?: string; unallocated?: string; limit: number; offset: number }): Promise<PaymentListResponse> {
    const { rows, total } = await listPaymentsAll(this.pool, { ...q, unallocated: q.unallocated === 'true' });
    return { items: rows.map(toPaymentListItem), total };
  }

  async payment(id: string, db: Queryable = this.pool): Promise<PaymentListItem> {
    const row = await findPayment(db, id);
    if (!row) throw new HttpError(404, 'Payment not found.');
    return toPaymentListItem(row);
  }

  /** Applies a payment's unallocated credit to an issued invoice of its project. */
  async allocate(auth: AuthContext, paymentId: string, input: AllocationInput, meta: RequestMeta): Promise<PaymentListItem> {
    await withTransaction(this.pool, async (db) => {
      const pay = await findPayment(db, paymentId);
      if (!pay) throw new HttpError(404, 'Payment not found.');
      if (pay.voided_at) throw new HttpError(409, 'This payment is void.');
      const inv = await findInvoice(db, input.invoiceId, { forUpdate: true });
      if (!inv || inv.project_id !== pay.project_id) throw invalid({ invoiceId: "Choose an invoice of the payment's project." });
      if (inv.status !== 'issued') throw invalid({ invoiceId: 'Payments are applied to issued invoices only.' });
      const unallocated = toPaymentListItem(pay).unallocatedCents;
      const balance = Number(inv.total_cents) - Number(inv.paid_cents);
      const amount = input.amountCents ?? Math.min(unallocated, balance);
      if (amount <= 0 || amount > unallocated) throw invalid({ amountCents: unallocated <= 0 ? 'This payment is fully applied.' : `Apply at most ${(unallocated / 100).toFixed(2)}.` });
      if (amount > balance) throw invalid({ amountCents: `${invoiceNumber(inv.number)} has ${(balance / 100).toFixed(2)} left to pay.` });
      const allocationId = await insertAllocation(db, { paymentId, invoiceId: inv.id, amountCents: amount, by: auth.user.id });
      await recordAllocation(db, { allocationId, paymentId, invoiceId: inv.id, invoiceNumber: inv.number!, amountCents: amount }, { projectId: pay.project_id, actorId: auth.user.id, meta }, pay.receipt_number);
      await recordAudit(db, { action: 'payment.allocated', actor: actorOf(auth), ...meta, details: { paymentId, receipt: receiptNumber(pay.receipt_number), invoice: invoiceNumber(inv.number), amountCents: amount } });
    });
    return this.payment(paymentId);
  }

  async unallocate(auth: AuthContext, paymentId: string, allocationId: string, reason: string, meta: RequestMeta): Promise<PaymentListItem> {
    await withTransaction(this.pool, async (db) => {
      const pay = await findPayment(db, paymentId);
      if (!pay) throw new HttpError(404, 'Payment not found.');
      const [a] = await voidAllocations(db, { id: allocationId }, auth.user.id, reason);
      if (!a || a.paymentId !== paymentId) throw new HttpError(404, 'This allocation is not active on the payment.');
      const inv = (await findInvoice(db, a.invoiceId))!;
      const details = { allocationId, paymentId, amountCents: a.amountCents, invoice: invoiceNumber(inv.number), receipt: receiptNumber(pay.receipt_number), reason };
      await this.event(db, a.invoiceId, 'allocation_voided', auth, meta, details);
      await insertProjectEvent(db, { projectId: pay.project_id, kind: 'allocation_voided', actorId: auth.user.id, meta, details });
      await recordAudit(db, { action: 'payment.unallocated', actor: actorOf(auth), ...meta, details });
    });
    return this.payment(paymentId);
  }

  async receiptPdf(auth: AuthContext, paymentId: string, meta: RequestMeta): Promise<{ buffer: Buffer; filename: string }> {
    const payment = await this.payment(paymentId);
    const row = (await findPayment(this.pool, paymentId))!;
    const [business, contract, billTo] = await Promise.all([getSettings(this.pool), contractFigures(this.pool, payment.project.id), this.billToFor(this.pool, { customer_id: row.customer_id, project_id: row.project_id })]);
    const buffer = await renderReceiptPdf({ payment, note: row.note, business, contract, billTo, timeZone: this.options.timeZone });
    await withTransaction(this.pool, (db) =>
      insertProjectEvent(db, { projectId: payment.project.id, kind: 'pdf_generated', actorId: auth.user.id, meta, details: { receipt: receiptNumber(payment.receiptNumber), bytes: buffer.length } }),
    );
    return { buffer, filename: `Velluto-Receipt-${receiptNumber(payment.receiptNumber)}${payment.voidedAt ? '-VOID' : ''}.pdf` };
  }

  // ---------------------------------------------------------------------------
  // Statements
  // ---------------------------------------------------------------------------

  async statement(customerId: string, q: { from?: string; to?: string }): Promise<CustomerStatement> {
    const customer = await findCustomer(this.pool, customerId);
    if (!customer) throw new HttpError(404, 'Customer not found.');
    const today = await this.today(this.pool);
    const to = q.to && q.to < today ? q.to : today;
    const from = q.from ?? addDays(to, -89);
    if (from > to) throw invalid({ from: 'The period must end after it starts.' });
    const [data, refs, settings] = await Promise.all([customerStatementData(this.pool, customerId), projectRefsWhere(this.pool, 'customer_id', customerId), getBillingSettings(this.pool)]);
    const built = buildStatement({ ...data, from, to });
    const projects = await Promise.all(refs.filter((p) => p.status !== 'cancelled').map(async (p) => ({ ...p, ...(await contractFigures(this.pool, p.id)) })));
    return {
      ...built,
      customer: { id: customer.id, number: customer.number, name: customer.name, email: customer.email, phone: customer.phone, address: customer.billing_address },
      from,
      to,
      generatedAt: new Date().toISOString(),
      projects,
      notes: settings.statementNotes,
    };
  }

  async statementPdf(auth: AuthContext, customerId: string, q: { from?: string; to?: string }, meta: RequestMeta): Promise<{ buffer: Buffer; filename: string }> {
    const statement = await this.statement(customerId, q);
    const business = await getSettings(this.pool);
    const buffer = await renderStatementPdf({ statement, business, timeZone: this.options.timeZone });
    await recordAudit(this.pool, {
      action: 'statement.generated',
      actor: actorOf(auth),
      ...meta,
      details: { customerId, customer: statement.customer.name, from: statement.from, to: statement.to, closingBalanceCents: statement.closingBalanceCents },
    });
    return { buffer, filename: `Velluto-Statement-C-${statement.customer.number}-${statement.to}.pdf` };
  }
}

