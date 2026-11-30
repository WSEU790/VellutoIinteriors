import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Ban,
  CalendarPlus,
  CircleCheck,
  CircleX,
  ClipboardCheck,
  Download,
  FilePen,
  FilePlus,
  Flag,
  Hammer,
  HandCoins,
  ListChecks,
  MessageSquareText,
  Package,
  Pencil,
  PiggyBank,
  Receipt,
  RotateCcw,
  Send,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';
import {
  CHANGE_ORDER_STATUS_LABELS,
  COST_CATEGORY_LABELS,
  MATERIAL_STATUS_LABELS,
  MEMBER_ROLE_LABELS,
  PAYMENT_ITEM_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PROJECT_STATUS_LABELS,
  TASK_STATUS_LABELS,
  formatSignedUsd,
  formatUsd,
  projectNumber,
  type ChangeOrderStatus,
  type CostCategory,
  type MaterialStatus,
  type MemberRole,
  type PaymentItemStatus,
  type PaymentMethod,
  type ProjectEvent,
  type ProjectRef,
  type ProjectStatus,
  type TaskStatus,
} from '@velluto/shared';
import { ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import { dayToDate } from './pipeline';
import { Card, type TimelineItem } from './record';

const PROJECT_BADGE: Record<ProjectStatus, string> = {
  planning: 'badge-neutral',
  scheduled: 'badge-gold',
  in_progress: 'badge-gold',
  on_hold: 'badge-danger',
  punch_list: 'badge-gold',
  completed: 'badge-teal',
  cancelled: 'badge-neutral',
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return <span className={PROJECT_BADGE[status]}>{PROJECT_STATUS_LABELS[status]}</span>;
}

const CO_BADGE: Record<ChangeOrderStatus, string> = { draft: 'badge-neutral', sent: 'badge-gold', approved: 'badge-teal', rejected: 'badge-danger', void: 'badge-neutral' };

export function ChangeOrderStatusBadge({ status }: { status: ChangeOrderStatus }) {
  return <span className={CO_BADGE[status]}>{CHANGE_ORDER_STATUS_LABELS[status]}</span>;
}

const PAYMENT_BADGE: Record<PaymentItemStatus, string> = { paid: 'badge-teal', partial: 'badge-gold', overdue: 'badge-danger', due: 'badge-gold', upcoming: 'badge-neutral', credit: 'badge-neutral' };

export function PaymentStatusBadge({ status }: { status: PaymentItemStatus }) {
  return <span className={PAYMENT_BADGE[status]}>{PAYMENT_ITEM_STATUS_LABELS[status]}</span>;
}

const TASK_BADGE: Record<TaskStatus, string> = { submitted: 'badge-danger', open: 'badge-neutral', in_progress: 'badge-gold', done: 'badge-teal', cancelled: 'badge-neutral' };

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return <span className={TASK_BADGE[status]}>{TASK_STATUS_LABELS[status]}</span>;
}

const MATERIAL_BADGE: Record<MaterialStatus, string> = { to_order: 'badge-danger', ordered: 'badge-gold', received: 'badge-teal', installed: 'badge-teal', cancelled: 'badge-neutral' };

export function MaterialStatusBadge({ status }: { status: MaterialStatus }) {
  return <span className={MATERIAL_BADGE[status]}>{MATERIAL_STATUS_LABELS[status]}</span>;
}

/** A calendar date ("2027-01-11") in words, or a dash. */
export const day = (d: string | null | undefined) => (d ? formatDate(dayToDate(d).toISOString()) : '—');

/** Money in a table cell: credits in a muted tone with a minus sign. */
export function Money({ cents, className = '' }: { cents: number | null; className?: string }) {
  if (cents === null) return <span className="text-ivory-dim">—</span>;
  return <span className={`tabular ${cents < 0 ? 'text-teal-200' : ''} ${className}`}>{formatSignedUsd(cents)}</span>;
}

