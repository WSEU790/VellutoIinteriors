/**
 * "Today" in the business time zone. The server dates payments, costs,
 * invoices and sign-offs by the business day, so the dashboard's defaults and
 * limits use the same day, whatever time zone the computer is set to.
 */
let businessZone: string | undefined;

/** Set from the session; until then the computer's own time zone is used. */
export function setBusinessTimeZone(zone: string | undefined): void {
  businessZone = zone;
}

/** YYYY-MM-DD for `now` in the business time zone. */
export function businessToday(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: businessZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)!.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    // An unknown zone name: fall back to the computer's date.
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
}
