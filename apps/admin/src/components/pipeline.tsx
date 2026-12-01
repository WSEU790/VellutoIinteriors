import { useState } from 'react';
import { CalendarClock, CircleCheck, CirclePlus, CircleX, FilePen, FileText, Flag, Hammer, Mail, MessageSquareText, MoveRight, Pencil, Phone, RotateCcw, Sparkles, ThumbsDown, Trophy, UserRoundCheck, Users } from 'lucide-react';
import {
  LOST_REASON_LABELS,
  formatSignedUsd,
  type LeadDetail,
  type LostReason,
  type OpportunityActivity,
  type OpportunityStatus,
} from '@velluto/shared';
import { centsToInput, formatDate, formatMoney, parseMoney } from '../lib/format';
import type { TimelineItem } from './record';
import { Field } from './ui';
import { businessToday } from '../lib/dates';

/** A sensible starting title for the lead's opportunity: "Kitchen remodeling, Santos". */
export function defaultOpportunityTitle(lead: Pick<LeadDetail, 'name' | 'service'>): string {
  const surname = lead.name.trim().split(/\s+/).at(-1) ?? lead.name;
  return lead.service ? `${lead.service}, ${surname}` : `Project for ${lead.name.trim()}`;
}

const STATUS_BADGE: Record<OpportunityStatus, string> = { open: 'badge-gold', won: 'badge-teal', lost: 'badge-danger' };

/** "Estimate sent", or "Won" / "Lost" once closed. */
export function OpportunityBadge({ status, stageName }: { status: OpportunityStatus; stageName: string }) {
  return <span className={STATUS_BADGE[status]}>{status === 'open' ? stageName : status === 'won' ? 'Won' : 'Lost'}</span>;
}

/** A date-only value ("2026-12-15") as a local Date at noon, so time zones can't shift the day. */
export const dayToDate = (day: string) => new Date(`${day}T12:00:00`);

/** YYYY-MM-DD for a local date. */
export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Expected close date, flagged when it has passed while still open. */
export function CloseDate({ day, open, className = '' }: { day: string | null; open: boolean; className?: string }) {
  if (!day) return <span className={`text-ivory-dim ${className}`}>No close date</span>;
  const overdue = open && day < businessToday();
  return (
    <span className={`inline-flex items-center gap-1 ${overdue ? 'text-danger' : 'text-ivory-dim'} ${className}`}>
      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
      {overdue ? 'Overdue: ' : ''}
      {formatDate(dayToDate(day).toISOString(), { month: 'short', day: 'numeric', year: 'numeric' })}
    </span>
  );
}

/** A dollar amount typed as text, validated on blur. */
export function MoneyInput({
  label,
  cents,
  onChange,
  error,
  hint,
}: {
  label: string;
  cents: number | null;
  onChange: (cents: number | null, valid: boolean) => void;
  error?: string;
  hint?: string;
}) {
  const [text, setText] = useState(centsToInput(cents));
  const [local, setLocal] = useState<string | undefined>();
  return (
    <Field
      label={label}
      inputMode="decimal"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parseMoney(e.target.value);
        setLocal(parsed === undefined ? 'Enter an amount like 12500 or 12,500.50.' : undefined);
        onChange(parsed ?? null, parsed !== undefined);
      }}
      error={local ?? error}
      hint={hint}
    />
  );
}

const KIND_ICON = {
  created: Sparkles,
  note: MessageSquareText,
  call: Phone,
  email: Mail,
  meeting: Users,
  stage_changed: MoveRight,
  updated: Pencil,
  assigned: UserRoundCheck,
  won: Trophy,
  lost: ThumbsDown,
  reopened: RotateCcw,
  estimate_issued: FileText,
  estimate_accepted: CircleCheck,
  estimate_declined: CircleX,
  project_created: Hammer,
  project_completed: Flag,
  change_order_approved: FilePen,
} as const;

const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  service: 'Service',
  valueCents: 'Value',
  expectedCloseOn: 'Expected close',
  outcomeNote: 'Outcome note',
  lostReason: 'Loss reason',
  property: 'Property',
};

function describeValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (field === 'valueCents') return formatMoney(Number(value));
  if (field === 'expectedCloseOn') return formatDate(dayToDate(String(value)).toISOString());
  if (field === 'lostReason') return LOST_REASON_LABELS[value as LostReason] ?? String(value);
  if (field === 'outcomeNote') return '(updated)';
  return String(value);
}

/** One line of an opportunity timeline, in plain language. */
export function describeOpportunityActivity(a: Pick<OpportunityActivity, 'kind' | 'body' | 'details' | 'author'>): Pick<TimelineItem, 'icon' | 'title' | 'lines'> {
  const d = a.details;
  const icon = KIND_ICON[a.kind as keyof typeof KIND_ICON] ?? CirclePlus;
  const note = typeof d.note === 'string' && d.note ? [d.note] : [];
  switch (a.kind) {
    case 'created':
      return { icon, title: d.via === 'lead' ? 'Added to the pipeline from a lead' : 'Opportunity created', lines: d.status === 'won' ? ['Already won when added'] : [] };
    case 'stage_changed':
      return { icon, title: `Moved: ${(d.from as { name?: string })?.name ?? '?'} → ${(d.to as { name?: string })?.name ?? '?'}`, lines: [] };
    case 'assigned': {
      const to = (d.to as { fullName?: string } | null)?.fullName;
      return { icon, title: to ? `Assigned to ${to}` : 'Unassigned', lines: [] };
    }
    case 'won': {
      const was = d.previousValueCents !== undefined ? [`Value was ${formatMoney(d.previousValueCents as number | null)}`] : [];
      return { icon, title: `Won${typeof d.valueCents === 'number' ? `: ${formatMoney(d.valueCents)}` : ''}`, lines: [`At stage ${String(d.stage ?? '')}`, ...was, ...note] };
    }
    case 'lost':
      return { icon, title: `Lost: ${LOST_REASON_LABELS[d.reason as LostReason] ?? String(d.reason)}`, lines: [`At stage ${String(d.stage ?? '')}`, ...note] };
    case 'estimate_issued':
      return { icon, title: `Estimate E-${String(d.number)} issued (version ${String(d.version)})`, lines: [`Total ${formatMoney(Number(d.totalCents))}`] };
    case 'estimate_accepted':
      return { icon, title: `Estimate E-${String(d.number)} accepted (version ${String(d.version)})`, lines: [`${String(d.signerName)} · ${formatMoney(Number(d.totalCents))}`] };
    case 'estimate_declined':
      return { icon, title: `Estimate E-${String(d.number)} declined (version ${String(d.version)})`, lines: d.reason ? [String(d.reason)] : [] };
    case 'reopened':
      return { icon, title: `Reopened (was ${d.from === 'won' ? 'won' : 'lost'})`, lines: [] };
    case 'project_created':
      return { icon, title: `Project P-${String(d.number)} started from estimate E-${String(d.estimateNumber)}`, lines: [String(d.title ?? ''), ...(d.duplicate ? ['Additional project, authorized'] : [])].filter(Boolean) };
    case 'project_completed':
      return {
        icon,
        title: `Project P-${String(d.number)} completed`,
        lines: typeof d.outstandingCents === 'number' && d.outstandingCents > 0 ? [`Balance outstanding ${formatMoney(d.outstandingCents)}`] : ['Paid in full'],
      };
    case 'change_order_approved':
      return {
        icon,
        title: `Change order CO-${String(d.number)} approved on P-${String(d.projectNumber)}`,
        lines: [`${String(d.title ?? '')} · ${formatSignedUsd(Number(d.totalCents))}`, `Revised contract ${formatMoney(Number(d.revisedContractCents))}`],
      };
    case 'updated': {
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      return {
        icon,
        title: 'Details updated',
        lines: Object.entries(changes).map(([f, c]) => (f === 'outcomeNote' ? 'Outcome note updated' : `${FIELD_LABELS[f] ?? f}: ${describeValue(f, c.from)} → ${describeValue(f, c.to)}`)),
      };
    }
    default: {
      const label = { note: 'Note', call: 'Call', email: 'Email', meeting: 'Meeting' }[a.kind as string] ?? String(a.kind);
      return { icon, title: label, lines: a.body ? [a.body] : [] };
    }
  }
}
