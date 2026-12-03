import { describe, expect, it } from 'vitest';
import {
  afterMoves,
  budgetByKind,
  budgetSummary,
  carryInto,
  householdLimits,
  jointBudgetInUse,
  monthlyFromYearly,
  rolloverMonths,
  spendingByCategory,
  spendingParts,
  withMoves,
  withoutMoves,
  yearlyFromMonthly,
} from './budget.js';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import { evenPaceWords, headline } from './headline.js';
import type { TxnRecord } from './plaidSchemas.js';

const cats = categoryIndex(DEFAULT_CATEGORIES);

function txn(
  date: string,
  cents: number,
  category: string | null,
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
    },
  };
}

describe('spendingByCategory', () => {
  it('counts money out as spending and lets refunds reduce it', () => {
    const s = spendingByCategory(
      [txn('2026-11-02', -5000, 'FOOD_AND_DRINK'), txn('2026-11-03', 1200, 'FOOD_AND_DRINK')],
      '2026-11',
      cats,
    );
    expect(s.get('FOOD_AND_DRINK')).toBe(3800);
  });

  it('never counts income, transfers or loan payments', () => {
    const s = spendingByCategory(
      [
        txn('2026-11-01', 400000, 'INCOME'),
        txn('2026-11-01', -90000, 'LOAN_PAYMENTS'),
        txn('2026-11-01', -50000, 'TRANSFER_OUT'),
      ],
      '2026-11',
      cats,
    );
    expect(s.size).toBe(0);
  });

  it('counts each split part toward its own category', () => {
    const split = txn('2026-11-05', -8412, 'GENERAL_MERCHANDISE', {
      split: [
        { category: 'FOOD_AND_DRINK', cents: -6412 },
        { category: 'HOME_IMPROVEMENT', cents: -2000 },
      ],
    });
    const s = spendingByCategory([split], '2026-11', cats);
    expect(s.get('FOOD_AND_DRINK')).toBe(6412);
    expect(s.get('HOME_IMPROVEMENT')).toBe(2000);
    expect(s.has('GENERAL_MERCHANDISE')).toBe(false);
  });

  it('uses your category over Plaid’s, and Other when there is none', () => {
    const s = spendingByCategory(
      [
        txn('2026-11-05', -100, 'FOOD_AND_DRINK', { category: 'TRAVEL', categorySource: 'manual' }),
        txn('2026-11-05', -200, null),
      ],
      '2026-11',
      cats,
    );
    expect(s.get('TRAVEL')).toBe(100);
    expect(s.get('OTHER')).toBe(200);
  });

  it('only counts the requested month, at its edges', () => {
    const s = spendingByCategory(
      [
        txn('2026-10-31', -1, 'TRAVEL'),
        txn('2026-11-01', -10, 'TRAVEL'),
        txn('2026-11-30', -100, 'TRAVEL'),
        txn('2026-12-01', -1000, 'TRAVEL'),
      ],
      '2026-11',
      cats,
    );
    expect(s.get('TRAVEL')).toBe(110);
  });
});

