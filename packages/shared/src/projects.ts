/**
 * Projects and operations (Milestone 7): statuses, labels and the money
 * calculations the API and the dashboard must agree on. See docs/PROJECTS.md.
 *
 * Money is integer cents. Change-order lines and costs can be negative
 * (credits), so rounding here is half away from zero, which treats a credit
 * exactly like the matching charge.
 */
import type { Role } from './auth.js';
import type { CustomerRef } from './customers.js';
import { type LineKind, parseQuantity } from './estimates.js';
import type { InvoiceListItem } from './invoices.js';
import type { PersonRef } from './leads.js';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export const PROJECT_STATUSES = ['planning', 'scheduled', 'in_progress', 'on_hold', 'punch_list', 'completed', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planning',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  on_hold: 'On hold',
  punch_list: 'Punch list',
  completed: 'Completed',
  cancelled: 'Cancelled',
};
/** Statuses of work still being delivered. */
export const ACTIVE_PROJECT_STATUSES: readonly ProjectStatus[] = ['planning', 'scheduled', 'in_progress', 'on_hold', 'punch_list'];

/**
 * Status moves made from the status control. Completing goes through the
 * completion workflow; cancelling and reopening need `projects:manage`.
 */
const PROJECT_MOVES: Record<ProjectStatus, readonly ProjectStatus[]> = {
  planning: ['scheduled', 'in_progress', 'on_hold'],
  scheduled: ['planning', 'in_progress', 'on_hold'],
  in_progress: ['scheduled', 'on_hold', 'punch_list'],
  on_hold: ['planning', 'scheduled', 'in_progress', 'punch_list'],
  punch_list: ['in_progress', 'on_hold'],
  completed: [],
  cancelled: [],
};

export function projectMoves(from: ProjectStatus): readonly ProjectStatus[] {
  return PROJECT_MOVES[from];
}

