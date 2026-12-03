import { describe, expect, it } from 'vitest';
import { budgetKindOf, categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import type { TxnRecord } from './plaidSchemas.js';
import {
  finishedTargetMonths,
  flexiblePlan,
  limitsByKind,
  monthKept,
  regularTakeHome,
  requiredLoanPayments,
  yearKept,
} from './savingPlan.js';

const cats = categoryIndex(DEFAULT_CATEGORIES);

function txn(
  date: string,
  cents: number,
  category: string | null,
  plaid: Partial<TxnRecord['plaid']> = {},
  user: TxnRecord['user'] = {},
): Pick<TxnRecord, 'user' | 'plaid'> {
  return {
    user,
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
      ...plaid,
    },
  };
}

describe('budget kinds', () => {
  it('start from the spec: set-asides, bills, and flexible for the rest', () => {
    const kind = (key: string) => cats.budgetKind(key);
    expect(kind('MEDICAL')).toBe('setAside');
    expect(kind('TRAVEL')).toBe('setAside');
    expect(kind('HOME_IMPROVEMENT')).toBe('setAside');
    expect(kind('GOVERNMENT_AND_NON_PROFIT')).toBe('setAside');
    expect(kind('RENT_AND_UTILITIES')).toBe('bills');
    expect(kind('FOOD_AND_DRINK')).toBe('flexible');
    expect(kind('C_YOUR_OWN')).toBe('flexible');
  });

  it('follow the kind chosen for a category over its starting kind', () => {
    expect(budgetKindOf({ key: 'MEDICAL', budgetKind: 'flexible' })).toBe('flexible');
    expect(budgetKindOf({ key: 'C_GYM', budgetKind: 'bills' })).toBe('bills');
  });
});

describe('requiredLoanPayments', () => {
  const loan = (minimumCents: number | undefined, over: object = {}) => ({
    closed: false,
    plaid: { type: 'loan' },
    manual: minimumCents === undefined ? {} : { minimumCents },
    ...over,
  });

  it('adds the payment typed on each open loan', () => {
    expect(requiredLoanPayments([loan(35000), loan(25000)])).toEqual({ cents: 60000, loans: 2 });
  });

  it("leaves out closed loans, loans without a payment and a card's minimum", () => {
    const accounts = [
      loan(35000, { closed: true }),
      loan(undefined),
      loan(4000, { plaid: { type: 'credit' } }),
      { closed: false, plaid: { type: 'depository' } },
    ];
    expect(requiredLoanPayments(accounts)).toEqual({ cents: 0, loans: 0 });
  });
});

describe('limitsByKind', () => {
  it('adds up limits by kind and skips empty lines and categories that are not spending', () => {
    const byKind = limitsByKind(
      {
        FOOD_AND_DRINK: 80000,
        GENERAL_MERCHANDISE: 40000,
        MEDICAL: 15000,
        TRAVEL: 25000,
        RENT_AND_UTILITIES: 240000,
        ENTERTAINMENT: 0,
        INCOME: 99999,
      },
      cats,
    );
    expect(byKind).toEqual({ flexible: 120000, setAside: 40000, bills: 240000 });
  });
});

describe('flexiblePlan', () => {
  const limits = {
    FOOD_AND_DRINK: 150000,
    GENERAL_MERCHANDISE: 90000,
    MEDICAL: 15000,
    TRAVEL: 25000,
    RENT_AND_UTILITIES: 240000,
  };

  it("works the flexible total backwards from the target (the spec's example)", () => {
    const plan = flexiblePlan({
      takeHomeCents: 900000,
      targetCents: 300000,
      loanCents: 60000,
      limits,
      categories: cats,
    });
    expect(plan.billsCents).toBe(240000);
    expect(plan.setAsideCents).toBe(40000);
    expect(plan.flexibleTotalCents).toBe(260000);
    expect(plan.flexibleLimitsCents).toBe(240000);
    expect(plan.unassignedCents).toBe(20000);
  });

  it('says by how much the flexible limits are above what the target allows', () => {
    const plan = flexiblePlan({
      takeHomeCents: 860000,
      targetCents: 300000,
      loanCents: 60000,
      limits,
      categories: cats,
    });
    expect(plan.flexibleTotalCents).toBe(220000);
    expect(plan.unassignedCents).toBe(-20000);
  });

  it('goes negative when the target, loans, bills and set-asides are more than take-home', () => {
    const plan = flexiblePlan({
      takeHomeCents: 500000,
      targetCents: 300000,
      loanCents: 60000,
      limits,
      categories: cats,
    });
    expect(plan.flexibleTotalCents).toBe(-140000);
  });
});