describe('budgetSummary', () => {
  const limits = { FOOD_AND_DRINK: 40000, TRAVEL: 15000 };
  const txns = [
    txn('2026-11-03', -31200, 'FOOD_AND_DRINK'),
    txn('2026-11-04', -21000, 'TRAVEL'),
    txn('2026-11-05', -5000, 'ENTERTAINMENT'),
  ];

  it('computes spent, left, per day and the pace tick for the current month', () => {
    // Nov 23: 8 days left counting today; 23/30 of the month has passed by tonight.
    const s = budgetSummary({
      month: '2026-11',
      today: '2026-11-23',
      txns,
      limits,
      categories: cats,
    });
    const food = s.lines.find((l) => l.category === 'FOOD_AND_DRINK');
    expect(food).toEqual({
      category: 'FOOD_AND_DRINK',
      name: 'Food & drink',
      spentCents: 31200,
      limitCents: 40000,
      carriedCents: 0,
      leftCents: 8800,
      perDayCents: 1100,
      paceCents: Math.round(40000 * (23 / 30)),
      over: false,
    });
    const travel = s.lines.find((l) => l.category === 'TRAVEL');
    expect(travel).toMatchObject({ leftCents: -6000, perDayCents: null, over: true });
    // The total left compares budgeted spending with the limits; unbudgeted spending is shown
    // on its own row (and in the total spent) but doesn't eat into the limits.
    expect(s).toMatchObject({
      timing: 'current',
      daysLeft: 8,
      unbudgetedCents: 5000,
      budgetedSpentCents: 52200,
      totalSpentCents: 57200,
      totalLimitCents: 55000,
      totalLeftCents: 2800,
      totalPerDayCents: 350,
    });
  });

  it('on the last day of the month, today is the only day left', () => {
    const s = budgetSummary({
      month: '2026-11',
      today: '2026-11-30',
      txns: [],
      limits: { FOOD_AND_DRINK: 3000 },
      categories: cats,
    });
    expect(s.daysLeft).toBe(1);
    expect(s.totalPerDayCents).toBe(3000);
    expect(s.lines[0]?.paceCents).toBe(3000);
    expect(headline(s)).toBe('You can spend $30 today.');
  });

  it('has no per-day numbers for a past month, and a full pace', () => {
    const s = budgetSummary({
      month: '2026-10',
      today: '2026-11-23',
      txns: [],
      limits,
      categories: cats,
    });
    expect(s.timing).toBe('past');
    expect(s.totalPerDayCents).toBeNull();
    expect(s.lines.every((l) => l.perDayCents === null && l.paceCents === l.limitCents)).toBe(true);
  });

  it('handles a leap-year February', () => {
    const s = budgetSummary({
      month: '2028-02',
      today: '2028-02-28',
      txns: [],
      limits: { FOOD_AND_DRINK: 2900 },
      categories: cats,
    });
    expect(s.daysLeft).toBe(2);
  });

  it('ignores limits on non-spending categories and zero limits', () => {
    const s = budgetSummary({
      month: '2026-11',
      today: '2026-11-23',
      txns: [],
      limits: { INCOME: 500000, TRAVEL: 0, FOOD_AND_DRINK: 100 },
      categories: cats,
    });
    expect(s.lines.map((l) => l.category)).toEqual(['FOOD_AND_DRINK']);
  });
});

describe('headline', () => {
  it('is not pushed over by spending in categories without a limit', () => {
    const s = budgetSummary({
      month: '2026-11',
      today: '2026-11-23',
      txns: [
        txn('2026-11-01', -180000, 'RENT_AND_UTILITIES'),
        txn('2026-11-02', -10000, 'FOOD_AND_DRINK'),
      ],
      limits: { FOOD_AND_DRINK: 60000 },
      categories: cats,
    });
    expect(headline(s)).toBe('You can spend $62 a day for the next 8 days.');
  });

  const base = { month: '2026-11', today: '2026-11-23', categories: cats };

  it('gives the daily allowance in whole dollars, rounded down', () => {
    const s = budgetSummary({
      ...base,
      txns: [txn('2026-11-02', -120400, 'FOOD_AND_DRINK')],
      limits: { FOOD_AND_DRINK: 155000 },
    });
    // $346 left over 8 days = $43.25 a day.
    expect(headline(s)).toBe('You can spend $43 a day for the next 8 days.');
  });

  it('says how far over the budget is', () => {
    const s = budgetSummary({
      ...base,
      txns: [txn('2026-11-02', -170050, 'FOOD_AND_DRINK')],
      limits: { FOOD_AND_DRINK: 155000 },
    });
    expect(headline(s)).toBe("You're $150 over this month's budget.");
  });

  it('asks for a budget when there is none', () => {
    const s = budgetSummary({ ...base, txns: [], limits: {} });
    expect(headline(s)).toBe('Set a monthly budget to see what you can spend each day.');
  });

  it('describes a past month', () => {
    const s = budgetSummary({
      ...base,
      month: '2026-10',
      txns: [txn('2026-10-02', -120400, 'FOOD_AND_DRINK')],
      limits: { FOOD_AND_DRINK: 155000 },
    });
    expect(headline(s)).toBe('In October you spent $1,204 of $1,550.');
  });
});

