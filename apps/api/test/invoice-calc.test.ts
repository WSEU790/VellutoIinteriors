import { describe, expect, it } from 'vitest';
import {
  addDays,
  agingBucket,
  allocateOldestFirst,
  billableItems,
  buildStatement,
  daysBetween,
  hasPermission,
  invoiceBalance,
  invoiceKindFor,
  invoiceNumber,
  receiptNumber,
  ROLES,
  type StatementInvoice,
  type StatementPayment,
} from '@velluto/shared';

describe('dates and aging', () => {
  it('counts whole days across months and years', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3);
    expect(daysBetween('2027-03-01', '2027-02-27')).toBe(-2);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
  });

  it('puts invoices in aging buckets by days past due', () => {
    const asOf = '2027-04-30';
    expect(agingBucket('2027-04-30', asOf)).toBe('current');
    expect(agingBucket('2027-05-15', asOf)).toBe('current');
    expect(agingBucket('2027-04-29', asOf)).toBe('days_1_30');
    expect(agingBucket('2027-03-31', asOf)).toBe('days_1_30');
    expect(agingBucket('2027-03-30', asOf)).toBe('days_31_60');
    expect(agingBucket('2027-01-30', asOf)).toBe('days_61_90');
    expect(agingBucket('2027-01-29', asOf)).toBe('days_over_90');
  });
});

describe('invoice balances', () => {
  const inv = (status: 'draft' | 'issued' | 'void', paidCents: number, dueDate = '2027-01-15') => invoiceBalance({ status, totalCents: 100_000, paidCents, dueDate }, '2027-01-20');
  it('derives open, part paid, paid and overdue from payments and the due date', () => {
    expect(inv('issued', 0, '2027-01-25')).toEqual({ state: 'open', paidCents: 0, balanceCents: 100_000, daysOverdue: 0 });
    expect(inv('issued', 40_000, '2027-01-25')).toEqual({ state: 'partly_paid', paidCents: 40_000, balanceCents: 60_000, daysOverdue: 0 });
    expect(inv('issued', 40_000)).toEqual({ state: 'overdue', paidCents: 40_000, balanceCents: 60_000, daysOverdue: 5 });
    expect(inv('issued', 100_000)).toEqual({ state: 'paid', paidCents: 100_000, balanceCents: 0, daysOverdue: 0 });
    // Drafts and void invoices owe nothing.
    expect(inv('draft', 0)).toMatchObject({ state: 'draft', balanceCents: 0 });
    expect(inv('void', 0)).toMatchObject({ state: 'void', balanceCents: 0 });
    expect(invoiceNumber(1001)).toBe('INV-1001');
    expect(invoiceNumber(null)).toBe('Draft');
    expect(receiptNumber(1003)).toBe('RCT-1003');
  });
});

describe('what can still be invoiced', () => {
  const items = [
    { id: 'dep', position: 0, label: 'Deposit', kind: 'deposit' as const, amountCents: 1_446_150 },
    { id: 'prog', position: 1, label: 'Cabinet delivery', kind: 'progress' as const, amountCents: 1_928_200 },
    { id: 'fin', position: 2, label: 'Final payment', kind: 'final' as const, amountCents: 1_446_150 },
    { id: 'co1', position: 3, label: 'CO-1', kind: 'change_order' as const, amountCents: 233_550 },
    { id: 'co2', position: 4, label: 'CO-2 credit', kind: 'change_order' as const, amountCents: -321_000 },
    { id: 'co3', position: 5, label: 'CO-3', kind: 'change_order' as const, amountCents: 50_000, withFinal: true },
  ];

  it('shows each billing item with what is invoiced and what remains, and which belong on the final invoice', () => {
    const b = billableItems(items, { dep: 1_446_150, prog: 900_000 });
    expect(b.map((i) => [i.paymentItemId, i.remainingCents, i.withFinal])).toEqual([
      ['dep', 0, false],
      ['prog', 1_028_200, false],
      ['fin', 1_446_150, true],
      ['co1', 233_550, false],
      ['co2', -321_000, true],
      ['co3', 50_000, true],
    ]);
    // Everything invoiced, the revised contract is fully billed.
    const total = items.reduce((a, i) => a + i.amountCents, 0);
    const done = billableItems(items, Object.fromEntries(items.map((i) => [i.id, i.amountCents])));
    expect(done.every((i) => i.remainingCents === 0)).toBe(true);
    expect(done.reduce((a, i) => a + i.invoicedCents, 0)).toBe(total);
  });

  it('names the invoice after what it bills', () => {
    expect(invoiceKindFor([{ kind: 'deposit', amountCents: 1 }])).toBe('deposit');
    expect(invoiceKindFor([{ kind: 'progress', amountCents: 1 }])).toBe('progress');
    expect(invoiceKindFor([{ kind: 'change_order', amountCents: 1 }])).toBe('change_order');
    expect(invoiceKindFor([{ kind: 'final', amountCents: 1 }, { kind: 'change_order', amountCents: -5 }])).toBe('final');
    expect(invoiceKindFor([{ kind: 'deposit', amountCents: 1 }, { kind: 'progress', amountCents: 1 }])).toBe('progress');
  });
});

