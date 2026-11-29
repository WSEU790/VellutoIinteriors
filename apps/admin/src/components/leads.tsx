import { CalendarClock, CirclePlus, Handshake, Mail, MessageSquareText, Pencil, Phone, Sparkles, UserRoundCheck, Users, type LucideIcon } from 'lucide-react';
import { customerNumber, LEAD_STATUS_INFO, LOST_REASON_LABELS, type LeadActivity, type LeadStatus, type LostReason } from '@velluto/shared';
import { followUpState, formatDate, formatMoney } from '../lib/format';

const STATUS_BADGE: Record<LeadStatus, string> = {
  new: 'badge-gold',
  contacted: 'badge-teal',
  consultation_scheduled: 'badge-teal',
  estimate_sent: 'badge-teal',
  won: 'badge-teal',
  lost: 'badge-danger',
  archived: 'badge-neutral',
};

export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  return <span className={STATUS_BADGE[status]}>{LEAD_STATUS_INFO[status].label}</span>;
}

const FOLLOW_UP_STYLE = {
  overdue: 'text-danger',
  today: 'text-gold-light',
  soon: 'text-teal-300',
  later: 'text-ivory-dim',
} as const;

export function FollowUpLabel({ iso, className = '' }: { iso: string | null; className?: string }) {
  const state = followUpState(iso);
  if (!state) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs ${FOLLOW_UP_STYLE[state.tone]} ${className}`}>
      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
      {state.label}
    </span>
  );
}

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  location: 'Location',
  service: 'Service',
  budget: 'Budget',
  timeline: 'Timeline',
  description: 'Project description',
  nextFollowUpAt: 'Follow-up',
  consultationAt: 'Consultation',
  estimatedValueCents: 'Estimated value',
  lostReason: 'Lost reason',
  source: 'Source',
  campaign: 'Campaign',
};

function describeValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (field === 'estimatedValueCents') return formatMoney(Number(value));
  if (field === 'nextFollowUpAt') return formatDate(String(value), { weekday: 'short', month: 'short', day: 'numeric' });
  if (field === 'consultationAt') return new Date(String(value)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (field === 'lostReason') return LOST_REASON_LABELS[value as LostReason] ?? String(value);
  if (field === 'description') return '(updated)';
  return String(value);
}

const KIND: Record<LeadActivity['kind'], { icon: LucideIcon; label: string }> = {
  created: { icon: Sparkles, label: 'Lead created' },
  note: { icon: MessageSquareText, label: 'Note' },
  call: { icon: Phone, label: 'Call' },
  email: { icon: Mail, label: 'Email' },
  meeting: { icon: Users, label: 'Meeting' },
  status_changed: { icon: CirclePlus, label: 'Status changed' },
  assigned: { icon: UserRoundCheck, label: 'Owner changed' },
  updated: { icon: Pencil, label: 'Details updated' },
  converted: { icon: Handshake, label: 'Converted to customer' },
};

/** One line of the lead timeline, in plain language. */
export function describeActivity(a: LeadActivity): { icon: LucideIcon; title: string; lines: string[] } {
  const d = a.details;
  const who = a.author?.fullName;
  switch (a.kind) {
    case 'created':
      return { icon: KIND.created.icon, title: d.via === 'website' ? 'Enquiry received from the website form' : `Entered by ${who ?? 'staff'}`, lines: [] };
    case 'status_changed': {
      const from = LEAD_STATUS_INFO[d.from as LeadStatus]?.label ?? String(d.from);
      const to = LEAD_STATUS_INFO[d.to as LeadStatus]?.label ?? String(d.to);
      const reason = d.lostReason ? ` (${LOST_REASON_LABELS[d.lostReason as LostReason] ?? String(d.lostReason)})` : '';
      return { icon: KIND.status_changed.icon, title: `Status: ${from} → ${to}${reason}`, lines: [] };
    }
    case 'assigned': {
      const to = (d.to as { fullName?: string } | null)?.fullName;
      return { icon: KIND.assigned.icon, title: to ? `Assigned to ${to}` : 'Unassigned', lines: [] };
    }
    case 'updated': {
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      return {
        icon: KIND.updated.icon,
        title: 'Details updated',
        lines: Object.entries(changes).map(([field, c]) =>
          field === 'description' ? 'Project description updated' : `${FIELD_LABELS[field] ?? field}: ${describeValue(field, c.from)} → ${describeValue(field, c.to)}`,
        ),
      };
    }
    case 'converted': {
      const number = typeof d.customerNumber === 'number' ? ` ${customerNumber(d.customerNumber)}` : '';
      return {
        icon: KIND.converted.icon,
        title: d.newCustomer ? `Converted to new customer${number}` : `Linked to existing customer${number}`,
        lines: typeof d.address === 'string' ? [`Property: ${d.address}`] : [],
      };
    }
    default:
      // Unknown kinds (recorded by a newer version) still render.
      const kind = KIND[a.kind] ?? { icon: CirclePlus, label: String(a.kind) };
      return { icon: kind.icon, title: kind.label, lines: a.body ? [a.body] : [] };
  }
}