describe('evenPaceWords', () => {
  // Nov 23 is 23 of 30 days: an even pace through $300 is $230 by the end of today.
  const line = (spent: number, month = '2026-11') => {
    const s = budgetSummary({
      month,
      today: '2026-11-23',
      txns: [txn(`${month}-02`, -spent, 'FOOD_AND_DRINK')],
      limits: { FOOD_AND_DRINK: 30000 },
      categories: cats,
    });
    const first = s.lines[0];
    if (!first) throw new Error('expected a line');
    return evenPaceWords(first, s.timing);
  };

  it('says how far spending is from an even pace by today, in whole dollars', () => {
    expect(line(26000)).toBe('$30 more than an even pace');
    expect(line(20000)).toBe('$30 less than an even pace');
    expect(line(23050)).toBe('on an even pace');
  });

  it('says nothing for another month, or a line already over', () => {
    expect(line(20000, '2026-10')).toBeNull();
    expect(line(31000)).toBeNull();
  });
});

describe('spendingParts', () => {
  it('lists each part behind a category, and they add up to its total', () => {
    const txns = [
      txn('2026-11-02', -10000, 'FOOD_AND_DRINK', {
        split: [
          { category: 'FOOD_AND_DRINK', cents: -6000 },
          { category: 'GENERAL_MERCHANDISE', cents: -4000 },
        ],
      }),
      txn('2026-11-05', -2500, 'FOOD_AND_DRINK'),
      txn('2026-11-06', 1500, 'FOOD_AND_DRINK'),
      txn('2026-11-07', -90000, 'LOAN_PAYMENTS'),
      txn('2026-10-31', -999, 'FOOD_AND_DRINK'),
    ];
    const parts = spendingParts(txns, '2026-11', cats);
    const food = parts.filter((p) => p.category === 'FOOD_AND_DRINK');
    expect(food.map((p) => p.spentCents)).toEqual([6000, 2500, -1500]);
    expect(food[0]?.txn).toBe(txns[0]);
    const totals = spendingByCategory(txns, '2026-11', cats);
    for (const [category, cents] of totals) {
      const sum = parts
        .filter((p) => p.category === category)
        .reduce((s, p) => s + p.spentCents, 0);
      expect(sum).toBe(cents);
    }
    expect(parts.some((p) => p.category === 'LOAN_PAYMENTS')).toBe(false);
  });
});

describe('householdLimits', () => {
  const byOwner = {
    p1: { RENT: 150_000, FOOD: 40_000 },
    p2: { RENT: 250_000 },
    joint: { RENT: 400_000 },
  };

  it("adds up the two people's limits, and the joint ones only when they count", () => {
    expect(householdLimits(byOwner, false)).toEqual({ RENT: 400_000, FOOD: 40_000 });
    expect(householdLimits(byOwner, true)).toEqual({ RENT: 800_000, FOOD: 40_000 });
  });

  it('counts the joint limits while an open account is joint, or before names are set', () => {
    const acct = (owner: 'p1' | 'p2' | 'joint' | undefined, closed = false) => ({
      user: owner ? { owner } : {},
      closed,
    });
    expect(jointBudgetInUse([acct('p1'), acct('p2')], true)).toBe(false);
    expect(jointBudgetInUse([acct('p1'), acct('joint')], true)).toBe(true);
    expect(jointBudgetInUse([acct('joint', true)], true)).toBe(false);
    expect(jointBudgetInUse([acct(undefined)], false)).toBe(true);
  });
});

