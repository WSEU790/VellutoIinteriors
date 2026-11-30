/**
 * Estimates and proposals: contracts and the one calculation used by the
 * API, the dashboard (live totals) and the PDF. See docs/ESTIMATES.md.
 *
 * Money is integer cents. Quantities are decimal strings with up to three
 * places, computed as integer thousandths. Every rounding step rounds half
 * up to the cent (amounts are never negative), using BigInt so large values
 * stay exact.
 */
import type { CustomerRef } from './customers.js';
import type { PersonRef } from './leads.js';
import type { ProjectRef } from './projects.js';

export const CATALOG_KINDS = ['service', 'labor', 'material'] as const;
export type CatalogKind = (typeof CATALOG_KINDS)[number];
export const CATALOG_KIND_LABELS: Record<CatalogKind, string> = { service: 'Service', labor: 'Labor', material: 'Material' };

export const LINE_KINDS = ['service', 'labor', 'material', 'custom'] as const;
export type LineKind = (typeof LINE_KINDS)[number];
export const LINE_KIND_LABELS: Record<LineKind, string> = { ...CATALOG_KIND_LABELS, custom: 'Custom' };

export const SECTION_KINDS = ['included', 'optional', 'choice'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];
export const SECTION_KIND_LABELS: Record<SectionKind, string> = { included: 'Included', optional: 'Optional upgrades', choice: 'Choose one' };

export const PAYMENT_KINDS = ['deposit', 'progress', 'final'] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export const PAYMENT_KIND_LABELS: Record<PaymentKind, string> = { deposit: 'Deposit', progress: 'Progress payment', final: 'Final payment' };

export const DISCOUNT_KINDS = ['none', 'percent', 'amount'] as const;
export type DiscountKind = (typeof DISCOUNT_KINDS)[number];

