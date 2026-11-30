import { describe, expect, it } from 'vitest';
import {
  alternativeDifferences,
  calculateEstimate,
  formatBasisPoints,
  formatDifference,
  formatQuantity,
  formatUsd,
  issueProblems,
  lineAmountCents,
  parseQuantity,
  percentOf,
  proposedSelection,
  scheduleProblems,
  selectionProblem,
  type EstimateContent,
  type EstimateLine,
  type EstimateSection,
  type PaymentTerm,
} from '@velluto/shared';

const line = (key: string, quantity: string, unitPriceCents: number, extra: Partial<EstimateLine> = {}): EstimateLine => ({
  key,
  kind: 'custom',
  catalogItemId: null,
  name: key,
  description: null,
  quantity,
  unit: 'each',
  unitPriceCents,
  taxable: false,
  selected: true,
  ...extra,
});
const section = (key: string, kind: EstimateSection['kind'], lines: EstimateLine[]): EstimateSection => ({ key, kind, title: key, description: null, lines });
const SCHEDULE: PaymentTerm[] = [
  { kind: 'deposit', label: 'Deposit', due: 'On acceptance', percentBp: 3000, amountCents: null },
  { kind: 'progress', label: 'On delivery', due: null, percentBp: 4000, amountCents: null },
  { kind: 'final', label: 'Final', due: 'On completion', percentBp: null, amountCents: null },
];
const content = (sections: EstimateSection[], extra: Partial<EstimateContent> = {}): EstimateContent => ({
  title: 'Kitchen',
  introduction: null,
  terms: null,
  propertyId: null,
  validUntil: '2026-12-31',
  taxRateBp: 0,
  discount: { kind: 'none', value: 0, label: null },
  sections,
  payments: SCHEDULE,
  ...extra,
});

describe('quantities and line amounts', () => {
  it('parses up to three decimals as thousandths and rejects anything else', () => {
    expect(parseQuantity('1')).toBe(1000);
    expect(parseQuantity('2.5')).toBe(2500);
    expect(parseQuantity('12.125')).toBe(12125);
    expect(parseQuantity(' 0.001 ')).toBe(1);
    for (const bad of ['0', '0.000', '-1', '1.2345', '1e3', '', 'abc', '1,000', '2000000']) expect(parseQuantity(bad), bad).toBeNull();
    expect(formatQuantity(12125)).toBe('12.125');
    expect(formatQuantity(2000)).toBe('2');
    expect(formatQuantity(2500)).toBe('2.5');
  });

  it('multiplies exactly and rounds half up to the cent', () => {
    expect(lineAmountCents('3', 12_550)).toBe(37_650);
    expect(lineAmountCents('2.5', 333)).toBe(833); // 832.5 → 833
    expect(lineAmountCents('0.333', 100)).toBe(33); // 33.3 → 33
    expect(lineAmountCents('0.005', 100)).toBe(1); // 0.5 → 1
    expect(lineAmountCents('0.004', 100)).toBe(0); // 0.4 → 0
    expect(lineAmountCents('1.1', 10)).toBe(11); // floating point would give 11.000000000000002
    // Largest allowed values stay exact (beyond 2^53 before dividing).
    expect(lineAmountCents('1000000', 10_000_000_000)).toBe(10_000_000_000_000_000);
    expect(lineAmountCents('bad', 500)).toBe(0);
  });

  it('takes percentages to the cent, half up', () => {
    expect(percentOf(10_000, 3000)).toBe(3000);
    expect(percentOf(33_333, 3000)).toBe(10_000); // 9999.9 → 10000
    expect(percentOf(5, 1000)).toBe(1); // 0.5 → 1
    expect(percentOf(4, 1000)).toBe(0);
  });
});