/** "-600" / "1,250.50" → signed cents; "" → null; invalid → undefined. */
export function parseSignedMoney(input: string): number | null | undefined {
  const cleaned = input.replace(/[$,\s]/g, '').replace(/^[−–]/, '-');
  if (cleaned === '' || cleaned === '-') return null;
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return undefined;
  return Math.round(Number(cleaned) * 100);
}

export const signedCentsToInput = (cents: number) => (cents / 100).toFixed(cents % 100 ? 2 : 0);

const EVENT: Record<ProjectEvent['kind'], { icon: LucideIcon; label: string }> = {
  created: { icon: Hammer, label: 'Project created' },
  updated: { icon: Pencil, label: 'Details updated' },
  status_changed: { icon: Flag, label: 'Status changed' },
  completed: { icon: CircleCheck, label: 'Completed' },
  reopened: { icon: RotateCcw, label: 'Reopened' },
  cancelled: { icon: Ban, label: 'Cancelled' },
  member_added: { icon: UserPlus, label: 'Added to the team' },
  member_removed: { icon: UserMinus, label: 'Removed from the team' },
  milestone_added: { icon: Flag, label: 'Milestone added' },
  milestone_updated: { icon: Flag, label: 'Milestone updated' },
  milestone_completed: { icon: CircleCheck, label: 'Milestone completed' },
  task_added: { icon: ListChecks, label: 'Task added' },
  task_updated: { icon: ListChecks, label: 'Task updated' },
  schedule_added: { icon: CalendarPlus, label: 'Visit booked' },
  schedule_updated: { icon: CalendarPlus, label: 'Visit updated' },
  material_added: { icon: Package, label: 'Material added' },
  material_updated: { icon: Package, label: 'Material updated' },
  budget_updated: { icon: PiggyBank, label: 'Budget updated' },
  cost_recorded: { icon: Receipt, label: 'Cost recorded' },
  cost_voided: { icon: Ban, label: 'Cost voided' },
  payment_item_updated: { icon: HandCoins, label: 'Payment schedule updated' },
  payment_recorded: { icon: HandCoins, label: 'Payment received' },
  payment_voided: { icon: Ban, label: 'Payment voided' },
  change_order_created: { icon: FilePlus, label: 'Change order created' },
  change_order_saved: { icon: FilePen, label: 'Change order saved' },
  change_order_sent: { icon: Send, label: 'Change order sent' },
  change_order_approved: { icon: ClipboardCheck, label: 'Change order approved' },
  change_order_rejected: { icon: CircleX, label: 'Change order rejected' },
  change_order_voided: { icon: Ban, label: 'Change order voided' },
  update_posted: { icon: MessageSquareText, label: 'Progress update' },
  pdf_generated: { icon: Download, label: 'PDF generated' },
  invoice_issued: { icon: Receipt, label: 'Invoice issued' },
  invoice_voided: { icon: Ban, label: 'Invoice voided' },
  allocation_added: { icon: HandCoins, label: 'Payment applied' },
  allocation_voided: { icon: Ban, label: 'Payment removed from invoice' },
};

const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  projectManagerUserId: 'Project manager',
  propertyId: 'Property',
  startOn: 'Start',
  targetCompletionOn: 'Target completion',
  notes: 'Notes',
  status: 'Status',
  dueOn: 'Due',
  assigneeUserId: 'Assignee',
  vendorId: 'Vendor',
  poNumber: 'PO',
  expectedOn: 'Expected',
  orderedOn: 'Ordered',
  receivedOn: 'Received',
  expectedCostCents: 'Expected cost',
  milestoneId: 'Milestone',
};

function changeLines(changes: unknown): string[] {
  if (!changes || typeof changes !== 'object') return [];
  return Object.entries(changes as Record<string, { from?: unknown; to?: unknown } | unknown>).map(([k, c]) => {
    const label = FIELD_LABELS[k] ?? k;
    if (c && typeof c === 'object' && 'to' in c) {
      const to = (c as { to: unknown }).to;
      if (k.endsWith('UserId') || k.endsWith('Id')) return `${label} changed`;
      if (k.endsWith('Cents')) return `${label}: ${typeof to === 'number' ? formatUsd(to) : 'none'}`;
      return `${label}: ${to === null || to === '' ? 'none' : String(to).replace(/_/g, ' ')}`;
    }
    return `${label}: ${String(c)}`;
  });
}

