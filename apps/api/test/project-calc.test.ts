import { describe, expect, it } from 'vitest';
import {
  calculateChangeOrder,
  changeOrderProblems,
  completionProblems,
  formatMargin,
  formatSignedUsd,
  profitability,
  projectMoves,
  reconcileProject,
  signedLineAmountCents,
  signedPercentOf,
  type ChangeOrderContent,
  type ChangeOrderLine,
  type PaymentItemInput,
} from '@velluto/shared';

const line = (key: string, quantity: string, unitPriceCents: number, taxable = false): ChangeOrderLine => ({
  key,
  kind: 'custom',
  name: key,
  description: '',
  quantity,
  unit: 'each',
  unitPriceCents,
  taxable,
});
const content = (lines: ChangeOrderLine[], extra: Partial<ChangeOrderContent> = {}): ChangeOrderContent => ({
  title: 'Pantry shelving',
  reason: 'Customer asked for walnut shelves.',
  scheduleImpactDays: 0,
  taxRateBp: 700,
  billing: 'on_approval',
  lines,
  ...extra,
});
const item = (id: string, position: number, kind: PaymentItemInput['kind'], amountCents: number, extra: Partial<PaymentItemInput> = {}): PaymentItemInput => ({
  id,
  position,
  kind,
  amountCents,
  dueOn: null,
  milestoneCompleted: null,
  ...extra,
});

describe('signed amounts', () => {
  it('rounds charges and credits the same way, half away from zero', () => {
    expect(signedLineAmountCents('1.5', 333)).toBe(500); // 499.5 → 500
    expect(signedLineAmountCents('1.5', -333)).toBe(-500);
    expect(signedLineAmountCents('2', -12_500)).toBe(-25_000);
    expect(signedLineAmountCents('0', 100)).toBe(0);
    expect(signedLineAmountCents('abc', 100)).toBe(0);
    expect(signedPercentOf(-1_250, 700)).toBe(-88); // −87.5 → −88
    expect(signedPercentOf(1_250, 700)).toBe(88);
  });
});

describe('change orders', () => {
  it('totals signed lines, taxing only the taxable ones', () => {
    const totals = calculateChangeOrder(content([line('shelves', '3', 45_000, true), line('install', '4', 9_500), line('credit', '1', -20_000, true)]));
    expect(totals.lineAmounts).toEqual({ shelves: 135_000, install: 38_000, credit: -20_000 });
    expect(totals.subtotalCents).toBe(153_000);
    expect(totals.taxableCents).toBe(115_000);
    expect(totals.taxCents).toBe(8_050);
    expect(totals.totalCents).toBe(161_050);
  });

  it('handles a net credit, with negative tax', () => {
    const totals = calculateChangeOrder(content([line('remove island', '1', -480_000, true)]));
    expect(totals).toMatchObject({ subtotalCents: -480_000, taxCents: -33_600, totalCents: -513_600 });
  });

  it('explains what is missing before a change order can be sent', () => {
    expect(changeOrderProblems(content([line('shelves', '1', 1000)]))).toEqual([]);
    expect(changeOrderProblems(content([], { title: ' ', reason: '' }))).toEqual([
      'Give the change order a title.',
      'Explain the reason for the change.',
      'Add at least one line.',
    ]);
    expect(changeOrderProblems(content([{ ...line('x', '0', 100), name: '' }]))).toEqual([
      'Line 1 needs a description.',
      'Line 1 needs a quantity above zero (up to three decimals).',
    ]);
    expect(changeOrderProblems(content([line('note', '1', 0)]))).toEqual(['This change order changes neither the price nor the schedule.']);
    // A schedule-only change at no cost is allowed.
    expect(changeOrderProblems(content([line('note', '1', 0)], { scheduleImpactDays: 5 }))).toEqual([]);
  });
});

