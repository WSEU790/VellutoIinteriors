import { afterEach, describe, expect, it } from 'vitest';
import { businessToday, setBusinessTimeZone } from './dates';

describe('businessToday', () => {
  afterEach(() => setBusinessTimeZone(undefined));

  it('gives the date in the business time zone, not the computer’s', () => {
    // 8 pm on November 30 in Florida is already December 1 in UTC.
    const evening = new Date('2026-12-01T01:00:00Z');
    setBusinessTimeZone('America/New_York');
    expect(businessToday(evening)).toBe('2026-11-30');
    setBusinessTimeZone('Europe/Madrid');
    expect(businessToday(evening)).toBe('2026-12-01');
  });

  it('falls back to the computer’s date for an unknown zone', () => {
    setBusinessTimeZone('Not/AZone');
    const now = new Date(2026, 10, 30, 12);
    expect(businessToday(now)).toBe('2026-11-30');
  });
});
