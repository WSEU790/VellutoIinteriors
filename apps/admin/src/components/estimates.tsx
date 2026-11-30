import { Ban, CircleCheck, CircleX, Copy, Download, FilePen, FilePlus, FileText, Send, Trash, type LucideIcon } from 'lucide-react';
import {
  ACCEPTANCE_METHOD_LABELS,
  ESTIMATE_STATUS_LABELS,
  formatUsd,
  type AcceptanceMethod,
  type EstimateEvent,
  type EstimateStatus,
  type VersionStatus,
} from '@velluto/shared';
import type { TimelineItem } from './record';

const STATUS_BADGE: Record<EstimateStatus, string> = {
  draft: 'badge-neutral',
  issued: 'badge-gold',
  expired: 'badge-danger',
  accepted: 'badge-teal',
  declined: 'badge-danger',
  void: 'badge-neutral',
};

export function EstimateStatusBadge({ status }: { status: EstimateStatus }) {
  return <span className={STATUS_BADGE[status]}>{ESTIMATE_STATUS_LABELS[status]}</span>;
}

const VERSION_LABELS: Record<VersionStatus, string> = { draft: 'Draft', issued: 'Issued', superseded: 'Superseded', accepted: 'Accepted', declined: 'Declined' };
const VERSION_BADGE: Record<VersionStatus, string> = { draft: 'badge-neutral', issued: 'badge-gold', superseded: 'badge-neutral', accepted: 'badge-teal', declined: 'badge-danger' };

export function VersionStatusBadge({ status, expired = false }: { status: VersionStatus; expired?: boolean }) {
  if (status === 'issued' && expired) return <span className="badge-danger">Expired</span>;
  return <span className={VERSION_BADGE[status]}>{VERSION_LABELS[status]}</span>;
}

/** Basis points as a short input value: 700 → "7", 625 → "6.25". */
export function bpToInput(bp: number): string {
  return (bp / 100).toFixed(2).replace(/\.?0+$/, '');
}

/** "7" / "6.25" → 700 / 625; "" → 0; invalid → null. */
export function parsePercent(input: string): number | null {
  const t = input.trim().replace(/%$/, '');
  if (t === '') return 0;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

const EVENT: Record<EstimateEvent['kind'], { icon: LucideIcon; label: string }> = {
  created: { icon: FilePlus, label: 'Estimate created' },
  draft_saved: { icon: FilePen, label: 'Draft saved' },
  issued: { icon: Send, label: 'Issued' },
  revised: { icon: Copy, label: 'Revision started' },
  accepted: { icon: CircleCheck, label: 'Accepted' },
  declined: { icon: CircleX, label: 'Declined' },
  draft_discarded: { icon: Trash, label: 'Draft discarded' },
  voided: { icon: Ban, label: 'Voided' },
  pdf_generated: { icon: Download, label: 'PDF generated' },
};

/** One entry of an estimate's trail, in plain language. */
export function describeEstimateEvent(e: EstimateEvent): TimelineItem {
  const d = e.details;
  const kind = EVENT[e.kind] ?? { icon: FileText, label: e.kind };
  const v = e.version ? `Version ${e.version}` : null;
  const lines: string[] = [];
  let title = v ? `${kind.label}: ${v.toLowerCase()}` : kind.label;
  switch (e.kind) {
    case 'draft_saved':
      if (d.totalBefore !== d.totalAfter) lines.push(`Total ${formatUsd(Number(d.totalBefore))} → ${formatUsd(Number(d.totalAfter))}`);
      break;
    case 'issued':
      lines.push(`Total ${formatUsd(Number(d.totalCents))}${d.validUntil ? `, valid until ${String(d.validUntil)}` : ''}`);
      if (Array.isArray(d.superseded) && d.superseded.length) lines.push(`Replaces version ${d.superseded.join(', ')}`);
      break;
    case 'revised':
      title = `${v ?? 'New version'} started from version ${String(d.fromVersion)}`;
      break;
    case 'accepted':
      lines.push(`${String(d.signerName)} · ${ACCEPTANCE_METHOD_LABELS[d.method as AcceptanceMethod] ?? String(d.method)} · ${formatUsd(Number(d.totalCents))}`);
      if (d.acceptedAfterExpiry) lines.push('Accepted after the proposal expired');
      break;
    case 'declined':
    case 'voided':
      if (d.reason) lines.push(String(d.reason));
      break;
    case 'pdf_generated':
      title = `PDF of version ${e.version}${d.status === 'draft' ? ' (draft)' : ''}`;
      break;
  }
  return { id: e.id, icon: kind.icon, title, lines, occurredAt: e.occurredAt, byline: e.actor?.fullName };
}
