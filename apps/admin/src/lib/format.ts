/** "3 d 4 h", "2 h 14 min", "45 s". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  if (d) return `${d} d ${h} h`;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min`;
  return `${s} s`;
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usdCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });

/** $12,500 (whole dollars), or $12,500.50 with `cents: true`. */
export function formatMoney(cents: number | null | undefined, opts: { cents?: boolean } = {}): string {
  if (cents === null || cents === undefined) return '—';
  return (opts.cents ? usdCents : usd).format(cents / 100);
}

/** "12,500" / "$12,500.50" → 1250000 / 1250050 cents; "" → null; invalid → undefined. */
export function parseMoney(input: string): number | null | undefined {
  const cleaned = input.replace(/[$,\s]/g, '');
  if (cleaned === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return undefined;
  return Math.round(Number(cleaned) * 100);
}

export function centsToInput(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(cents % 100 ? 2 : 0);
}

export function formatPercent(ratio: number | null): string {
  return ratio === null ? '—' : `${Math.round(ratio * 100)}%`;
}

export function formatDate(iso: string | null, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, opts) : '—';
}

/** "Today", "Yesterday", "3 days ago", or a date for older items. */
export function formatAgo(iso: string, now = new Date()): string {
  const days = Math.floor((startOfDay(now).getTime() - startOfDay(new Date(iso)).getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(iso, { month: 'short', day: 'numeric' });
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Follow-up wording and urgency for a due date. */
export function followUpState(iso: string | null, now = new Date()): { label: string; tone: 'overdue' | 'today' | 'soon' | 'later' } | null {
  if (!iso) return null;
  const days = Math.round((startOfDay(new Date(iso)).getTime() - startOfDay(now).getTime()) / 86_400_000);
  if (days < 0) return { label: days === -1 ? 'Overdue since yesterday' : `Overdue by ${-days} days`, tone: 'overdue' };
  if (days === 0) return { label: 'Follow up today', tone: 'today' };
  if (days === 1) return { label: 'Follow up tomorrow', tone: 'soon' };
  return { label: `Follow up ${formatDate(iso, { weekday: 'short', month: 'short', day: 'numeric' })}`, tone: days <= 3 ? 'soon' : 'later' };
}

/** <input type="date"> value (local) for an ISO instant. */
export function toDateInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Follow-ups are days, not times: store 9:00 local on the chosen date. */
export function fromDateInput(value: string): string | null {
  if (!value) return null;
  const [y, m, d] = value.split('-').map(Number);
  return new Date(y!, m! - 1, d!, 9, 0, 0).toISOString();
}

/** <input type="datetime-local"> value (local) for an ISO instant. */
export function toDateTimeInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return `${toDateInput(iso)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fromDateTimeInput(value: string): string | null {
  return value ? new Date(value).toISOString() : null;
}

/** A local date `days` from today, at 9:00, as ISO (quick follow-up buttons). */
export function daysFromToday(days: number, now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 9, 0, 0).toISOString();
}