describe('rollover', () => {
  it('carries within a budget year that starts in November, from December 2026', () => {
    // November 2026 doesn't carry: the first carry starts in December.
    expect(rolloverMonths('2026-11')).toEqual([]);
    expect(rolloverMonths('2026-12')).toEqual([]);
    expect(rolloverMonths('2027-02')).toEqual(['2026-12', '2027-01']);
    expect(rolloverMonths('2027-10')).toHaveLength(10);
    // A new budget year starts again each November.
    expect(rolloverMonths('2027-11')).toEqual([]);
    expect(rolloverMonths('2028-02')).toEqual(['2027-11', '2027-12', '2028-01']);
    expect(rolloverMonths('2026-10')).toEqual([]);
  });

  // Medical: $300 a month, and a $500 refill every third month.
  const medical = { MEDICAL: 30_000 };
  const refills = [
    txn('2027-11-05', -2_000, 'MEDICAL'),
    txn('2027-12-05', -2_000, 'MEDICAL'),
    txn('2028-01-10', -50_000, 'MEDICAL'),
  ];

  it("adds what earlier months didn't spend, so a refill every few months fits", () => {
    const carry = carryInto('2028-01', refills, () => medical, cats);
    // $280 left in November and again in December.
    expect(carry).toEqual({ MEDICAL: 56_000 });
    const [line] = budgetSummary({
      month: '2028-01',
      today: '2028-01-20',
      txns: refills,
      limits: medical,
      categories: cats,
      carry,
    }).lines;
    expect(line).toMatchObject({ limitCents: 86_000, carriedCents: 56_000, over: false });
    expect(line?.leftCents).toBe(36_000);
  });

  it('takes overspending off later months, never below a $0 limit, and keeps the debt', () => {
    const travel = { TRAVEL: 40_000 };
    const spent = [txn('2027-11-05', -100_000, 'TRAVEL'), txn('2027-12-05', -10_000, 'TRAVEL')];
    const december = carryInto('2027-12', spent, () => travel, cats);
    expect(december).toEqual({ TRAVEL: -60_000 });
    const [line] = budgetSummary({
      month: '2027-12',
      today: '2027-12-20',
      txns: spent,
      limits: travel,
      categories: cats,
      carry: december,
    }).lines;
    // Still listed (not "unbudgeted"), at a $0 limit and over.
    expect(line).toMatchObject({ limitCents: 0, carriedCents: -60_000, over: true });
    // January: -$600 + ($400 - $100) = -$300 still owed.
    expect(carryInto('2028-01', spent, () => travel, cats)).toEqual({ TRAVEL: -30_000 });
  });

  it('carries set-asides only: a flexible line and a bill start fresh each month', () => {
    const limits = { FOOD_AND_DRINK: 40_000, RENT_AND_UTILITIES: 200_000, MEDICAL: 30_000 };
    const spent = [
      txn('2027-11-05', -10_000, 'FOOD_AND_DRINK'),
      txn('2027-11-02', -190_000, 'RENT_AND_UTILITIES'),
      txn('2027-11-09', -5_000, 'MEDICAL'),
    ];
    expect(carryInto('2027-12', spent, () => limits, cats)).toEqual({ MEDICAL: 25_000 });
    // A category the household made a set-aside carries too.
    const own = categoryIndex(
      DEFAULT_CATEGORIES.map((c) =>
        c.key === 'FOOD_AND_DRINK' ? { ...c, budgetKind: 'setAside' as const } : c,
      ),
    );
    expect(carryInto('2027-12', spent, () => limits, own)).toEqual({
      FOOD_AND_DRINK: 30_000,
      MEDICAL: 25_000,
    });
  });

  it('counts a month only for categories that had a limit then', () => {
    const limits: Record<string, Record<string, number>> = {
      '2027-11': {},
      '2027-12': { MEDICAL: 30_000 },
    };
    expect(carryInto('2028-01', refills, (m) => limits[m] ?? {}, cats)).toEqual({
      MEDICAL: 28_000,
    });
  });
});