describe('totals', () => {
  it('adds included lines, the proposed alternative and chosen upgrades', () => {
    const c = content([
      section('Cabinets', 'included', [line('boxes', '1', 2_000_000), line('install', '24', 9_500)]),
      section('Countertops', 'choice', [line('quartz', '45', 9_000, { selected: true }), line('marble', '45', 16_000, { selected: false })]),
      section('Upgrades', 'optional', [line('lighting', '1', 380_000, { selected: true }), line('pantry', '1', 900_000, { selected: false })]),
    ]);
    const t = calculateEstimate(c);
    expect(t.subtotalCents).toBe(2_000_000 + 228_000 + 405_000 + 380_000);
    expect(t.totalCents).toBe(t.subtotalCents);
    expect(t.lineAmounts).toMatchObject({ install: 228_000, marble: 720_000, pantry: 900_000 });
    expect(alternativeDifferences(c)).toEqual({ quartz: 0, marble: 315_000 });
    expect([...proposedSelection(c)].sort()).toEqual(['boxes', 'install', 'lighting', 'quartz']);

    // The customer's own choices: marble, both upgrades. Included lines count regardless.
    const chosen = calculateEstimate(c, new Set(['marble', 'lighting', 'pantry']));
    expect(chosen.subtotalCents).toBe(2_000_000 + 228_000 + 720_000 + 380_000 + 900_000);
  });

  it('applies a percentage or a fixed discount, never more than the subtotal', () => {
    const lines = [section('Work', 'included', [line('a', '1', 100_000)])];
    expect(calculateEstimate(content(lines, { discount: { kind: 'percent', value: 1250, label: null } })).discountCents).toBe(12_500);
    expect(calculateEstimate(content(lines, { discount: { kind: 'amount', value: 25_000, label: null } })).totalCents).toBe(75_000);
    expect(calculateEstimate(content(lines, { discount: { kind: 'amount', value: 500_000, label: null } }))).toMatchObject({ discountCents: 100_000, totalCents: 0 });
    expect(calculateEstimate(content(lines, { discount: { kind: 'percent', value: 333, label: null } })).discountCents).toBe(3330);
  });

  it('taxes only taxable lines, after their proportional share of the discount', () => {
    const c = content([section('Work', 'included', [line('materials', '1', 60_000, { taxable: true }), line('labor', '1', 40_000)])], {
      taxRateBp: 700,
      discount: { kind: 'amount', value: 10_000, label: 'Preferred client' },
    });
    const t = calculateEstimate(c);
    // Taxable 600.00 less 60% of the 100.00 discount = 540.00; 7% = 37.80.
    expect(t).toMatchObject({ subtotalCents: 100_000, taxableCents: 60_000, discountCents: 10_000, taxCents: 3780, totalCents: 93_780 });
    // No taxable lines, no tax, whatever the rate.
    expect(calculateEstimate(content([section('Work', 'included', [line('labor', '1', 40_000)])], { taxRateBp: 700 })).taxCents).toBe(0);
  });

  it('rounds tax half up on odd amounts', () => {
    const c = content([section('Work', 'included', [line('m', '1', 1_005, { taxable: true })])], { taxRateBp: 650 });
    // 10.05 × 6.5% = 0.65325 → 0.65
    expect(calculateEstimate(c).taxCents).toBe(65);
    const c2 = content([section('Work', 'included', [line('m', '1', 1_000, { taxable: true })])], { taxRateBp: 650 });
    // 10.00 × 6.5% = 0.65 exactly
    expect(calculateEstimate(c2).taxCents).toBe(65);
    const c3 = content([section('Work', 'included', [line('m', '1', 10, { taxable: true })])], { taxRateBp: 5000 });
    // 0.10 × 50% = 0.05
    expect(calculateEstimate(c3).taxCents).toBe(5);
  });
});