describe('reconciliation', () => {
  const schedule = [item('dep', 0, 'deposit', 642_000), item('prog', 1, 'progress', 856_000), item('final', 2, 'final', 642_000)];

  it('reconciles original contract, approved change orders, schedule and payments', () => {
    const r = reconcileProject({
      originalContractCents: 2_140_000,
      approvedChangeOrderTotals: [161_050],
      items: [...schedule, item('co1', 3, 'change_order', 161_050, { billing: 'on_approval' })],
      payments: [{ amountCents: 642_000, paymentItemId: 'dep' }],
      today: '2026-12-01',
      projectCompleted: false,
    });
    expect(r).toMatchObject({
      originalContractCents: 2_140_000,
      approvedChangeOrdersCents: 161_050,
      revisedContractCents: 2_301_050,
      scheduledCents: 2_301_050,
      paidCents: 642_000,
      outstandingCents: 1_659_050,
      dueNowCents: 161_050,
      overdueCents: 0,
      reconciles: true,
    });
    expect(r.items.map((i) => [i.id, i.status, i.outstandingCents])).toEqual([
      ['dep', 'paid', 0],
      ['prog', 'upcoming', 856_000],
      ['final', 'upcoming', 642_000],
      ['co1', 'due', 161_050],
    ]);
  });

  it('flags a schedule that does not add up to the revised contract', () => {
    const r = reconcileProject({ originalContractCents: 2_140_000, approvedChangeOrderTotals: [10_000], items: schedule, payments: [], today: '2026-12-01', projectCompleted: false });
    expect(r.reconciles).toBe(false);
    expect(r.revisedContractCents - r.scheduledCents).toBe(10_000);
  });

  it('applies unlinked payments to the earliest open items and rolls linked overpayments forward', () => {
    const r = reconcileProject({
      originalContractCents: 2_140_000,
      approvedChangeOrderTotals: [],
      items: schedule,
      payments: [
        { amountCents: 700_000, paymentItemId: 'dep' }, // 58,000 more than the deposit
        { amountCents: 100_000, paymentItemId: null },
      ],
      today: '2026-12-01',
      projectCompleted: false,
    });
    expect(r.items.map((i) => [i.id, i.status, i.paidCents])).toEqual([
      ['dep', 'paid', 642_000],
      ['prog', 'partial', 158_000],
      ['final', 'upcoming', 0],
    ]);
    expect(r.outstandingCents).toBe(1_340_000);
  });

  it('takes credits off the final payment first, then the latest charges', () => {
    const r = reconcileProject({
      originalContractCents: 2_140_000,
      approvedChangeOrderTotals: [-700_000],
      items: [...schedule, item('co2', 3, 'change_order', -700_000)],
      payments: [],
      today: '2026-12-01',
      projectCompleted: false,
    });
    expect(r.reconciles).toBe(true);
    expect(r.revisedContractCents).toBe(1_440_000);
    expect(r.items.map((i) => [i.id, i.status, i.netCents])).toEqual([
      ['dep', 'due', 642_000],
      ['prog', 'upcoming', 798_000],
      ['final', 'credit', 0],
      ['co2', 'credit', 0],
    ]);
    // A change order billed on approval keeps its charge; the credit comes off the final payment.
    const later = reconcileProject({
      originalContractCents: 2_140_000,
      approvedChangeOrderTotals: [100_000, -300_000],
      items: [...schedule, item('co1', 3, 'change_order', 100_000), item('co2', 4, 'change_order', -300_000)],
      payments: [],
      today: '2026-12-01',
      projectCompleted: false,
    });
    expect(later.items.map((i) => [i.id, i.netCents])).toEqual([
      ['dep', 642_000],
      ['prog', 856_000],
      ['final', 342_000],
      ['co1', 100_000],
      ['co2', 0],
    ]);
  });

  it('works out what is due: dates, milestones, completion and change-order billing', () => {
    const items = [
      item('dated', 0, 'progress', 100, { dueOn: '2026-11-20' }),
      item('today', 1, 'progress', 100, { dueOn: '2026-12-01' }),
      item('later', 2, 'progress', 100, { dueOn: '2026-12-15' }),
      item('milestone done', 3, 'progress', 100, { milestoneCompleted: true }),
      item('milestone open', 4, 'progress', 100, { milestoneCompleted: false }),
      item('with final', 5, 'change_order', 100, { billing: 'with_final' }),
      item('final', 6, 'final', 100),
    ];
    const statuses = (projectCompleted: boolean) =>
      reconcileProject({ originalContractCents: 700, approvedChangeOrderTotals: [], items, payments: [], today: '2026-12-01', projectCompleted }).items.map((i) => i.status);
    expect(statuses(false)).toEqual(['overdue', 'due', 'upcoming', 'due', 'upcoming', 'upcoming', 'upcoming']);
    expect(statuses(true)).toEqual(['overdue', 'due', 'upcoming', 'due', 'upcoming', 'due', 'due']);
    const r = reconcileProject({ originalContractCents: 700, approvedChangeOrderTotals: [], items, payments: [], today: '2026-12-01', projectCompleted: false });
    expect(r.overdueCents).toBe(100);
    expect(r.dueNowCents).toBe(300);
  });

  it('shows a credit balance when the customer paid more than the revised contract', () => {
    const r = reconcileProject({
      originalContractCents: 1_000,
      approvedChangeOrderTotals: [],
      items: [item('final', 0, 'final', 1_000)],
      payments: [{ amountCents: 1_200, paymentItemId: 'final' }],
      today: '2026-12-01',
      projectCompleted: true,
    });
    expect(r.outstandingCents).toBe(-200);
    expect(r.items[0]).toMatchObject({ status: 'paid', paidCents: 1_000, outstandingCents: 0 });
  });
});