describe('monthKept', () => {
  const txns = [
    txn('2026-12-01', 450000, 'INCOME'),
    txn('2026-12-15', 450000, 'INCOME'),
    txn('2026-12-02', -240000, 'RENT_AND_UTILITIES'),
    txn('2026-12-05', -150000, 'FOOD_AND_DRINK'),
    txn('2026-12-06', 5000, 'FOOD_AND_DRINK'),
    txn('2026-12-09', -70000, 'MEDICAL'),
    // Neither income nor spending.
    txn('2026-12-10', -200000, 'TRANSFER_OUT'),
    txn('2026-12-11', -35000, 'LOAN_PAYMENTS'),
    // Another month.
    txn('2026-11-28', -99999, 'FOOD_AND_DRINK'),
  ];
  const kept = monthKept({
    month: '2026-12',
    txns,
    categories: cats,
    loanCents: 60000,
    targetCents: 300000,
    setAsideCents: 40000,
  });

  it('leaves set-aside spending out of the monthly check', () => {
    expect(kept.incomeCents).toBe(900000);
    expect(kept.spentCents).toEqual({ flexible: 145000, setAside: 70000, bills: 240000 });
    // 9,000 - 2,400 - 1,450 - 600 = 4,550 left; the target and set-asides need 3,400.
    expect(kept.leftCents).toBe(455000);
    expect(kept.neededCents).toBe(340000);
    expect(kept.aboveCents).toBe(115000);
  });

  it('counts every dollar of spending in what was actually kept', () => {
    expect(kept.keptCents).toBe(385000);
  });

  it('counts a split by its parts, and spending without a limit under its kind', () => {
    const split = monthKept({
      month: '2026-12',
      txns: [
        txn(
          '2026-12-03',
          -10000,
          'GENERAL_MERCHANDISE',
          {},
          {
            split: [
              { category: 'MEDICAL', cents: -4000 },
              { category: 'C_HOBBY', cents: -6000 },
            ],
          },
        ),
      ],
      categories: cats,
      loanCents: 0,
      targetCents: 0,
      setAsideCents: 0,
    });
    expect(split.spentCents).toEqual({ flexible: 6000, setAside: 4000, bills: 0 });
  });
});

describe('finishedTargetMonths and yearKept', () => {
  it('counts no month until the first one is over', () => {
    expect(finishedTargetMonths('2026-12', '2026-12')).toEqual([]);
    expect(finishedTargetMonths('2026-11', '2026-12')).toEqual([]);
  });

  it('counts the finished months of the budget year from December 2026', () => {
    expect(finishedTargetMonths('2027-02', '2027-02')).toEqual(['2026-12', '2027-01']);
    expect(finishedTargetMonths('2027-01', '2027-03')).toEqual(['2026-12', '2027-01']);
  });

  it('starts again each November', () => {
    expect(finishedTargetMonths('2027-12', '2027-12')).toEqual(['2027-11']);
  });

  it('sets what was kept against the target times the months', () => {
    const month = (m: string, keptCents: number) => ({
      ...monthKept({
        month: m,
        txns: [txn(`${m}-01`, keptCents, 'INCOME')],
        categories: cats,
        loanCents: 0,
        targetCents: 300000,
        setAsideCents: 0,
      }),
    });
    const year = yearKept([month('2026-12', 320000), month('2027-01', 250000)], 300000);
    expect(year).toEqual({
      months: ['2026-12', '2027-01'],
      keptCents: 570000,
      targetCents: 600000,
      aboveCents: -30000,
    });
  });
});

describe('regularTakeHome', () => {
  // Paid every 2 weeks from October 2: 26 a year, so 26 / 12 a month.
  const paydays = [
    '2026-10-02',
    '2026-10-16',
    '2026-10-30',
    '2026-11-13',
    '2026-11-27',
    '2026-12-11',
    '2026-12-25',
  ];
  const pay = paydays.map((d) => txn(d, 200000, 'INCOME', { name: 'ACME PAYROLL' }));

  it('spreads each paycheck over a year, as of today in the current month', () => {
    const found = regularTakeHome(pay, '2026-12', '2026-12-28', cats);
    expect(found.paychecks).toHaveLength(1);
    expect(found.cents).toBe(Math.round((200000 * 26) / 12));
  });

  it("reads an earlier month from what was known on that month's last day", () => {
    const raise = [...pay, txn('2027-01-08', 900000, 'INCOME', { name: 'NEW JOB' })];
    const found = regularTakeHome(raise, '2026-11', '2027-01-20', cats);
    expect(found.paychecks.map((p) => p.dates.at(-1))).toEqual(['2026-11-27']);
    expect(found.cents).toBe(Math.round((200000 * 26) / 12));
  });

  it('reads a month still to come as of today, so pay arriving on time is still counted', () => {
    // On November 30 the last payday was the 27th. Read as of December 31 it would look stopped.
    const soFar = pay.filter((t) => t.plaid.date <= '2026-11-30');
    const found = regularTakeHome(soFar, '2026-12', '2026-11-30', cats);
    expect(found.cents).toBe(Math.round((200000 * 26) / 12));
  });

  it('finds nothing when no pay repeats', () => {
    expect(
      regularTakeHome(
        [pay[0]].flatMap((t) => (t ? [t] : [])),
        '2026-12',
        '2026-12-28',
        cats,
      ).cents,
    ).toBe(0);
  });
});
