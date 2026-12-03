import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import {
  checkCustom,
  monthsBetween,
  pickableMonths,
  presetRange,
  periodPhrase,
  periodTotals,
  withMonthsToLoad,
} from './periods.js';

describe('presetRange and monthsBetween', () => {
  it('counts back from this month, inclusive', () => {
    expect(presetRange('month', '2026-11')).toEqual({ from: '2026-11', to: '2026-11' });
    expect(presetRange('3', '2026-11')).toEqual({ from: '2026-09', to: '2026-11' });
    expect(presetRange('12', '2026-02')).toEqual({ from: '2025-03', to: '2026-02' });
    expect(monthsBetween('2025-12', '2026-02')).toEqual(['2025-12', '2026-01', '2026-02']);
  });
});

describe('checkCustom', () => {
  it('accepts up to 13 months ending no later than this month', () => {
    expect(checkCustom('2025-11', '2026-11', '2026-11')).toBeNull();
    expect(checkCustom('2026-03', '2026-03', '2026-11')).toBeNull();
  });

  it('explains what is wrong', () => {
    expect(checkCustom('2026-05', '2026-03', '2026-11')).toBe(
      'The first month must come before the last.',
    );
    expect(checkCustom('2026-10', '2026-12', '2026-11')).toBe(
      "The last month can't be in the future.",
    );
    expect(checkCustom('2025-10', '2026-11', '2026-11')).toBe('Pick 13 months or fewer.');
  });
});

describe('periodPhrase', () => {
  it('reads naturally for one month, a recent run of months, and an older range', () => {
    expect(periodPhrase({ from: '2026-11', to: '2026-11' }, '2026-11')).toBe('in November so far');
    expect(periodPhrase({ from: '2026-10', to: '2026-10' }, '2026-11')).toBe('in October');
    expect(periodPhrase({ from: '2026-09', to: '2026-11' }, '2026-11')).toBe(
      'over the last 3 months',
    );
    expect(periodPhrase({ from: '2026-03', to: '2026-08' }, '2026-11')).toBe(
      'from March to August',
    );
    expect(periodPhrase({ from: '2025-11', to: '2026-02' }, '2026-11')).toBe(
      'from November 2025 to February 2026',
    );
  });
});

describe('periodTotals', () => {
  const cats = categoryIndex(DEFAULT_CATEGORIES);
  const t = (date: string, cents: number, category: string) => ({
    user: {},
    plaid: {
      accountId: 'a',
      date,
      authorizedDate: null,
      name: 'X',
      merchant: null,
      cents,
      currency: 'USD',
      pending: false,
      category,
      categoryDetailed: null,
    },
  });
  const txns = [
    t('2026-09-03', 300000, 'INCOME'),
    t('2026-09-10', -100000, 'FOOD_AND_DRINK'),
    t('2026-10-10', -50000, 'FOOD_AND_DRINK'),
    t('2026-10-12', -80000, 'TRANSFER_OUT'),
    t('2026-11-01', 300000, 'INCOME'),
    t('2026-11-02', -30000, 'TRAVEL'),
    t('2026-08-30', -99999, 'TRAVEL'),
  ];

  it('totals spending and income for the period, leaving transfers out of both', () => {
    const totals = periodTotals(txns, ['2026-09', '2026-10', '2026-11'], cats);
    expect(totals.spendingCents).toBe(100000 + 50000 + 30000);
    expect(totals.incomeCents).toBe(600000);
    expect(totals.netCents).toBe(600000 - 180000);
    expect(totals.perMonthCents).toBe(60000);
    expect(totals.byCategory).toEqual([
      ['FOOD_AND_DRINK', 150000],
      ['TRAVEL', 30000],
    ]);
  });
});

describe('withMonthsToLoad', () => {
  it('keeps every month asked for, then the newest of the rest, 13 at most', () => {
    const loaded = monthsBetween('2025-11', '2026-11');
    const next = withMonthsToLoad(loaded, ['2025-01', '2025-02']);
    expect(next).toHaveLength(13);
    expect(next).toContain('2025-01');
    expect(next).toContain('2025-02');
    expect(next).toContain('2026-11');
    expect(next).not.toContain('2025-11');
  });

  it('changes nothing when everything asked for is already loaded', () => {
    const loaded = ['2026-10', '2026-11'];
    expect(withMonthsToLoad(loaded, ['2026-11'])).toBe(loaded);
  });
});

describe('pickableMonths', () => {
  it('lists the last 24 months, newest last', () => {
    const months = pickableMonths('2026-11');
    expect(months).toHaveLength(24);
    expect(months[0]).toBe('2024-12');
    expect(months.at(-1)).toBe('2026-11');
  });
});