describe('budgetByKind', () => {
  // Food is flexible, rent is a bill, medical and travel are set-asides (the starting kinds).
  const limits = {
    FOOD_AND_DRINK: 60_000,
    GENERAL_MERCHANDISE: 20_000,
    RENT_AND_UTILITIES: 200_000,
    MEDICAL: 10_000,
    TRAVEL: 25_000,
  };
  const txns = [
    // December 2026: the first month of kinds.
    txn('2026-12-03', -195_000, 'RENT_AND_UTILITIES'),
    txn('2026-12-10', -70_000, 'FOOD_AND_DRINK'),
    txn('2026-12-12', -2_000, 'MEDICAL'),
    // January 2027.
    txn('2027-01-03', -207_500, 'RENT_AND_UTILITIES'),
    txn('2027-01-08', -30_000, 'FOOD_AND_DRINK'),
    txn('2027-01-09', -5_000, 'GENERAL_MERCHANDISE'),
    txn('2027-01-15', -45_000, 'MEDICAL'),
    txn('2027-01-18', -4_000, 'ENTERTAINMENT'),
    txn('2027-01-19', 1_000, 'MEDICAL'), // a refund
  ];
  const january = budgetByKind({
    month: '2027-01',
    today: '2027-01-20',
    txns,
    limitsFor: () => limits,
    categories: cats,
  });

  it('puts each category with an amount under its kind', () => {
    expect(january.flexible.lines.map((l) => l.category)).toEqual([
      'FOOD_AND_DRINK',
      'GENERAL_MERCHANDISE',
    ]);
    expect(january.bills.map((l) => l.category)).toEqual(['RENT_AND_UTILITIES']);
    expect(january.setAsides.map((l) => l.name)).toEqual(['Medical', 'Travel']);
  });

  it('takes the headline numbers from the flexible lines alone, with nothing carried', () => {
    const f = january.flexible;
    // December's $100 of overspending on food doesn't come off January.
    expect(f.lines[0]).toMatchObject({ limitCents: 60_000, spentCents: 30_000, carriedCents: 0 });
    expect(f.totalLimitCents).toBe(80_000);
    expect(f.budgetedSpentCents).toBe(35_000);
    expect(f.totalLeftCents).toBe(45_000);
    // 12 days left counting the 20th: $450 / 12.
    expect(f.totalPerDayCents).toBe(3_750);
    expect(headline(f)).toBe('You can spend $37 a day for the next 12 days.');
    // Every dollar spent, and what has no amount set at all (entertainment).
    expect(f.totalSpentCents).toBe(35_000 + 207_500 + 44_000 + 4_000);
    expect(f.unbudgetedCents).toBe(4_000);
  });

  it('sets a bill against what was expected', () => {
    expect(january.bills[0]).toEqual({
      category: 'RENT_AND_UTILITIES',
      name: 'Rent & utilities',
      expectedCents: 200_000,
      paidCents: 207_500,
      differenceCents: 7_500,
    });
  });

  it('counts a set-aside over the budget year so far, this month included', () => {
    const [medical, travel] = january.setAsides;
    // $100 added in December and again in January; $20 spent, then $450 less a $10 refund.
    expect(medical).toEqual({
      category: 'MEDICAL',
      name: 'Medical',
      monthlyCents: 10_000,
      yearlyCents: 120_000,
      months: 2,
      addedCents: 20_000,
      spentCents: 46_000,
      spentThisMonthCents: 44_000,
      insideCents: -26_000,
    });
    expect(travel).toMatchObject({ addedCents: 50_000, spentCents: 0, insideCents: 50_000 });
  });

  it('starts a set-aside again in November, and counts only months it had an amount', () => {
    const later = budgetByKind({
      month: '2027-11',
      today: '2027-11-10',
      txns,
      limitsFor: () => limits,
      categories: cats,
    });
    expect(later.setAsides[0]).toMatchObject({ months: 1, addedCents: 10_000, spentCents: 0 });
    // Medical got its amount in January: December's $20 isn't counted against it.
    const fromJanuary = budgetByKind({
      month: '2027-01',
      today: '2027-01-20',
      txns,
      limitsFor: (m) => (m === '2026-12' ? { TRAVEL: 25_000 } : limits),
      categories: cats,
    });
    expect(fromJanuary.setAsides[0]).toMatchObject({
      months: 1,
      addedCents: 10_000,
      spentCents: 44_000,
    });
  });

  it('follows the kind the household chose for a category', () => {
    const own = categoryIndex(
      DEFAULT_CATEGORIES.map((c) =>
        c.key === 'MEDICAL' ? { ...c, budgetKind: 'flexible' as const } : c,
      ),
    );
    const b = budgetByKind({
      month: '2027-01',
      today: '2027-01-20',
      txns,
      limitsFor: () => limits,
      categories: own,
    });
    expect(b.setAsides.map((l) => l.category)).toEqual(['TRAVEL']);
    expect(b.flexible.lines.map((l) => l.category)).toContain('MEDICAL');
  });
});