export const VERSION_STATUSES = ['draft', 'issued', 'superseded', 'accepted', 'declined'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

/** What the dashboard shows for an estimate as a whole. */
export type EstimateStatus = 'draft' | 'issued' | 'expired' | 'accepted' | 'declined' | 'void';
export const ESTIMATE_STATUS_LABELS: Record<EstimateStatus, string> = {
  draft: 'Draft',
  issued: 'Issued',
  expired: 'Expired',
  accepted: 'Accepted',
  declined: 'Declined',
  void: 'Void',
};

export const ACCEPTANCE_METHODS = ['signed_proposal', 'email', 'in_person', 'phone', 'other'] as const;
export type AcceptanceMethod = (typeof ACCEPTANCE_METHODS)[number];
export const ACCEPTANCE_METHOD_LABELS: Record<AcceptanceMethod, string> = {
  signed_proposal: 'Signed proposal',
  email: 'By email',
  in_person: 'In person',
  phone: 'By phone',
  other: 'Other',
};

export const ESTIMATE_EVENT_KINDS = ['created', 'draft_saved', 'issued', 'revised', 'accepted', 'declined', 'draft_discarded', 'voided', 'pdf_generated'] as const;
export type EstimateEventKind = (typeof ESTIMATE_EVENT_KINDS)[number];

/** Limits shared with the database checks. */
export const ESTIMATE_LIMITS = { maxQuantity: 1_000_000, maxUnitPriceCents: 10_000_000_000, maxTaxRateBp: 2500, maxSections: 40, maxLinesPerSection: 200, maxPayments: 12 } as const;

export function estimateNumber(n: number): string {
  return `E-${n}`;
}

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

export interface EstimateLine {
  /** Stable within a version: the line id once saved, any unique string before. */
  key: string;
  kind: LineKind;
  catalogItemId: string | null;
  name: string;
  description: string | null;
  /** Decimal string, up to three places: "1", "2.5", "12.125". */
  quantity: string;
  unit: string;
  unitPriceCents: number;
  taxable: boolean;
  /** Included: always true. Optional: proposed or not. Choose one: the proposed alternative. */
  selected: boolean;
}

export interface EstimateSection {
  key: string;
  kind: SectionKind;
  title: string;
  description: string | null;
  lines: EstimateLine[];
}

export interface PaymentTerm {
  kind: PaymentKind;
  label: string;
  due: string | null;
  /** Share of the total in basis points (3000 = 30%); or an amount; neither for the final payment. */
  percentBp: number | null;
  amountCents: number | null;
}

export interface EstimateDiscount {
  kind: DiscountKind;
  /** Basis points for a percentage, cents for an amount. */
  value: number;
  label: string | null;
}

export interface EstimateContent {
  title: string;
  introduction: string | null;
  terms: string | null;
  propertyId: string | null;
  /** YYYY-MM-DD */
  validUntil: string | null;
  taxRateBp: number;
  discount: EstimateDiscount;
  sections: EstimateSection[];
  payments: PaymentTerm[];
}

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

/** Divides two non-negative integers, rounding half up. */
function divRound(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** "12.125" → 12125 thousandths; null when not a positive quantity with at most three decimals. */
export function parseQuantity(quantity: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(quantity.trim());
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  return milli > 0 && milli <= ESTIMATE_LIMITS.maxQuantity * 1000 ? milli : null;
}

/** 12125 → "12.125"; 2000 → "2". */
export function formatQuantity(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const frac = String(milli % 1000).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** Quantity × unit price, to the cent. Invalid quantities count as zero. */
export function lineAmountCents(quantity: string, unitPriceCents: number): number {
  const milli = parseQuantity(quantity);
  if (milli === null || !Number.isInteger(unitPriceCents) || unitPriceCents < 0) return 0;
  return Number(divRound(BigInt(milli) * BigInt(unitPriceCents), 1000n));
}

/** Share of an amount in basis points, to the cent. */
export function percentOf(amountCents: number, bp: number): number {
  return Number(divRound(BigInt(amountCents) * BigInt(bp), 10_000n));
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

export interface PaymentAmount {
  kind: PaymentKind;
  label: string;
  due: string | null;
  /** As entered: a share in basis points, or null for fixed amounts and the balance. */
  percentBp: number | null;
  amountCents: number;
}

export interface EstimateTotals {
  subtotalCents: number;
  discountCents: number;
  /** Taxable part of the subtotal, before the discount. */
  taxableCents: number;
  taxCents: number;
  totalCents: number;
  /** Every line's amount (selected or not), by line key. */
  lineAmounts: Record<string, number>;
  payments: PaymentAmount[];
  /** Set when the non-final payments add up to more than the total. */
  scheduleError: string | null;
}

/** The lines in the proposed configuration: all included, chosen upgrades, the proposed alternative. */
export function proposedSelection(content: Pick<EstimateContent, 'sections'>): Set<string> {
  const keys = new Set<string>();
  for (const s of content.sections) for (const l of s.lines) if (s.kind === 'included' || l.selected) keys.add(l.key);
  return keys;
}

/**
 * Calculates an estimate for a set of selected lines (by default, the
 * proposed configuration). Included lines always count.
 */
export function calculateEstimate(
  content: Pick<EstimateContent, 'sections' | 'taxRateBp' | 'discount' | 'payments'>,
  selection: ReadonlySet<string> = proposedSelection(content),
): EstimateTotals {
  const lineAmounts: Record<string, number> = {};
  let subtotal = 0;
  let taxable = 0;
  for (const s of content.sections) {
    for (const l of s.lines) {
      const amount = lineAmountCents(l.quantity, l.unitPriceCents);
      lineAmounts[l.key] = amount;
      if (s.kind === 'included' || selection.has(l.key)) {
        subtotal += amount;
        if (l.taxable) taxable += amount;
      }
    }
  }

  let discount = 0;
  if (content.discount.kind === 'percent') discount = percentOf(subtotal, Math.min(Math.max(content.discount.value, 0), 10_000));
  else if (content.discount.kind === 'amount') discount = Math.min(Math.max(content.discount.value, 0), subtotal);

  // The taxable lines carry their proportional share of the discount.
  const taxableDiscount = subtotal ? Number(divRound(BigInt(discount) * BigInt(taxable), BigInt(subtotal))) : 0;
  const tax = percentOf(taxable - taxableDiscount, content.taxRateBp);
  const total = subtotal - discount + tax;

  const payments: PaymentAmount[] = [];
  let scheduled = 0;
  for (const p of content.payments) {
    if (p.kind === 'final') continue;
    const amount = p.percentBp !== null ? percentOf(total, p.percentBp) : (p.amountCents ?? 0);
    scheduled += amount;
    payments.push({ kind: p.kind, label: p.label, due: p.due, percentBp: p.percentBp, amountCents: amount });
  }
  const final = content.payments.find((p) => p.kind === 'final');
  if (final) payments.push({ kind: 'final', label: final.label, due: final.due, percentBp: null, amountCents: total - scheduled });
  const scheduleError = scheduled > total ? 'The payments before the final one add up to more than the total.' : null;

  return { subtotalCents: subtotal, discountCents: discount, taxableCents: taxable, taxCents: tax, totalCents: total, lineAmounts, payments, scheduleError };
}

/**
 * Price of each alternative relative to the proposed one in its section
 * (0 for the proposed alternative), by line key.
 */
export function alternativeDifferences(content: Pick<EstimateContent, 'sections'>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of content.sections) {
    if (s.kind !== 'choice') continue;
    const proposed = s.lines.find((l) => l.selected);
    const base = proposed ? lineAmountCents(proposed.quantity, proposed.unitPriceCents) : 0;
    for (const l of s.lines) out[l.key] = lineAmountCents(l.quantity, l.unitPriceCents) - base;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Reasons a version can't be issued yet, in plain language (empty when ready). */
export function issueProblems(content: EstimateContent, today: string): string[] {
  const problems: string[] = [];
  if (!content.title.trim()) problems.push('Give the proposal a title.');
  if (!content.sections.length) problems.push('Add at least one section with a line.');
  content.sections.forEach((s, i) => {
    const name = s.title.trim() || `Section ${i + 1}`;
    if (!s.title.trim()) problems.push(`Section ${i + 1} needs a title.`);
    if (!s.lines.length) problems.push(`"${name}" has no lines.`);
    if (s.kind === 'choice') {
      if (s.lines.length < 2) problems.push(`"${name}" offers a choice, so it needs at least two alternatives.`);
      if (s.lines.filter((l) => l.selected).length !== 1) problems.push(`Mark which alternative is proposed in "${name}".`);
    }
    s.lines.forEach((l, j) => {
      const line = l.name.trim() || `line ${j + 1}`;
      if (!l.name.trim()) problems.push(`Line ${j + 1} in "${name}" needs a description.`);
      if (parseQuantity(l.quantity) === null) problems.push(`Check the quantity of "${line}" in "${name}".`);
      if (!Number.isInteger(l.unitPriceCents) || l.unitPriceCents < 0) problems.push(`Check the price of "${line}" in "${name}".`);
    });
  });
  if (!content.sections.some((s) => s.kind !== 'optional' && s.lines.length)) problems.push('Include at least one line in the price (not only optional upgrades).');

  if (!content.validUntil) problems.push('Set the date the proposal is valid until.');
  else if (content.validUntil < today) problems.push('The "valid until" date has passed.');
  if (content.taxRateBp < 0 || content.taxRateBp > ESTIMATE_LIMITS.maxTaxRateBp) problems.push('Use a tax rate between 0% and 25%.');
  if (content.discount.kind === 'percent' && (content.discount.value < 0 || content.discount.value > 10_000)) problems.push('Use a discount between 0% and 100%.');

  problems.push(...scheduleProblems(content.payments));
  if (!problems.length) {
    const totals = calculateEstimate(content);
    if (totals.totalCents <= 0) problems.push('The total must be more than $0.');
    if (totals.scheduleError) problems.push(totals.scheduleError);
  }
  return problems;
}

export function scheduleProblems(payments: PaymentTerm[]): string[] {
  const problems: string[] = [];
  if (!payments.length) return ['Add a payment schedule.'];
  const finals = payments.filter((p) => p.kind === 'final').length;
  if (finals !== 1 || payments.at(-1)!.kind !== 'final') problems.push('End the payment schedule with one final payment (the balance).');
  if (payments.filter((p) => p.kind === 'deposit').length > 1 || payments.some((p, i) => p.kind === 'deposit' && i !== 0)) {
    problems.push('Only the first payment can be the deposit.');
  }
  payments.forEach((p, i) => {
    if (!p.label.trim()) problems.push(`Payment ${i + 1} needs a name.`);
    if (p.kind !== 'final' && (p.percentBp === null) === (p.amountCents === null)) problems.push(`Payment ${i + 1} needs a percentage or an amount.`);
    if (p.percentBp !== null && (p.percentBp < 1 || p.percentBp > 10_000)) problems.push(`Payment ${i + 1}: use a percentage between 0.01% and 100%.`);
  });
  const percent = payments.reduce((n, p) => n + (p.kind !== 'final' ? (p.percentBp ?? 0) : 0), 0);
  if (percent > 10_000) problems.push('The percentages add up to more than 100%.');
  return problems;
}

/** Checks a customer's choices: every included line, one alternative per choice, known keys. Returns a problem or null. */
export function selectionProblem(content: Pick<EstimateContent, 'sections'>, selection: ReadonlySet<string>): string | null {
  const known = new Set(content.sections.flatMap((s) => s.lines.map((l) => l.key)));
  for (const k of selection) if (!known.has(k)) return 'A chosen line is not part of this version.';
  for (const s of content.sections) {
    if (s.kind === 'included' && s.lines.some((l) => !selection.has(l.key))) return `Every line in "${s.title}" is included.`;
    if (s.kind === 'choice' && s.lines.filter((l) => selection.has(l.key)).length !== 1) return `Choose exactly one alternative in "${s.title}".`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Formatting (isomorphic; also used by the PDF)
// ---------------------------------------------------------------------------

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 1234567 → "$12,345.67" */
export function formatUsd(cents: number): string {
  return usd.format(cents / 100);
}

/** +$4,200.00 / −$800.00 / Included */
export function formatDifference(cents: number): string {
  if (cents === 0) return 'Included';
  return `${cents > 0 ? '+' : '−'}${formatUsd(Math.abs(cents))}`;
}

/** 700 → "7%", 625 → "6.25%" */
export function formatBasisPoints(bp: number): string {
  return `${(bp / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

// ---------------------------------------------------------------------------
// API contracts
// ---------------------------------------------------------------------------

export interface CatalogItem {
  id: string;
  kind: CatalogKind;
  code: string | null;
  name: string;
  description: string | null;
  unit: string;
  unitPriceCents: number;
  taxable: boolean;
  active: boolean;
  updatedAt: string;
}

export interface EstimateSettings {
  businessName: string;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  licenseNumber: string | null;
  defaultTaxRateBp: number;
  defaultValidDays: number;
  defaultTerms: string;
  defaultPaymentSchedule: PaymentTerm[];
  updatedAt: string;
}

/** What an issued proposal prints, frozen at issue. */
export interface ProposalSnapshot {
  client: { name: string; companyName: string | null; email: string | null; phone: string | null; billingAddress: string | null; number: number };
  property: { label: string | null; address: string } | null;
  business: Omit<EstimateSettings, 'defaultTaxRateBp' | 'defaultValidDays' | 'defaultTerms' | 'defaultPaymentSchedule' | 'updatedAt'>;
  preparedBy: string | null;
}

export interface AcceptanceInfo {
  acceptedAt: string;
  signerName: string;
  signerEmail: string | null;
  method: AcceptanceMethod;
  selectedLineKeys: string[];
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  payments: PaymentAmount[];
  acceptedAfterExpiry: boolean;
  note: string | null;
  recordedBy: PersonRef;
  recordedAt: string;
}

export interface EstimateVersionSummary {
  id: string;
  version: number;
  status: VersionStatus;
  /** Frozen for issued versions; calculated for drafts. */
  totalCents: number;
  validUntil: string | null;
  expired: boolean;
  issuedAt: string | null;
  acceptedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EstimateVersionDetail {
  id: string;
  estimateId: string;
  estimateNumber: number;
  version: number;
  status: VersionStatus;
  expired: boolean;
  content: EstimateContent;
  /** The proposed configuration's totals. */
  totals: EstimateTotals;
  property: { id: string; address: string } | null;
  snapshot: ProposalSnapshot | null;
  issuedAt: string | null;
  issuedBy: PersonRef | null;
  supersededAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  acceptance: AcceptanceInfo | null;
  createdAt: string;
  updatedAt: string;
}

export interface EstimateEvent {
  id: string;
  kind: EstimateEventKind;
  version: number | null;
  occurredAt: string;
  actor: PersonRef | null;
  details: Record<string, unknown>;
}

export interface EstimateListItem {
  id: string;
  number: number;
  title: string;
  status: EstimateStatus;
  latestVersion: number;
  hasDraft: boolean;
  /** The accepted total, else the latest issued total, else the draft's. */
  totalCents: number;
  validUntil: string | null;
  customer: CustomerRef & { companyName: string | null };
  opportunity: { id: string; title: string };
  createdAt: string;
  updatedAt: string;
}

/** GET /api/estimates */
export interface EstimateListResponse {
  items: EstimateListItem[];
  total: number;
}

/** GET /api/estimates/:id */
export interface EstimateDetailResponse {
  estimate: EstimateListItem & {
    opportunity: { id: string; title: string; status: 'open' | 'won' | 'lost'; stageName: string };
    voidedAt: string | null;
    voidReason: string | null;
    createdBy: PersonRef | null;
  };
  versions: EstimateVersionSummary[];
  events: EstimateEvent[];
  /** Projects started from this estimate once accepted (Milestone 7). */
  projects: ProjectRef[];
}
