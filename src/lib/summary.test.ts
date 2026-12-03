import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import type { TxnRecord } from './plaidSchemas.js';
import { monthSummary } from './summary.js';

let n = 0;
function t(
  date: string,
  cents: number,
  merchant: string,
  category: string,
  user: TxnRecord['user'] = {},
) {
  return {
    id: `t${String(++n)}`,
    data: {
      user,
      plaid: {
        accountId: 'a',
        date,
        authorizedDate: null,
        name: merchant.toUpperCase(),
        merchant,
        cents,
        currency: 'USD',
        pending: false,
        category,
        categoryDetailed: null,
      },
    },
  };
}

const base = {
  today: '2026-12-05',
  categories: categoryIndex(DEFAULT_CATEGORIES),
  accounts: [],
  unusualThresholdCents: 20000,
};

describe('monthSummary', () => {
  const txns = [
    t('2026-11-01', 420000, 'Payroll', 'INCOME'),
    t('2026-11-02', -180000, 'Landlord', 'RENT_AND_UTILITIES'),
    t('2026-11-03', -90000, 'Card payment', 'LOAN_PAYMENTS'),
    t('2026-11-04', -12000, 'Whole Foods', 'FOOD_AND_DRINK'),
    t('2026-11-18', -8000, 'Whole Foods', 'FOOD_AND_DRINK'),
    t('2026-11-20', 1500, 'Whole Foods', 'FOOD_AND_DRINK'),
    t('2026-11-21', -30000, 'Sofa World', 'GENERAL_MERCHANDISE'),
    t('2026-12-01', -99999, 'December thing', 'TRAVEL'),
  ];

  it('totals income, spending and net, leaving transfers and loan payments out of both', () => {
    const s = monthSummary({
      ...base,
      month: '2026-11',
      txns,
      limitsFor: () => ({ FOOD_AND_DRINK: 30000 }),
    });
    expect(s.incomeCents).toBe(420000);
    expect(s.spendingCents).toBe(180000 + 12000 + 8000 - 1500 + 30000);
    expect(s.netCents).toBe(420000 - s.spendingCents);
    expect(s.budget.timing).toBe('past');
  });

  it('ranks the top merchants by what was spent there, net of refunds', () => {
    const s = monthSummary({ ...base, month: '2026-11', txns, limitsFor: () => ({}) });
    expect(s.topMerchants.slice(0, 3)).toEqual([
      { merchant: 'Landlord', cents: 180000, count: 1 },
      { merchant: 'Sofa World', cents: 30000, count: 1 },
      { merchant: 'Whole Foods', cents: 20000, count: 2 },
    ]);
  });

  it('flags unusual charges within the month only', () => {
    const s = monthSummary({ ...base, month: '2026-11', txns, limitsFor: () => ({}) });
    expect(s.unusual.map((u) => u.merchant)).toEqual(['Sofa World', 'Landlord']);
  });
});

describe('monthSummary by kind', () => {
  const txns = [
    t('2026-12-01', 500000, 'Payroll', 'INCOME'),
    t('2026-12-02', -185000, 'Landlord', 'RENT_AND_UTILITIES'),
    t('2026-12-04', -12000, 'Whole Foods', 'FOOD_AND_DRINK'),
    t('2026-12-09', -26000, 'Pharmacy', 'MEDICAL'),
    t('2026-12-11', -4000, 'Cinema', 'ENTERTAINMENT'),
  ];
  const limits = { FOOD_AND_DRINK: 30000, RENT_AND_UTILITIES: 180000, MEDICAL: 15000 };

  it('splits the budget into flexible lines, bills and set-asides from December 2026', () => {
    const s = monthSummary({
      ...base,
      today: '2027-01-05',
      month: '2026-12',
      txns,
      limitsFor: () => limits,
    });
    expect(s.kinds?.flexible.lines.map((l) => l.name)).toEqual(['Food & drink']);
    expect(s.budget.totalLimitCents).toBe(30000);
    expect(s.kinds?.bills).toEqual([
      {
        category: 'RENT_AND_UTILITIES',
        name: 'Rent & utilities',
        expectedCents: 180000,
        paidCents: 185000,
        differenceCents: 5000,
      },
    ]);
    expect(s.kinds?.setAsides[0]).toMatchObject({ name: 'Medical', insideCents: -11000 });
    // Spending still covers every category, and Entertainment has no amount set.
    expect(s.spendingCents).toBe(185000 + 12000 + 26000 + 4000);
    expect(s.budget.unbudgetedCents).toBe(4000);
  });

  it('keeps one list of limits for a month before December 2026', () => {
    const s = monthSummary({ ...base, month: '2026-11', txns, limitsFor: () => limits });
    expect(s.kinds).toBeNull();
    expect(s.budget.lines).toHaveLength(3);
  });
});