describe("a set-aside's yearly amount", () => {
  it('is kept as a twelfth a month, to the cent', () => {
    expect(monthlyFromYearly(120_000)).toBe(10_000);
    expect(monthlyFromYearly(100_000)).toBe(8_333);
  });

  it('reads back as the whole dollars typed when the twelfths do not divide evenly', () => {
    expect(yearlyFromMonthly(10_000)).toBe(120_000);
    // $83.33 a month is $999.96: shown as the $1,000 typed.
    expect(yearlyFromMonthly(8_333)).toBe(100_000);
    for (const yearly of [50_000, 75_000, 100_000, 250_000, 365_000]) {
      expect(yearlyFromMonthly(monthlyFromYearly(yearly))).toBe(yearly);
    }
    // An amount that was typed by the month keeps its exact twelve.
    expect(yearlyFromMonthly(8_350)).toBe(100_200);
    expect(yearlyFromMonthly(4_321)).toBe(51_852);
  });
});

describe('moves between flexible lines', () => {
  const limits = { FOOD_AND_DRINK: 20_000, GENERAL_MERCHANDISE: 15_000, ENTERTAINMENT: 5_000 };
  const move = (from: string, to: string, cents: number) => ({
    key: `${from}>${to}`,
    from,
    to,
    cents,
  });

  it('takes from one line and gives to another, leaving the total as it was', () => {
    const moved = withMoves(limits, [move('GENERAL_MERCHANDISE', 'FOOD_AND_DRINK', 6_000)]);
    expect(moved).toEqual({
      FOOD_AND_DRINK: 26_000,
      GENERAL_MERCHANDISE: 9_000,
      ENTERTAINMENT: 5_000,
    });
    const sum = (l: Record<string, number>) => Object.values(l).reduce((s, c) => s + c, 0);
    expect(sum(moved)).toBe(sum(limits));
  });

  it('gives back the limits as set, even when a move emptied a line', () => {
    const moves = [
      move('ENTERTAINMENT', 'FOOD_AND_DRINK', 5_000),
      move('GENERAL_MERCHANDISE', 'FOOD_AND_DRINK', 6_000),
    ];
    const moved = withMoves(limits, moves);
    // Entertainment has nothing left this month, so it isn't a line.
    expect(moved).toEqual({ FOOD_AND_DRINK: 31_000, GENERAL_MERCHANDISE: 9_000 });
    expect(withoutMoves(moved, moves)).toEqual(limits);
  });

  it('shows a line a move would take below zero, for the check that refuses it', () => {
    expect(afterMoves(limits, [move('ENTERTAINMENT', 'FOOD_AND_DRINK', 8_000)])).toMatchObject({
      ENTERTAINMENT: -3_000,
    });
  });
});