describe('allocation', () => {
  it('pays the oldest open invoices first and keeps the rest as credit', () => {
    const r = allocateOldestFirst(250_000, [
      { id: 'b', issueDate: '2027-02-01', number: 1002, balanceCents: 200_000 },
      { id: 'a', issueDate: '2027-01-10', number: 1001, balanceCents: 100_000 },
      { id: 'paid', issueDate: '2027-01-05', number: 1000, balanceCents: 0 },
    ]);
    expect(r).toEqual({ allocations: [{ invoiceId: 'a', amountCents: 100_000 }, { invoiceId: 'b', amountCents: 150_000 }], unallocatedCents: 0 });
    expect(allocateOldestFirst(50_000, [])).toEqual({ allocations: [], unallocatedCents: 50_000 });
    expect(allocateOldestFirst(350_000, [{ id: 'a', issueDate: '2027-01-10', number: 1001, balanceCents: 100_000 }]).unallocatedCents).toBe(250_000);
  });
});

describe('statements', () => {
  const invoices: StatementInvoice[] = [
    { id: 'i1', number: 1001, projectNumber: 1001, issueDate: '2026-12-01', dueDate: '2026-12-01', totalCents: 1_446_150, paidCents: 1_446_150 },
    { id: 'i2', number: 1002, projectNumber: 1001, issueDate: '2027-01-15', dueDate: '2027-01-29', totalCents: 1_928_200, paidCents: 1_000_000 },
    { id: 'i3', number: 1003, projectNumber: 1001, issueDate: '2027-03-20', dueDate: '2027-04-03', totalCents: 1_358_700, paidCents: 0 },
  ];
  const payments: StatementPayment[] = [
    { id: 'p1', receiptNumber: 1001, receivedOn: '2026-12-03', amountCents: 1_446_150, method: 'check', reference: 'Check 1042', projectNumber: 1001 },
    { id: 'p2', receiptNumber: 1002, receivedOn: '2027-02-10', amountCents: 1_000_000, method: 'ach', reference: null, projectNumber: 1001 },
    { id: 'p3', receiptNumber: 1003, receivedOn: '2027-03-25', amountCents: 20_000, method: 'card', reference: null, projectNumber: 1001 },
  ];

  it('rolls an opening balance forward through the period, with aging at the statement date', () => {
    const s = buildStatement({ invoices, payments, allocatedCents: 2_446_150, from: '2027-01-01', to: '2027-03-31' });
    // Before the period: 14,461.50 invoiced and paid.
    expect(s.openingBalanceCents).toBe(0);
    expect(s.entries.map((e) => [e.date, e.reference, e.amountCents, e.balanceCents])).toEqual([
      ['2027-01-15', 'INV-1002', 1_928_200, 1_928_200],
      ['2027-02-10', 'RCT-1002', -1_000_000, 928_200],
      ['2027-03-20', 'INV-1003', 1_358_700, 2_286_900],
      ['2027-03-25', 'RCT-1003', -20_000, 2_266_900],
    ]);
    expect(s).toMatchObject({ invoicedCents: 3_286_900, paidCents: 1_020_000, closingBalanceCents: 2_266_900, unallocatedCreditCents: 20_000 });
    // Open invoices at March 31: INV-1002 is 61 days late, INV-1003 not yet due.
    expect(s.openInvoices.map((i) => [i.number, i.balanceCents, i.bucket, i.daysOverdue])).toEqual([
      [1002, 928_200, 'days_61_90', 61],
      [1003, 1_358_700, 'current', 0],
    ]);
    expect(s.aging).toEqual({ current: 1_358_700, days_1_30: 0, days_31_60: 0, days_61_90: 928_200, days_over_90: 0 });
    // The closing balance is the open invoices less the unallocated credit.
    expect(s.closingBalanceCents).toBe(928_200 + 1_358_700 - 20_000);
  });

  it('carries earlier activity into the opening balance', () => {
    const s = buildStatement({ invoices, payments, allocatedCents: 2_446_150, from: '2027-03-01', to: '2027-03-31' });
    expect(s.openingBalanceCents).toBe(1_446_150 + 1_928_200 - 1_446_150 - 1_000_000);
    expect(s.entries.map((e) => e.reference)).toEqual(['INV-1003', 'RCT-1003']);
    expect(s.closingBalanceCents).toBe(2_266_900);
  });
});

describe('invoice permissions', () => {
  it('matches the permission table in docs/INVOICES.md', () => {
    const table = {
      'invoices:read': { owner: true, admin: true, sales: true, project_manager: true, field: false, bookkeeper: true },
      'invoices:write': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: true },
      'payments:write': { owner: true, admin: true, sales: false, project_manager: false, field: false, bookkeeper: true },
    } as const;
    for (const [permission, roles] of Object.entries(table)) {
      for (const role of ROLES) expect(hasPermission(role, permission as keyof typeof table), `${role} ${permission}`).toBe(roles[role]);
    }
  });
});
