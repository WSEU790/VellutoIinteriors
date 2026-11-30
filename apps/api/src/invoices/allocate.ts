/**
 * Applying recorded payments to issued invoices (docs/INVOICES.md). Used when
 * a payment is recorded and when an invoice is issued, so credit the
 * customer already paid is applied to new invoices. Call inside the
 * transaction that changes the payment or the invoice.
 */
import { invoiceNumber, receiptNumber } from '@velluto/shared';
import type { Queryable } from '../db/transaction.js';
import type { RequestMeta } from '../identity/service.js';
import { insertProjectEvent } from '../projects/store.js';
import { insertAllocation, insertInvoiceEvent, openProjectInvoices, paymentsWithCredit } from './store.js';

export interface Applied {
  allocationId: string;
  paymentId: string;
  invoiceId: string;
  invoiceNumber: number;
  amountCents: number;
}

/**
 * Applies the project's unallocated payments to its open invoices, oldest
 * first on both sides. With `paymentId`, only that payment; with
 * `firstInvoiceId`, that invoice is paid before the others.
 */
export async function applyCredit(
  db: Queryable,
  ctx: { projectId: string; actorId: string; meta: RequestMeta; paymentId?: string; firstInvoiceId?: string | null; receiptNumbers?: Record<string, number> },
): Promise<Applied[]> {
  const invoices = (await openProjectInvoices(db, ctx.projectId)).map((i) => ({ id: i.id, number: i.number!, balance: Number(i.total_cents) - Number(i.paid_cents) }));
  if (ctx.firstInvoiceId) invoices.sort((a, b) => (a.id === ctx.firstInvoiceId ? -1 : b.id === ctx.firstInvoiceId ? 1 : 0));
  const payments = (await paymentsWithCredit(db, ctx.projectId)).filter((p) => p.unallocatedCents > 0 && (!ctx.paymentId || p.id === ctx.paymentId));
  const applied: Applied[] = [];
  for (const p of payments) {
    let left = p.unallocatedCents;
    for (const inv of invoices) {
      if (left <= 0) break;
      if (inv.balance <= 0) continue;
      const take = Math.min(left, inv.balance);
      const allocationId = await insertAllocation(db, { paymentId: p.id, invoiceId: inv.id, amountCents: take, by: ctx.actorId });
      inv.balance -= take;
      left -= take;
      applied.push({ allocationId, paymentId: p.id, invoiceId: inv.id, invoiceNumber: inv.number, amountCents: take });
    }
  }
  for (const a of applied) await recordAllocation(db, a, ctx, ctx.receiptNumbers?.[a.paymentId]);
  return applied;
}

/** The invoice and project trail entries for an applied allocation. */
export async function recordAllocation(db: Queryable, a: Applied, ctx: { projectId: string; actorId: string; meta: RequestMeta }, receipt?: number) {
  const details = { allocationId: a.allocationId, paymentId: a.paymentId, amountCents: a.amountCents, invoice: invoiceNumber(a.invoiceNumber), ...(receipt ? { receipt: receiptNumber(receipt) } : {}) };
  await insertInvoiceEvent(db, { invoiceId: a.invoiceId, kind: 'allocation_added', actorId: ctx.actorId, meta: ctx.meta, details });
  await insertProjectEvent(db, { projectId: ctx.projectId, kind: 'allocation_added', actorId: ctx.actorId, meta: ctx.meta, details });
}