export const MEMBER_ROLES = ['project_manager', 'lead_installer', 'installer', 'designer', 'other'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
export const MEMBER_ROLE_LABELS: Record<MemberRole, string> = {
  project_manager: 'Project manager',
  lead_installer: 'Lead installer',
  installer: 'Installer',
  designer: 'Designer',
  other: 'Other',
};

export const TASK_KINDS = ['task', 'punch'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_STATUSES = ['submitted', 'open', 'in_progress', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS: Record<TaskStatus, string> = { submitted: 'Awaiting approval', open: 'Open', in_progress: 'In progress', done: 'Done', cancelled: 'Cancelled' };
/** Statuses a project manager can set from the status control (submitted items are approved or rejected instead). */
export const MANAGER_TASK_STATUSES: readonly TaskStatus[] = ['open', 'in_progress', 'done', 'cancelled'];
/**
 * What field crew may set on the work assigned to them. Project managers
 * keep resolution authority over the punch list: crew can't close or
 * cancel a punch item, or cancel a task.
 */
export const FIELD_TASK_STATUSES: Record<TaskKind, readonly TaskStatus[]> = { task: ['open', 'in_progress', 'done'], punch: ['open', 'in_progress'] };

export const SCHEDULE_STATUSES = ['scheduled', 'done', 'cancelled'] as const;
export type ScheduleStatus = (typeof SCHEDULE_STATUSES)[number];
export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = { scheduled: 'Scheduled', done: 'Done', cancelled: 'Cancelled' };

export const DEFAULT_MILESTONES = [
  'Initial consultation and measurements',
  'Design and scope approval',
  'Contract and deposit received',
  'Materials ordered',
  'Site preparation',
  'Materials delivered',
  'Installation in progress',
  'Final walkthrough and punch list',
  'Project completion and sign-off',
] as const;

export const VENDOR_KINDS = ['supplier', 'subcontractor', 'other'] as const;
export type VendorKind = (typeof VENDOR_KINDS)[number];
export const VENDOR_KIND_LABELS: Record<VendorKind, string> = { supplier: 'Supplier', subcontractor: 'Subcontractor', other: 'Other' };

export const MATERIAL_STATUSES = ['to_order', 'ordered', 'received', 'installed', 'cancelled'] as const;
export type MaterialStatus = (typeof MATERIAL_STATUSES)[number];
export const MATERIAL_STATUS_LABELS: Record<MaterialStatus, string> = {
  to_order: 'To order',
  ordered: 'Ordered',
  received: 'Received',
  installed: 'Installed',
  cancelled: 'Cancelled',
};

export const COST_CATEGORIES = ['materials', 'labor', 'subcontractor', 'equipment', 'permits', 'other'] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export const COST_CATEGORY_LABELS: Record<CostCategory, string> = {
  materials: 'Materials',
  labor: 'Labor',
  subcontractor: 'Subcontractors',
  equipment: 'Equipment',
  permits: 'Permits & fees',
  other: 'Other',
};

export const CHANGE_ORDER_STATUSES = ['draft', 'sent', 'approved', 'rejected', 'void'] as const;
export type ChangeOrderStatus = (typeof CHANGE_ORDER_STATUSES)[number];
export const CHANGE_ORDER_STATUS_LABELS: Record<ChangeOrderStatus, string> = {
  draft: 'Draft',
  sent: 'Awaiting customer',
  approved: 'Approved',
  rejected: 'Rejected',
  void: 'Void',
};
export const CHANGE_ORDER_BILLING = ['on_approval', 'with_final'] as const;
export type ChangeOrderBilling = (typeof CHANGE_ORDER_BILLING)[number];
export const CHANGE_ORDER_BILLING_LABELS: Record<ChangeOrderBilling, string> = { on_approval: 'Due on approval', with_final: 'Due with the final payment' };
export const APPROVAL_METHODS = ['signed_change_order', 'email', 'in_person', 'phone', 'other'] as const;
export type ApprovalMethod = (typeof APPROVAL_METHODS)[number];
export const APPROVAL_METHOD_LABELS: Record<ApprovalMethod, string> = {
  signed_change_order: 'Signed change order',
  email: 'Email',
  in_person: 'In person',
  phone: 'Phone',
  other: 'Other',
};

export const PAYMENT_ITEM_KINDS = ['deposit', 'progress', 'final', 'change_order'] as const;
export type PaymentItemKind = (typeof PAYMENT_ITEM_KINDS)[number];
export const PAYMENT_METHODS = ['check', 'ach', 'card', 'cash', 'wire', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = { check: 'Check', ach: 'ACH transfer', card: 'Card', cash: 'Cash', wire: 'Wire', other: 'Other' };

export const UPDATE_KINDS = ['update', 'site_visit', 'issue'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];
export const UPDATE_KIND_LABELS: Record<UpdateKind, string> = { update: 'Update', site_visit: 'Site visit', issue: 'Issue' };
export const REFERENCE_KINDS = ['photo', 'document', 'link'] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];
export const REFERENCE_KIND_LABELS: Record<ReferenceKind, string> = { photo: 'Photo', document: 'Document', link: 'Link' };

export const PROJECT_EVENT_KINDS = [
  'created', 'updated', 'status_changed', 'completed', 'reopened', 'cancelled',
  'member_added', 'member_removed', 'milestone_added', 'milestone_updated', 'milestone_completed',
  'task_added', 'task_updated', 'schedule_added', 'schedule_updated', 'material_added', 'material_updated',
  'budget_updated', 'cost_recorded', 'cost_voided', 'payment_item_updated', 'payment_recorded', 'payment_voided',
  'change_order_created', 'change_order_saved', 'change_order_sent', 'change_order_approved', 'change_order_rejected', 'change_order_voided',
  'update_posted', 'pdf_generated',
  'invoice_issued', 'invoice_voided', 'allocation_added', 'allocation_voided',
] as const;
export type ProjectEventKind = (typeof PROJECT_EVENT_KINDS)[number];

export const PROJECT_LIMITS = {
  maxChangeOrderLines: 200,
  maxUnitPriceCents: 10_000_000_000,
  maxAmountCents: 100_000_000_000,
  maxTaxRateBp: 2500,
  maxScheduleDays: 14,
  maxReferencesPerUpdate: 10,
} as const;

export function projectNumber(n: number): string {
  return `P-${n}`;
}

export function changeOrderNumber(n: number): string {
  return `CO-${n}`;
}

// ---------------------------------------------------------------------------
// Signed arithmetic
// ---------------------------------------------------------------------------

/** n ÷ d for a positive d, rounding half away from zero. */
function divRoundSigned(n: bigint, d: bigint): bigint {
  const q = (2n * (n < 0n ? -n : n) + d) / (2n * d);
  return n < 0n ? -q : q;
}

/** Share of a signed amount in basis points, to the cent. */
export function signedPercentOf(amountCents: number, bp: number): number {
  return Number(divRoundSigned(BigInt(amountCents) * BigInt(bp), 10_000n));
}

/** Quantity × a signed unit price, to the cent. Invalid quantities count as zero. */
export function signedLineAmountCents(quantity: string, unitPriceCents: number): number {
  const milli = parseQuantity(quantity);
  if (milli === null || !Number.isInteger(unitPriceCents)) return 0;
  return Number(divRoundSigned(BigInt(milli) * BigInt(unitPriceCents), 1000n));
}

// ---------------------------------------------------------------------------
// Change orders
// ---------------------------------------------------------------------------

export interface ChangeOrderLine {
  /** Row id once saved; a client key while editing. */
  key: string;
  kind: LineKind;
  name: string;
  description: string;
  quantity: string;
  unit: string;
  /** Negative for a credit. */
  unitPriceCents: number;
  taxable: boolean;
}

export interface ChangeOrderContent {
  title: string;
  reason: string;
  scheduleImpactDays: number;
  taxRateBp: number;
  billing: ChangeOrderBilling;
  lines: ChangeOrderLine[];
}

export interface ChangeOrderTotals {
  /** Revenue before tax; negative for a net credit. */
  subtotalCents: number;
  taxableCents: number;
  taxCents: number;
  totalCents: number;
  lineAmounts: Record<string, number>;
}

export function calculateChangeOrder(content: Pick<ChangeOrderContent, 'lines' | 'taxRateBp'>): ChangeOrderTotals {
  const lineAmounts: Record<string, number> = {};
  let subtotal = 0;
  let taxable = 0;
  for (const l of content.lines) {
    const amount = signedLineAmountCents(l.quantity, l.unitPriceCents);
    lineAmounts[l.key] = amount;
    subtotal += amount;
    if (l.taxable) taxable += amount;
  }
  const tax = signedPercentOf(taxable, content.taxRateBp);
  return { subtotalCents: subtotal, taxableCents: taxable, taxCents: tax, totalCents: subtotal + tax, lineAmounts };
}

/** Reasons a change order can't be sent yet (empty when ready). */
export function changeOrderProblems(content: ChangeOrderContent): string[] {
  const problems: string[] = [];
  if (!content.title.trim()) problems.push('Give the change order a title.');
  if (!content.reason.trim()) problems.push('Explain the reason for the change.');
  if (content.lines.length === 0) problems.push('Add at least one line.');
  content.lines.forEach((l, i) => {
    if (!l.name.trim()) problems.push(`Line ${i + 1} needs a description.`);
    if (parseQuantity(l.quantity) === null) problems.push(`Line ${i + 1} needs a quantity above zero (up to three decimals).`);
  });
  if (content.lines.length > 0 && content.lines.every((l) => l.unitPriceCents === 0) && content.scheduleImpactDays === 0) {
    problems.push('This change order changes neither the price nor the schedule.');
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Reconciliation and payments
// ---------------------------------------------------------------------------

export interface PaymentItemInput {
  id: string;
  position: number;
  kind: PaymentItemKind;
  /** Negative for a change-order credit. */
  amountCents: number;
  dueOn: string | null;
  /** Null when the item isn't linked to a milestone. */
  milestoneCompleted: boolean | null;
  /** For change-order items: when they are billed. */
  billing?: ChangeOrderBilling | null;
}

export interface PaymentInput {
  amountCents: number;
  paymentItemId: string | null;
}

export type PaymentItemStatus = 'paid' | 'partial' | 'overdue' | 'due' | 'upcoming' | 'credit';
export const PAYMENT_ITEM_STATUS_LABELS: Record<PaymentItemStatus, string> = {
  paid: 'Paid',
  partial: 'Part paid',
  overdue: 'Overdue',
  due: 'Due',
  upcoming: 'Not yet due',
  credit: 'Credit',
};

export interface PaymentItemState {
  id: string;
  /** The item's amount after credits are applied (to the final payment first, then the latest charges). */
  netCents: number;
  paidCents: number;
  outstandingCents: number;
  isDue: boolean;
  status: PaymentItemStatus;
}

export interface ProjectReconciliation {
  originalContractCents: number;
  approvedChangeOrdersCents: number;
  revisedContractCents: number;
  /** Sum of the billing schedule; equal to the revised contract when it reconciles. */
  scheduledCents: number;
  paidCents: number;
  /** Revised contract minus payments; negative when the customer has paid more. */
  outstandingCents: number;
  /** Outstanding on items that are due now. */
  dueNowCents: number;
  overdueCents: number;
  reconciles: boolean;
  items: PaymentItemState[];
}

/** Whether a billing item is due today: its date, its milestone, else its kind. */
export function isItemDue(item: Pick<PaymentItemInput, 'kind' | 'dueOn' | 'milestoneCompleted' | 'billing'>, today: string, projectCompleted: boolean): { due: boolean; overdue: boolean } {
  if (item.dueOn) return { due: item.dueOn <= today, overdue: item.dueOn < today };
  if (item.milestoneCompleted !== null) return { due: item.milestoneCompleted, overdue: false };
  switch (item.kind) {
    case 'deposit':
      return { due: true, overdue: false };
    case 'progress':
      return { due: false, overdue: false };
    case 'final':
      return { due: projectCompleted, overdue: false };
    case 'change_order':
      return { due: item.billing === 'with_final' ? projectCompleted : true, overdue: false };
  }
}

/**
 * Reconciles a project's money: original contract + approved change orders
 * = revised contract = the billing schedule; revised contract − payments
 * = outstanding. Payments linked to an item count there first; the rest is
 * applied to the earliest items still open.
 */
export function reconcileProject(input: {
  originalContractCents: number;
  approvedChangeOrderTotals: number[];
  items: PaymentItemInput[];
  payments: PaymentInput[];
  today: string;
  projectCompleted: boolean;
}): ProjectReconciliation {
  const approved = input.approvedChangeOrderTotals.reduce((a, b) => a + b, 0);
  const revised = input.originalContractCents + approved;
  const items = [...input.items].sort((a, b) => a.position - b.position);
  const scheduled = items.reduce((a, i) => a + i.amountCents, 0);
  const paid = input.payments.reduce((a, p) => a + p.amountCents, 0);

  // Credits reduce the balance: the final payment first, then the latest charges.
  const net = new Map(items.map((i) => [i.id, Math.max(i.amountCents, 0)]));
  let credit = -items.reduce((a, i) => a + Math.min(i.amountCents, 0), 0);
  const creditOrder = [...items.filter((i) => i.kind === 'final'), ...[...items].reverse().filter((i) => i.kind !== 'final')];
  for (const i of creditOrder) {
    if (credit <= 0) break;
    const n = net.get(i.id)!;
    const take = Math.min(n, credit);
    net.set(i.id, n - take);
    credit -= take;
  }

  const allocated = new Map(items.map((i) => [i.id, 0]));
  let unlinked = 0;
  for (const p of input.payments) {
    if (p.paymentItemId && allocated.has(p.paymentItemId)) allocated.set(p.paymentItemId, allocated.get(p.paymentItemId)! + p.amountCents);
    else unlinked += p.amountCents;
  }
  // Any linked overpayment rolls into the pool for later items.
  for (const i of items) {
    const over = allocated.get(i.id)! - net.get(i.id)!;
    if (over > 0) {
      allocated.set(i.id, net.get(i.id)!);
      unlinked += over;
    }
  }
  for (const i of items) {
    if (unlinked <= 0) break;
    const room = net.get(i.id)! - allocated.get(i.id)!;
    const take = Math.min(room, unlinked);
    allocated.set(i.id, allocated.get(i.id)! + take);
    unlinked -= take;
  }

  let dueNow = 0;
  let overdue = 0;
  const states: PaymentItemState[] = items.map((i) => {
    const netCents = net.get(i.id)!;
    const paidCents = allocated.get(i.id)!;
    const outstandingCents = netCents - paidCents;
    const { due, overdue: late } = isItemDue(i, input.today, input.projectCompleted);
    let status: PaymentItemStatus;
    // A credit line, or a charge that a credit fully offsets.
    if (i.amountCents < 0 || (netCents === 0 && i.amountCents > 0)) status = 'credit';
    else if (outstandingCents <= 0) status = 'paid';
    else if (due && late) status = 'overdue';
    else if (paidCents > 0) status = 'partial';
    else status = due ? 'due' : 'upcoming';
    if (due && outstandingCents > 0) dueNow += outstandingCents;
    if (late && outstandingCents > 0) overdue += outstandingCents;
    return { id: i.id, netCents, paidCents, outstandingCents, isDue: due, status };
  });

  return {
    originalContractCents: input.originalContractCents,
    approvedChangeOrdersCents: approved,
    revisedContractCents: revised,
    scheduledCents: scheduled,
    paidCents: paid,
    outstandingCents: revised - paid,
    dueNowCents: dueNow,
    overdueCents: overdue,
    reconciles: scheduled === revised,
    items: states,
  };
}

// ---------------------------------------------------------------------------
// Profitability
// ---------------------------------------------------------------------------

export interface CategoryResult {
  category: CostCategory;
  budgetCents: number | null;
  actualCents: number;
  /** Budget − actual; negative when over budget. Null without a budget. */
  varianceCents: number | null;
}

export interface Profitability {
  /** Revenue before tax: the accepted estimate plus approved change orders. */
  revenueCents: number;
  costCents: number;
  grossProfitCents: number;
  /** Gross margin in basis points; null without revenue. */
  marginBp: number | null;
  budgetCents: number | null;
  /** Revenue − budget, the margin the budget plans for. Null without a budget. */
  plannedProfitCents: number | null;
  categories: CategoryResult[];
}

export function profitability(input: {
  originalRevenueCents: number;
  approvedChangeOrderSubtotals: number[];
  costs: { category: CostCategory; amountCents: number }[];
  budgets: { category: CostCategory; budgetCents: number }[];
}): Profitability {
  const revenue = input.originalRevenueCents + input.approvedChangeOrderSubtotals.reduce((a, b) => a + b, 0);
  const actual = new Map<CostCategory, number>(COST_CATEGORIES.map((c) => [c, 0]));
  for (const c of input.costs) actual.set(c.category, actual.get(c.category)! + c.amountCents);
  const budget = new Map(input.budgets.map((b) => [b.category, b.budgetCents]));
  const cost = [...actual.values()].reduce((a, b) => a + b, 0);
  const profit = revenue - cost;
  const budgetTotal = input.budgets.length ? input.budgets.reduce((a, b) => a + b.budgetCents, 0) : null;
  return {
    revenueCents: revenue,
    costCents: cost,
    grossProfitCents: profit,
    marginBp: revenue > 0 ? Number(divRoundSigned(BigInt(profit) * 10_000n, BigInt(revenue))) : null,
    budgetCents: budgetTotal,
    plannedProfitCents: budgetTotal === null ? null : revenue - budgetTotal,
    categories: COST_CATEGORIES.map((category) => {
      const b = budget.get(category) ?? null;
      const a = actual.get(category)!;
      return { category, budgetCents: b, actualCents: a, varianceCents: b === null ? null : b - a };
    }),
  };
}

/** 2450 → "24.5%", −300 → "−3%" */
export function formatMargin(bp: number | null): string {
  if (bp === null) return '—';
  const s = (Math.abs(bp) / 100).toFixed(2).replace(/\.?0+$/, '');
  return `${bp < 0 ? '−' : ''}${s}%`;
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Signed amounts for credits: −$200.00 */
export function formatSignedUsd(cents: number): string {
  return `${cents < 0 ? '−' : ''}${usd.format(Math.abs(cents) / 100)}`;
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/** Reasons a project can't be completed yet, in plain language (empty when ready). */
export function completionProblems(input: { openTasks: number; openPunchItems: number; pendingChangeOrders: number; submittedPunchItems?: number }): string[] {
  const problems: string[] = [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (input.openTasks) problems.push(`${plural(input.openTasks, 'task is', 'tasks are')} still open.`);
  if (input.openPunchItems) problems.push(`${plural(input.openPunchItems, 'punch list item is', 'punch list items are')} still open.`);
  if (input.submittedPunchItems) problems.push(`${plural(input.submittedPunchItems, 'submitted punch item is', 'submitted punch items are')} awaiting approval.`);
  if (input.pendingChangeOrders) problems.push(`${plural(input.pendingChangeOrders, 'change order is', 'change orders are')} still in draft or awaiting the customer.`);
  return problems;
}

// ---------------------------------------------------------------------------
// API contracts
// ---------------------------------------------------------------------------


export interface ProjectRef {
  id: string;
  number: number;
  title: string;
  status: ProjectStatus;
}

export interface ProjectListItem extends ProjectRef {
  customer: CustomerRef;
  opportunity: { id: string; title: string };
  estimate: { id: string; number: number; version: number };
  projectManager: PersonRef | null;
  startOn: string | null;
  targetCompletionOn: string | null;
  openTasks: number;
  openPunchItems: number;
  /** Start of the next scheduled visit. */
  nextVisitAt: string | null;
  /** Null for people who don't see money (field crew). */
  revisedContractCents: number | null;
  outstandingCents: number | null;
  createdAt: string;
  updatedAt: string;
}

/** GET /api/projects */
export interface ProjectListResponse {
  items: ProjectListItem[];
  total: number;
}

export interface ProjectMember {
  user: PersonRef & { role: Role };
  role: MemberRole;
  addedAt: string;
}

export interface ScopeItem {
  id: string;
  position: number;
  source: 'estimate' | 'change_order';
  changeOrderNumber: number | null;
  sectionTitle: string;
  sectionKind: 'included' | 'optional' | 'choice' | 'change_order';
  kind: LineKind;
  name: string;
  description: string | null;
  quantity: string;
  unit: string;
  taxable: boolean;
  /** Null for people who don't see prices (field crew). */
  unitPriceCents: number | null;
  amountCents: number | null;
}

export interface Milestone {
  id: string;
  position: number;
  title: string;
  dueOn: string | null;
  completedAt: string | null;
  completedBy: PersonRef | null;
}

export interface ProjectTask {
  id: string;
  kind: TaskKind;
  milestoneId: string | null;
  title: string;
  description: string | null;
  location: string | null;
  assignee: PersonRef | null;
  dueOn: string | null;
  status: TaskStatus;
  completedAt: string | null;
  completedBy: PersonRef | null;
  createdBy: PersonRef | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleEntry {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: ScheduleStatus;
  notes: string | null;
  crew: PersonRef[];
}

export interface VendorRef {
  id: string;
  name: string;
}

export interface Vendor extends VendorRef {
  kind: VendorKind;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  notes: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Material {
  id: string;
  scopeItemId: string | null;
  vendor: VendorRef | null;
  description: string;
  quantity: string;
  unit: string;
  status: MaterialStatus;
  poNumber: string | null;
  orderedOn: string | null;
  expectedOn: string | null;
  receivedOn: string | null;
  /** Null for people who don't see money. */
  expectedCostCents: number | null;
  notes: string | null;
  updatedAt: string;
}

export interface ChangeOrderApproval {
  decision: 'approved' | 'rejected';
  signerName: string | null;
  method: ApprovalMethod | null;
  decidedAt: string;
  reason: string | null;
  note: string | null;
  recordedBy: PersonRef;
  recordedAt: string;
}

export interface ChangeOrderSummary {
  id: string;
  number: number;
  status: ChangeOrderStatus;
  title: string;
  totalCents: number;
  scheduleImpactDays: number;
  sentAt: string | null;
  decidedAt: string | null;
  updatedAt: string;
}

/** GET /api/projects/:id/change-orders/:number */
export interface ChangeOrderDetail extends ChangeOrderSummary {
  projectId: string;
  projectNumber: number;
  content: ChangeOrderContent;
  totals: ChangeOrderTotals;
  /** Reasons it can't be sent yet (drafts only). */
  problems: string[];
  sentBy: PersonRef | null;
  approval: ChangeOrderApproval | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdBy: PersonRef | null;
  createdAt: string;
}

export interface PaymentItem {
  id: string;
  position: number;
  kind: PaymentItemKind;
  label: string;
  dueText: string | null;
  amountCents: number;
  source: 'estimate' | 'change_order';
  changeOrderNumber: number | null;
  milestoneId: string | null;
  dueOn: string | null;
  state: PaymentItemState;
  /** Billed on issued invoices (Milestone 8), and their numbers. */
  invoicedCents: number;
  invoiceNumbers: number[];
}

export interface Payment {
  id: string;
  /** RCT number (Milestone 8). */
  receiptNumber: number | null;
  /** Applied to invoices (Milestone 8). */
  allocatedCents: number;
  paymentItemId: string | null;
  receivedOn: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string | null;
  note: string | null;
  recordedBy: PersonRef;
  recordedAt: string;
  voidedAt: string | null;
  voidedBy: PersonRef | null;
  voidReason: string | null;
}

export interface Cost {
  id: string;
  category: CostCategory;
  incurredOn: string;
  vendor: VendorRef | null;
  materialId: string | null;
  description: string;
  reference: string | null;
  amountCents: number;
  recordedBy: PersonRef;
  recordedAt: string;
  voidedAt: string | null;
  voidedBy: PersonRef | null;
  voidReason: string | null;
}

export interface ProjectReference {
  id: string;
  kind: ReferenceKind;
  title: string;
  url: string;
  addedBy: PersonRef | null;
  createdAt: string;
}

export interface ProjectUpdate {
  id: string;
  kind: UpdateKind;
  body: string;
  author: PersonRef | null;
  occurredAt: string;
  references: ProjectReference[];
}

export interface ProjectEvent {
  id: string;
  kind: ProjectEventKind;
  occurredAt: string;
  actor: PersonRef | null;
  details: Record<string, unknown>;
}

export interface ProjectDetail extends ProjectRef {
  notes: string | null;
  startOn: string | null;
  targetCompletionOn: string | null;
  customer: CustomerRef & { email: string | null; phone: string | null };
  property: { id: string; address: string } | null;
  opportunity: { id: string; title: string };
  estimate: { id: string; number: number; version: number; acceptedAt: string; signerName: string };
  projectManager: PersonRef | null;
  /** Set when this is an explicitly authorized additional project from the same estimate. */
  duplicate: { reason: string; authorizedBy: PersonRef } | null;
  completion: { completedAt: string; signedBy: string; signedOn: string; note: string | null } | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdBy: PersonRef | null;
  createdAt: string;
  updatedAt: string;
}

/** What the signed-in person may see and do on this project (the API enforces it). */
export interface ProjectAccess {
  /** Managing the project: planning, scope changes, change orders. */
  write: boolean;
  /** Prices, the billing schedule and payments. */
  money: boolean;
  /** Budgets, costs and profitability. */
  financials: boolean;
  payments: boolean;
  manage: boolean;
  /** Field crew view: their tasks and progress updates only. */
  fieldOnly: boolean;
}

/** GET /api/projects/:id */
export interface ProjectDetailResponse {
  project: ProjectDetail;
  access: ProjectAccess;
  members: ProjectMember[];
  scope: ScopeItem[];
  milestones: Milestone[];
  tasks: ProjectTask[];
  schedule: ScheduleEntry[];
  materials: Material[];
  updates: ProjectUpdate[];
  /** Reasons the project can't be completed yet. */
  completionProblems: string[];
  /** Empty for field crew. */
  changeOrders: ChangeOrderSummary[];
  /** The rest is null for people who don't see money. */
  acceptedTotals: { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number } | null;
  reconciliation: ProjectReconciliation | null;
  paymentItems: PaymentItem[] | null;
  payments: Payment[] | null;
  /** The project's invoices, drafts included (Milestone 8). */
  invoices: InvoiceListItem[] | null;
  budgets: { category: CostCategory; budgetCents: number }[] | null;
  costs: Cost[] | null;
  profitability: Profitability | null;
  events: ProjectEvent[] | null;
}

export interface ProjectReportRow {
  project: ProjectRef & { customer: CustomerRef };
  revisedContractCents: number;
  revenueCents: number;
  costCents: number;
  grossProfitCents: number;
  marginBp: number | null;
  paidCents: number;
  outstandingCents: number;
}

/** GET /api/projects/report */
export interface ProjectReport {
  rows: ProjectReportRow[];
  totals: Omit<ProjectReportRow, 'project' | 'marginBp'> & { marginBp: number | null; count: number };
}

/** People who can be put on a project. */
export interface AssignablePerson extends PersonRef {
  role: Role;
}