const co = (n: unknown) => `CO-${String(n)}`;

/** One entry of a project's trail, in plain language. */
export function describeProjectEvent(e: ProjectEvent): TimelineItem {
  const d = e.details;
  const kind = EVENT[e.kind] ?? { icon: Pencil, label: e.kind };
  let title = kind.label;
  const lines: string[] = [];
  switch (e.kind) {
    case 'created':
      title = `Project created from estimate E-${String(d.estimateNumber)} (version ${String(d.version)})`;
      lines.push(`Original contract ${formatUsd(Number(d.originalContractCents))} · ${String(d.scopeItems)} scope lines`);
      if (d.duplicateReason) lines.push(`Additional project authorized: ${String(d.duplicateReason)}`);
      break;
    case 'status_changed':
      title = `Status: ${PROJECT_STATUS_LABELS[d.from as ProjectStatus] ?? String(d.from)} → ${PROJECT_STATUS_LABELS[d.to as ProjectStatus] ?? String(d.to)}`;
      break;
    case 'completed':
      lines.push(`Signed off by ${String(d.signedBy)} on ${day(String(d.signedOn))}`);
      if (typeof d.outstandingCents === 'number') lines.push(d.outstandingCents > 0 ? `Balance outstanding ${formatUsd(d.outstandingCents)}` : 'Paid in full');
      break;
    case 'reopened':
    case 'cancelled':
      if (d.reason) lines.push(String(d.reason));
      break;
    case 'member_added':
      title = `${String(d.name)} added as ${MEMBER_ROLE_LABELS[d.role as MemberRole]?.toLowerCase() ?? String(d.role)}`;
      if (d.automatic) lines.push('Assigned to work on the project');
      break;
    case 'member_removed':
      title = `${String(d.name ?? 'Someone')} removed from the team`;
      break;
    case 'task_added':
      title = d.submitted ? `Punch item submitted: ${String(d.title ?? '')}` : `${kind.label}: ${String(d.title ?? '')}`;
      break;
    case 'task_updated':
      if (d.approval) {
        title = `Punch item ${String(d.approval)}: ${String(d.title ?? '')}`;
        if (d.submittedBy) lines.push(`Submitted by ${String(d.submittedBy)}`);
        if (d.reason) lines.push(String(d.reason));
        break;
      }
      title = `${kind.label}: ${String(d.title ?? '')}`;
      lines.push(...changeLines(d.changes));
      break;
    case 'milestone_added':
    case 'milestone_updated':
    case 'milestone_completed':
    case 'schedule_added':
    case 'schedule_updated':
      title = `${kind.label}: ${String(d.title ?? '')}`;
      lines.push(...changeLines(d.changes));
      if (e.kind === 'schedule_added') lines.push(`${new Date(String(d.startsAt)).toLocaleString()} · ${(d.crew as string[] | undefined)?.join(', ') || 'No crew yet'}`);
      if (d.overlapConfirmed) lines.push('Booked over another visit, confirmed');
      break;
    case 'material_added':
    case 'material_updated':
      title = `${kind.label}: ${String(d.description ?? '')}`;
      lines.push(...changeLines(d.changes));
      break;
    case 'budget_updated':
      lines.push(
        ...Object.entries((d.changes ?? {}) as Record<string, { to: number | null }>).map(
          ([c, v]) => `${COST_CATEGORY_LABELS[c as CostCategory] ?? c}: ${v.to === null ? 'removed' : formatUsd(v.to)}`,
        ),
      );
      break;
    case 'cost_recorded':
      lines.push(`${String(d.category)} · ${String(d.description)} · ${formatSignedUsd(Number(d.amountCents))}`);
      break;
    case 'payment_recorded':
      lines.push(`${formatUsd(Number(d.amountCents))} · ${PAYMENT_METHOD_LABELS[d.method as PaymentMethod] ?? String(d.method)}${d.item ? ` · ${String(d.item)}` : ''}`);
      break;
    case 'payment_voided':
    case 'cost_voided':
      lines.push(`${formatSignedUsd(Number(d.amountCents))} · ${String(d.reason)}`);
      break;
    case 'change_order_created':
    case 'change_order_saved':
    case 'change_order_sent':
      title = `${kind.label}: ${co(d.number)} ${String(d.title ?? '')}`;
      if (typeof d.totalCents === 'number') lines.push(`Total ${formatSignedUsd(d.totalCents)}`);
      break;
    case 'change_order_approved':
      title = `${co(d.number)} approved: ${String(d.title ?? '')}`;
      lines.push(`${String(d.signerName)} · ${formatSignedUsd(Number(d.totalCents))} · revised contract ${formatUsd(Number(d.revisedContractCents))}`);
      if (d.targetCompletionOn) lines.push(`Target completion moved to ${day((d.targetCompletionOn as { to: string }).to)}`);
      break;
    case 'change_order_rejected':
    case 'change_order_voided':
      title = `${co(d.number)} ${e.kind === 'change_order_rejected' ? 'rejected' : 'voided'}: ${String(d.title ?? '')}`;
      if (d.reason) lines.push(String(d.reason));
      break;
    case 'update_posted':
      title = `${kind.label}${Number(d.references) ? ` with ${String(d.references)} link${Number(d.references) === 1 ? '' : 's'}` : ''}`;
      break;
    case 'pdf_generated':
      title = d.receipt ? `Receipt ${String(d.receipt)} printed` : `PDF of ${co(d.changeOrder)}`;
      break;
    case 'invoice_issued':
      title = `Invoice ${String(d.invoice)} issued`;
      lines.push(`${formatUsd(Number(d.totalCents))} · due ${day(String(d.dueDate))}`);
      break;
    case 'invoice_voided':
      title = `Invoice ${String(d.invoice)} voided`;
      if (d.reason) lines.push(String(d.reason));
      break;
    case 'allocation_added':
    case 'allocation_voided':
      title = `${e.kind === 'allocation_added' ? 'Payment applied to' : 'Payment removed from'} ${String(d.invoice)}`;
      lines.push(`${formatUsd(Number(d.amountCents))}${d.receipt ? ` · ${String(d.receipt)}` : ''}${d.reason ? ` · ${String(d.reason)}` : ''}`);
      break;
    case 'updated':
    case 'payment_item_updated':
      lines.push(...changeLines(d.changes));
      break;
  }
  return { id: e.id, icon: kind.icon, title, lines, occurredAt: e.occurredAt, byline: e.actor?.fullName };
}

/**
 * Runs one form action at a time and keeps its error: the message and any
 * field errors from the API. `run` resolves true when the action succeeded.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Record<string, string>; apiMessage: string } | null>(null);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(
        err instanceof ApiError
          ? { message: Object.values(err.fieldErrors)[0] ?? err.message, fields: err.fieldErrors, apiMessage: err.message }
          : { message: 'Something went wrong. Please try again.', fields: {}, apiMessage: 'Something went wrong. Please try again.' },
      );
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

/** The projects of an opportunity or customer, linked. */
export function ProjectsCard({ projects }: { projects: ProjectRef[] }) {
  return (
    <Card title={`Projects (${projects.length})`}>
      {projects.length === 0 ? (
        <p className="text-sm text-ivory-dim">No projects yet. Accepted estimates become projects from the estimate page.</p>
      ) : (
        <ul className="space-y-2 text-sm">
          {projects.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2">
              <Link to={`/projects/${p.id}`} className="min-w-0 truncate text-gold-light hover:underline">
                {projectNumber(p.number)} {p.title}
              </Link>
              <ProjectStatusBadge status={p.status} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
