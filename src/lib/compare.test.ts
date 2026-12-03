import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import { addDays, compareAround, monthsToCompare } from './compare.js';

const cats = categoryIndex(DEFAULT_CATEGORIES);
const t = (date: string, cents: number, category: string) => ({
  user: {},
  plaid: {
    accountId: 'a',
    date,
    authorizedDate: null,
    name: 'x',
    merchant: null,
    cents,
    currency: 'USD',
    pending: false,
    category,
    categoryDetailed: null,
  },
});

describe('addDays', () => {
  it('moves across months and years', () => {
    expect(addDays('2026-11-23', 10)).toBe('2026-12-03');
    expect(addDays('2026-01-05', -28)).toBe('2025-12-08');
  });
});

describe('compareAround', () => {
  const txns = [
    // 4 weeks before 2026-10-01: Sep 3 to Sep 30
    t('2026-09-02', -99_999, 'FOOD_AND_DRINK'), // just outside
    t('2026-09-03', -40_000, 'FOOD_AND_DRINK'),
    t('2026-09-15', 400_000, 'INCOME'),
    t('2026-09-30', -40_000, 'TRANSFER_OUT'), // neither
    // from 2026-10-01 for 4 weeks: Oct 1 to Oct 28
    t('2026-10-01', -80_000, 'FOOD_AND_DRINK'),
    t('2026-10-15', 440_000, 'INCOME'),
    t('2026-10-29', -99_999, 'FOOD_AND_DRINK'), // just outside
  ];

  it('sets the weeks before against the weeks from the date, per week', () => {
    const c = compareAround({
      txns,
      date: '2026-10-01',
      weeks: 4,
      categories: cats,
      today: '2026-11-23',
    });
    expect(c.before).toEqual({
      days: 28,
      spentCents: 40_000,
      incomeCents: 400_000,
      perWeek: { spentCents: 10_000, incomeCents: 100_000, leftOverCents: 90_000 },
    });
    expect(c.after).toEqual({
      days: 28,
      spentCents: 80_000,
      incomeCents: 440_000,
      perWeek: { spentCents: 20_000, incomeCents: 110_000, leftOverCents: 90_000 },
    });
    expect(c.afterShortByDays).toBe(0);
  });

  it('says how short the after side is when the date is recent', () => {
    const c = compareAround({
      txns,
      date: '2026-11-16',
      weeks: 4,
      categories: cats,
      today: '2026-11-23',
    });
    expect(c.after.days).toBe(8);
    expect(c.afterShortByDays).toBe(20);
  });

  it('has nothing after a date in the future', () => {
    const c = compareAround({
      txns,
      date: '2026-12-10',
      weeks: 4,
      categories: cats,
      today: '2026-11-23',
    });
    expect(c.after.days).toBe(0);
    expect(c.after.perWeek).toBeNull();
  });
});

describe('monthsToCompare', () => {
  it('lists the months the widest comparison reads, stopping at today', () => {
    expect(monthsToCompare('2026-10-01', '2026-11-23')).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
  });
});