describe('payment schedules', () => {
  const work = [section('Work', 'included', [line('a', '1', 3_333_333)])];

  it('takes percentages of the total and leaves the balance to the final payment, so the schedule always adds up', () => {
    const t = calculateEstimate(content(work));
    expect(t.payments.map((p) => [p.kind, p.amountCents])).toEqual([
      ['deposit', 1_000_000], // 9,999,999.9 → 10,000.00
      ['progress', 1_333_333], // 13,333,332 → 13,333.33
      ['final', 1_000_000],
    ]);
    expect(t.payments.reduce((n, p) => n + p.amountCents, 0)).toBe(t.totalCents);
    expect(t.scheduleError).toBeNull();
  });

  it('mixes fixed amounts and percentages, and flags a schedule that exceeds the total', () => {
    const fixed: PaymentTerm[] = [
      { kind: 'deposit', label: 'Design retainer', due: null, percentBp: null, amountCents: 250_000 },
      { kind: 'progress', label: 'Rough-in', due: null, percentBp: 5000, amountCents: null },
      { kind: 'final', label: 'Final', due: null, percentBp: null, amountCents: null },
    ];
    const t = calculateEstimate(content([section('Work', 'included', [line('a', '1', 1_000_000)])], { payments: fixed }));
    expect(t.payments.map((p) => p.amountCents)).toEqual([250_000, 500_000, 250_000]);
    const over = calculateEstimate(content([section('Work', 'included', [line('a', '1', 200_000)])], { payments: fixed }));
    expect(over.scheduleError).toMatch(/more than the total/);
  });

  it('checks the shape of a schedule', () => {
    expect(scheduleProblems(SCHEDULE)).toEqual([]);
    expect(scheduleProblems([])).toEqual(['Add a payment schedule.']);
    expect(scheduleProblems(SCHEDULE.slice(0, 2))).toContain('End the payment schedule with one final payment (the balance).');
    expect(scheduleProblems([SCHEDULE[1]!, SCHEDULE[0]!, SCHEDULE[2]!])).toContain('Only the first payment can be the deposit.');
    expect(scheduleProblems([{ ...SCHEDULE[0]!, percentBp: 6000 }, { ...SCHEDULE[1]!, percentBp: 5000 }, SCHEDULE[2]!])).toContain('The percentages add up to more than 100%.');
    expect(scheduleProblems([{ ...SCHEDULE[0]!, percentBp: null }, SCHEDULE[2]!])).toContain('Payment 1 needs a percentage or an amount.');
  });
});

describe('issue checks and customer choices', () => {
  it('lists what blocks issuing, in plain language', () => {
    const ok = content([section('Cabinets', 'included', [line('a', '1', 100_000)])]);
    expect(issueProblems(ok, '2026-11-30')).toEqual([]);
    expect(issueProblems({ ...ok, validUntil: '2026-11-01' }, '2026-11-30')).toEqual(['The "valid until" date has passed.']);
    expect(issueProblems({ ...ok, validUntil: null }, '2026-11-30')).toContain('Set the date the proposal is valid until.');
    expect(issueProblems(content([section('Extras', 'optional', [line('a', '1', 100)])]), '2026-11-30')).toContain('Include at least one line in the price (not only optional upgrades).');
    const choice = content([section('Tops', 'choice', [line('q', '1', 100, { selected: true }), line('m', '1', 200, { selected: true })])]);
    expect(issueProblems(choice, '2026-11-30')).toContain('Mark which alternative is proposed in "Tops".');
    expect(issueProblems(content([section('Tops', 'choice', [line('q', '1', 100)])]), '2026-11-30')).toContain('"Tops" offers a choice, so it needs at least two alternatives.');
    expect(issueProblems(content([section('Free', 'included', [line('a', '1', 0)])]), '2026-11-30')).toContain('The total must be more than $0.');
    expect(issueProblems(content([section('Work', 'included', [line('a', '1.0001', 100)])]), '2026-11-30')).toContain('Check the quantity of "a" in "Work".');
  });

  it('accepts a customer selection only with every included line and one alternative per choice', () => {
    const c = content([
      section('Base', 'included', [line('base', '1', 100)]),
      section('Tops', 'choice', [line('q', '1', 100), line('m', '1', 200, { selected: false })]),
      section('Extras', 'optional', [line('x', '1', 50, { selected: false })]),
    ]);
    expect(selectionProblem(c, new Set(['base', 'm', 'x']))).toBeNull();
    expect(selectionProblem(c, new Set(['base', 'q', 'm']))).toMatch(/exactly one alternative in "Tops"/);
    expect(selectionProblem(c, new Set(['q']))).toMatch(/Every line in "Base" is included/);
    expect(selectionProblem(c, new Set(['base', 'q', 'nope']))).toMatch(/not part of this version/);
  });
});

describe('formatting', () => {
  it('formats money, differences and rates for proposals', () => {
    expect(formatUsd(4_812_350)).toBe('$48,123.50');
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatDifference(420_000)).toBe('+$4,200.00');
    expect(formatDifference(-80_000)).toBe('−$800.00');
    expect(formatDifference(0)).toBe('Included');
    expect(formatBasisPoints(700)).toBe('7%');
    expect(formatBasisPoints(625)).toBe('6.25%');
    expect(formatBasisPoints(650)).toBe('6.5%');
  });
});