describe('profitability', () => {
  it('compares revenue before tax with actual costs, by category against the budget', () => {
    const p = profitability({
      originalRevenueCents: 2_000_000,
      approvedChangeOrderSubtotals: [153_000, -20_000],
      costs: [
        { category: 'materials', amountCents: 900_000 },
        { category: 'materials', amountCents: -15_000 },
        { category: 'labor', amountCents: 420_000 },
      ],
      budgets: [
        { category: 'materials', budgetCents: 850_000 },
        { category: 'labor', budgetCents: 450_000 },
      ],
    });
    expect(p).toMatchObject({ revenueCents: 2_133_000, costCents: 1_305_000, grossProfitCents: 828_000, marginBp: 3882, budgetCents: 1_300_000, plannedProfitCents: 833_000 });
    expect(p.categories.slice(0, 3)).toEqual([
      { category: 'materials', budgetCents: 850_000, actualCents: 885_000, varianceCents: -35_000 },
      { category: 'labor', budgetCents: 450_000, actualCents: 420_000, varianceCents: 30_000 },
      { category: 'subcontractor', budgetCents: null, actualCents: 0, varianceCents: null },
    ]);
  });

  it('reports a loss and no margin without revenue', () => {
    expect(profitability({ originalRevenueCents: 100_000, approvedChangeOrderSubtotals: [], costs: [{ category: 'other', amountCents: 103_000 }], budgets: [] })).toMatchObject({
      grossProfitCents: -3_000,
      marginBp: -300,
      budgetCents: null,
      plannedProfitCents: null,
    });
    expect(profitability({ originalRevenueCents: 0, approvedChangeOrderSubtotals: [], costs: [], budgets: [] }).marginBp).toBeNull();
  });

  it('formats margins and signed amounts', () => {
    expect(formatMargin(3882)).toBe('38.82%');
    expect(formatMargin(2450)).toBe('24.5%');
    expect(formatMargin(-300)).toBe('−3%');
    expect(formatMargin(null)).toBe('—');
    expect(formatSignedUsd(-20_000)).toBe('−$200.00');
    expect(formatSignedUsd(161_050)).toBe('$1,610.50');
  });
});

describe('project workflow', () => {
  it('allows only the status moves of the workflow; completion and reopening are separate', () => {
    expect(projectMoves('planning')).toEqual(['scheduled', 'in_progress', 'on_hold']);
    expect(projectMoves('in_progress')).toContain('punch_list');
    expect(projectMoves('punch_list')).not.toContain('completed');
    expect(projectMoves('completed')).toEqual([]);
    expect(projectMoves('cancelled')).toEqual([]);
  });

  it('lists what blocks completion', () => {
    expect(completionProblems({ openTasks: 0, openPunchItems: 0, pendingChangeOrders: 0 })).toEqual([]);
    expect(completionProblems({ openTasks: 1, openPunchItems: 3, pendingChangeOrders: 2 })).toEqual([
      '1 task is still open.',
      '3 punch list items are still open.',
      '2 change orders are still in draft or awaiting the customer.',
    ]);
  });
});
