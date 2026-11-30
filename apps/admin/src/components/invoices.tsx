import { Ban, Download, FilePen, FilePlus, HandCoins, Send } from 'lucide-react';
import { INVOICE_STATE_LABELS, formatSignedUsd, formatUsd, type InvoiceEvent, type InvoiceState } from '@velluto/shared';
import type { TimelineItem } from './record';

const STATE_BADGE: Record<InvoiceState, string> = { draft: 'badge-neutral', open: 'badge-gold', partly_paid: 'badge-gold', paid: 'badge-teal', overdue: 'badge-danger', void: 'badge-neutral' };

export function InvoiceStateBadge({ state, daysOverdue = 0 }: { state: InvoiceState; daysOverdue?: number }) {
  return <span className={STATE_BADGE[state]}>{state === 'overdue' && daysOverdue ? `Overdue ${daysOverdue} day${daysOverdue === 1 ? '' : 's'}` : INVOICE_STATE_LABELS[state]}</span>;
}

const EVENT: Record<InvoiceEvent['kind'], { icon: typeof Send; label: string }> = {
  created: { icon: FilePlus, label: 'Draft created' },
  saved: { icon: FilePen, label: 'Draft saved' },
  issued: { icon: Send, label: 'Issued' },
  voided: { icon: Ban, label: 'Voided' },
  pdf_generated: { icon: Download, label: 'PDF generated' },
  allocation_added: { icon: HandCoins, label: 'Payment applied' },
  allocation_voided: { icon: Ban, label: 'Payment removed' },
};

/** One entry of an invoice's trail, in plain language. */
export function describeInvoiceEvent(e: InvoiceEvent): TimelineItem {
  const d = e.details;
  const kind = EVENT[e.kind] ?? { icon: FilePen, label: e.kind };
  const lines: string[] = [];
  let title = kind.label;
  switch (e.kind) {
    case 'created':
    case 'saved':
      lines.push(`${String(d.lines)} line${Number(d.lines) === 1 ? '' : 's'} · ${formatSignedUsd(Number(d.totalCents))}`);
      break;
    case 'issued':
      title = `Issued as ${String(d.invoice)}`;
      lines.push(`${formatUsd(Number(d.totalCents))} · due ${String(d.dueDate)}`);
      break;
    case 'voided':
      if (d.reason) lines.push(String(d.reason));
      if (Number(d.releasedCents)) lines.push(`${formatUsd(Number(d.releasedCents))} of payments returned to credit`);
      break;
    case 'allocation_added':
    case 'allocation_voided':
      lines.push(`${formatUsd(Number(d.amountCents))}${d.receipt ? ` · ${String(d.receipt)}` : ''}${d.reason ? ` · ${String(d.reason)}` : ''}`);
      break;
  }
  return { id: e.id, icon: kind.icon, title, lines, occurredAt: e.occurredAt, byline: e.actor?.fullName };
}
