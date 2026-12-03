import { describe, expect, it } from 'vitest';
import { DEFAULT_CATEGORIES } from './categories.js';
import type { AccountRecord, TxnRecord } from './plaidSchemas.js';
import { budgetStartMonth, buildFacts, factsMonths, type FactsInput } from './reportFacts.js';
import {
  budgetMoveProblems,
  budgetRuleProblems,
  factNumbers,
  reportContentSchema,
} from './reports.js';

const acct = (
  owner: 'p1' | 'p2' | 'joint',
  type = 'depository',
  cents = 100_000,
): AccountRecord => ({
  itemId: 'bank',
  plaid: {
    name: `${owner} account`,
    officialName: null,
    mask: null,
    type,
    subtype: null,
    currentCents: cents,
    availableCents: null,
    limitCents: null,
    currency: 'USD',
  },
  user: { hidden: false, owner },
  closed: false,
});

let n = 0;
const txn = (
  date: string,
  cents: number,
  category: string,
  accountId: string,
  merchant = 'Shop',
) => ({
  id: `t${String(++n)}`,
  data: {
    itemId: 'bank',
    user: {},
    plaid: {
      accountId,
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
  } satisfies TxnRecord,
});

const base: FactsInput = {
  kind: 'weekly',
  today: '2026-11-23',
  now: new Date('2026-11-23T15:00:00Z'),
  people: { p1: 'Alex', p2: 'Sam' },
  categories: DEFAULT_CATEGORIES,
  accounts: [
    { id: 'alex', data: acct('p1') },
    { id: 'sam', data: acct('p2') },
    // The joint account is ticked as savings: the pool the goals and promotions draw on.
    {
      id: 'both',
      data: { ...acct('joint'), user: { hidden: false, owner: 'joint', savings: true } },
    },
    {
      id: 'loan',
      data: {
        ...acct('p1', 'loan', 2_345_600),
        itemId: 'manual',
        manual: {
          updatedAt: '2026-11-01T00:00:00.000Z',
          aprBps: 545,
          minimumCents: 28_000,
          dueDay: 12,
        },
      },
    },
  ],
  transactions: [
    txn('2026-11-20', -12_000, 'FOOD_AND_DRINK', 'alex', 'Whole Foods'),
    txn('2026-11-18', -4_500, 'FOOD_AND_DRINK', 'sam', 'Cafe'),
    txn('2026-11-19', -90_000, 'RENT_AND_UTILITIES', 'both', 'Landlord'),
    txn('2026-11-15', 400_000, 'INCOME', 'alex', 'Payroll'),
    txn('2026-11-01', -8_000, 'FOOD_AND_DRINK', 'alex', 'Whole Foods'),
    txn('2026-10-10', -60_000, 'FOOD_AND_DRINK', 'sam', 'Market'),
  ],
  budgetsByOwner: {
    '2026-10': { p1: {}, p2: {}, joint: {} },
    '2026-11': {
      p1: { FOOD_AND_DRINK: 30_000 },
      p2: { FOOD_AND_DRINK: 20_000 },
      joint: { RENT_AND_UTILITIES: 100_000 },
    },
  },
  plans: [
    {
      id: 'house',
      data: {
        type: 'goal',
        kind: 'house',
        name: 'House',
        targetCents: 6_000_000,
        targetMonth: '2028-11',
        status: 'active',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    },
    {
      id: 'promo',
      data: {
        type: 'promo',
        name: 'Card 0%',
        balanceCents: 240_000,
        endDate: '2027-01-07',
        status: 'active',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    },
  ],
  log: [
    {
      id: 'l1',
      data: {
        type: 'income',
        date: '2026-11-20',
        text: 'Raise',
        amountCents: 600_000,
        owner: 'p1',
        createdAt: '2026-11-20T00:00:00.000Z',
      },
    },
  ],
  unusualThresholdCents: 20_000,
  savingsOrders: { joint: [], p1: [], p2: [] },
  lastReport: null,
};

describe('factsMonths', () => {
  it('reads the 13 months up to today', () => {
    const months = factsMonths('2026-11-23');
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2025-11');
  });
});

describe('weekly facts', () => {
  const f = buildFacts(base);
  if (f.kind !== 'weekly') throw new Error('expected weekly');

  it('covers the 7 days to today, with spending by category and the biggest charges', () => {
    expect(f.period).toEqual({ from: '2026-11-17', to: '2026-11-23' });
    expect(f.thisWeek.spentCents).toBe(12_000 + 4_500 + 90_000);
    expect(f.thisWeek.biggestCharges[0]).toMatchObject({ merchant: 'Landlord', whose: 'joint' });
  });

  it('lists only spending as the biggest charges: never a card payment or a transfer', () => {
    const g = buildFacts({
      ...base,
      transactions: [
        ...base.transactions,
        txn('2026-11-21', -500_000, 'LOAN_PAYMENTS', 'alex', 'WF Credit Card'),
        txn('2026-11-21', -300_000, 'TRANSFER_OUT', 'alex', 'To savings'),
      ],
    });
    if (g.kind !== 'weekly') throw new Error('expected weekly');
    expect(g.thisWeek.biggestCharges.map((c) => c.merchant)).toEqual([
      'Landlord',
      'Whole Foods',
      'Cafe',
    ]);
  });

  it("gives the month's budget for Combined, each person and joint accounts", () => {
    const [combined, alex, sam, joint] = f.monthToDateBudgets;
    expect(combined?.totalLimitCents).toBe(150_000);
    expect(alex).toMatchObject({
      whose: 'Alex',
      budgetedSpentCents: 20_000,
      totalLimitCents: 30_000,
    });
    expect(sam).toMatchObject({ whose: 'Sam', budgetedSpentCents: 4_500 });
    expect(joint).toMatchObject({ whose: 'joint accounts', budgetedSpentCents: 90_000 });
  });

  it('gives each line the even pace by today, not a month-end forecast', () => {
    // Nov 23 is 23 of 30 days: an even pace through $300 is $230 by today. $200 is spent.
    const food = f.monthToDateBudgets[1]?.lines[0];
    expect(food).toMatchObject({
      category: 'Food & drink',
      spentCents: 20_000,
      limitCents: 30_000,
      evenPaceByTodayCents: 23_000,
      spentVsEvenPaceCents: -3_000,
    });
    expect(food).not.toHaveProperty('onPaceToSpendCents');
  });

  it("lists what's coming up, the week's log, and the loan typed by hand", () => {
    expect(f.comingUpInTwoWeeks.promosEndingSoon).toHaveLength(1);
    expect(f.comingUpInTwoWeeks.loanPayments[0]).toMatchObject({
      interestRatePct: 5.45,
      dueDayOfMonth: 12,
    });
    expect(f.log).toEqual([
      { date: '2026-11-20', type: 'income', text: 'Raise', amountCents: 600_000, whose: 'Alex' },
    ]);
  });
});

describe('monthly facts', () => {
  const f = buildFacts({ ...base, kind: 'monthly' });
  if (f.kind !== 'monthly') throw new Error('expected monthly');

  it('leaves the even pace out of a finished month, where it would only repeat the limit', () => {
    const october = buildFacts({
      ...base,
      kind: 'monthly',
      budgetsByOwner: {
        ...base.budgetsByOwner,
        '2026-10': { p1: {}, p2: { FOOD_AND_DRINK: 50_000 }, joint: {} },
      },
    });
    if (october.kind !== 'monthly') throw new Error('expected monthly');
    const food = october.budgets[2]?.lines[0];
    expect(food).toMatchObject({ category: 'Food & drink', spentCents: 60_000 });
    expect(food).not.toHaveProperty('evenPaceByTodayCents');
    expect(food).not.toHaveProperty('spentVsEvenPaceCents');
  });

  it('covers the last whole month, with the savings share and a 12-month trend', () => {
    expect(f.period).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(f.month).toMatchObject({
      month: '2026-10',
      spentCents: 60_000,
      incomeCents: 0,
      savingsShare: null,
    });
    expect(f.trend).toHaveLength(12);
  });

  it('shares the savings out by deadline, and counts the loan as owed', () => {
    // $1,000 of savings goes to the card first (it ends in January); the house gets none of it.
    expect(f.savings).toMatchObject({ totalCents: 100_000, needPerMonthCents: 320_000 });
    expect(f.promos[0]).toMatchObject({
      balanceCents: 240_000,
      balanceFrom: 'typed',
      coveredBySavingsCents: 100_000,
    });
    expect(f.goals[0]).toMatchObject({
      name: 'House',
      coveredBySavingsCents: 0,
      stillNeededCents: 6_000_000,
      neededPerMonthCents: 250_000,
    });
    expect(f.netWorth.debtsCents).toBe(2_345_600);
  });

  it('fills the ranking, says what is ranked above a short card, and lists expected costs', () => {
    const g = buildFacts({
      ...base,
      kind: 'monthly',
      savingsOrders: { joint: ['house', 'promo'], p1: [], p2: [] },
      plans: [
        ...base.plans,
        {
          id: 'refill',
          data: {
            type: 'cost',
            name: 'Refill',
            amountCents: 50_000,
            date: '2026-12-10',
            cadence: 'quarterly',
            category: 'FOOD_AND_DRINK',
            status: 'active',
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        },
      ],
    });
    if (g.kind !== 'monthly') throw new Error('expected monthly');
    expect(g.savings.totalCents).toBe(100_000);
    expect(g.savings.pools.map((p) => [p.whose, p.totalCents, p.ranking])).toEqual([
      ['joint', 100_000, ['House', 'Card 0%']],
      ['Alex', 0, ['Card 0%', 'House']],
      ['Sam', 0, ['Card 0%', 'House']],
    ]);
    expect(g.goals[0]).toMatchObject({
      coveredBySavingsCents: 100_000,
      coveredBy: { joint: 100_000 },
    });
    expect(g.goals[0]).not.toHaveProperty('shortBecauseRankedBelow');
    expect(g.promos[0]).toMatchObject({
      coveredBySavingsCents: 0,
      whose: 'joint',
      shortBecauseRankedBelow: { joint: ['House'] },
    });
    expect(g.expectedCostsNext12Months.totalCents).toBe(200_000);
    expect(g.expectedCostsNext12Months.items[0]).toMatchObject({
      name: 'Refill',
      date: '2026-12-10',
      category: 'Food & drink',
    });
  });
});

describe('budget planning', () => {
  it('starts a change this month in its first 10 days, else next month', () => {
    expect(budgetStartMonth('2026-12-03')).toBe('2026-12');
    expect(budgetStartMonth('2026-12-10')).toBe('2026-12');
    expect(budgetStartMonth('2026-11-23')).toBe('2026-12');
    expect(budgetStartMonth('2026-12-11')).toBe('2027-01');
  });

  const insurance = ['2026-08-10', '2026-09-10', '2026-10-10'].map((d) =>
    txn(d, -8_817, 'GENERAL_SERVICES', 'sam', 'Progressive'),
  );
  const f = buildFacts({
    ...base,
    kind: 'monthly',
    transactions: [...base.transactions, ...insurance],
    budgetsByOwner: {
      ...base.budgetsByOwner,
      '2026-10': { p1: {}, p2: { FOOD_AND_DRINK: 50_000, GENERAL_SERVICES: 5_000 }, joint: {} },
      '2026-11': {
        p1: { FOOD_AND_DRINK: 30_000 },
        p2: { FOOD_AND_DRINK: 20_000, GENERAL_SERVICES: 5_000 },
        joint: { RENT_AND_UTILITIES: 100_000 },
      },
    },
  });
  if (f.kind !== 'monthly') throw new Error('expected monthly');
  const sam = f.budgetPlanning.owners.find((o) => o.whose === 'Sam');

  it("reads each owner's lines over the 6 months to the reported one, against the limits a change would replace", () => {
    expect(f.budgetPlanning.startsIn).toBe('2026-12');
    expect(f.budgetPlanning.monthsRead).toEqual([
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
    ]);
    expect(f.budgetPlanning.owners.map((o) => o.owner)).toEqual(['p1', 'p2', 'joint']);
    expect(sam?.lines.find((l) => l.categoryKey === 'FOOD_AND_DRINK')).toMatchObject({
      category: 'Food & drink',
      // December has no limits of its own yet: November's carry forward.
      limitCents: 20_000,
      spentByMonthCents: [0, 0, 0, 0, 0, 60_000],
      typicalCents: 0,
      highestCents: 60_000,
      // October's own limit was $500: $600 went over it once.
      monthsOverOwnLimit: 1,
    });
  });

  it('names what repeats in a line, so a limit is never set below it', () => {
    expect(sam?.lines.find((l) => l.categoryKey === 'GENERAL_SERVICES')).toMatchObject({
      limitCents: 5_000,
      monthsOverOwnLimit: 1,
      recurring: [{ merchant: 'Progressive', howOften: 'Every month', perMonthCents: 8_817 }],
      recurringPerMonthCents: 8_817,
    });
  });

  it('weighs the limits against take-home, loan payments and what the goals need', () => {
    const alex = f.budgetPlanning.owners.find((o) => o.owner === 'p1');
    expect(alex).toMatchObject({
      takeHomePerMonthCents: 0,
      loanPaymentsPerMonthCents: 28_000,
      goalsNeedPerMonthCents: 0,
      limitsTotalCents: 30_000,
      roomCents: -58_000,
    });
    expect(f.budgetPlanning.sharedGoalsNeedPerMonthCents).toBe(0);
    expect(f.budgetPlanning.householdRoomCents).toBe(
      f.budgetPlanning.owners.reduce((s, o) => s + o.roomCents, 0),
    );
    const joint = f.budgetPlanning.owners.find((o) => o.owner === 'joint');
    // The house and the card are nobody's in particular: the joint pool's to fill.
    expect(joint).toMatchObject({
      whose: 'joint accounts',
      goalsNeedPerMonthCents: f.savings.pools[0]?.needPerMonthCents,
      limitsTotalCents: 100_000,
    });
  });
});

describe('budget planning without a joint account', () => {
  it('takes joint goals and unowned loans off the household room, not one person', () => {
    const accounts = base.accounts
      .filter((a) => a.id !== 'both')
      .map((a) => (a.id === 'loan' ? { ...a, data: { ...a.data, user: { hidden: false } } } : a));
    const savings = {
      id: 'save',
      data: { ...acct('p1'), user: { hidden: false, owner: 'p1' as const, savings: true } },
    };
    const f = buildFacts({ ...base, kind: 'monthly', accounts: [...accounts, savings] });
    if (f.kind !== 'monthly') throw new Error('expected monthly');
    expect(f.budgetPlanning.owners.map((o) => o.owner)).toEqual(['p1', 'p2']);
    // The house and the card are joint: their need is shared, as is the loan nobody owns.
    expect(f.budgetPlanning.sharedGoalsNeedPerMonthCents).toBeGreaterThan(0);
    expect(f.budgetPlanning.sharedLoanPaymentsPerMonthCents).toBe(28_000);
    expect(f.budgetPlanning.owners[0]?.loanPaymentsPerMonthCents).toBe(0);
    expect(f.budgetPlanning.householdRoomCents).toBe(
      f.budgetPlanning.owners.reduce((s, o) => s + o.roomCents, 0) -
        f.budgetPlanning.sharedGoalsNeedPerMonthCents -
        28_000,
    );
  });
});

describe('saved and due', () => {
  const card = {
    id: 'card',
    data: {
      ...acct('p2', 'credit', 50_000),
      user: { hidden: false, owner: 'p2' as const, dueDay: 28 },
    },
  };
  const input = {
    ...base,
    accounts: [...base.accounts, card],
    transactions: [
      ...base.transactions,
      // Into the joint savings account, out of it, and its interest.
      txn('2026-11-02', 150_000, 'TRANSFER_IN', 'both'),
      txn('2026-11-12', -20_000, 'TRANSFER_OUT', 'both'),
      txn('2026-10-03', 90_000, 'TRANSFER_IN', 'both'),
    ],
  };

  it("gives the weekly report this month's savings so far, and cards due in two weeks", () => {
    const f = buildFacts(input);
    if (f.kind !== 'weekly') throw new Error('expected weekly');
    expect(f.savedThisMonth).toMatchObject({
      month: '2026-11',
      inCents: 150_000,
      // The transfer out, and the base's $900 rent paid from the same account: both left savings.
      outCents: 110_000,
      netCents: 40_000,
      // The same need the monthly facts give (the house and the card's offer).
      needPerMonthCents: 320_000,
      daysLeftInMonth: 8,
    });
    // Both names are set: each person's own savings accounts (the joint one is neither's).
    expect(f.savedThisMonth.byWhose).toEqual([
      { whose: 'Alex', netCents: 0 },
      { whose: 'Sam', netCents: 0 },
    ]);
    expect(f.comingUpInTwoWeeks.cardPayments).toEqual([
      { card: 'p2 account', whose: 'Sam', dueDate: '2026-11-28', owedNowCents: 50_000 },
    ]);
    expect(f.comingUpInTwoWeeks.cardsWithoutDueDay).toBe(0);
    expect(f.cards.find((c) => c.card === 'p2 account')).toMatchObject({
      dueDayOfMonth: 28,
      nextDueDate: '2026-11-28',
    });
  });

  it('gives the monthly report the last 3 months of savings against the need', () => {
    const f = buildFacts({ ...input, kind: 'monthly' });
    if (f.kind !== 'monthly') throw new Error('expected monthly');
    expect(f.savedByMonth.needPerMonthCents).toBe(f.savings.needPerMonthCents);
    expect(f.savedByMonth.months.map((m) => [m.month, m.netCents])).toEqual([
      ['2026-08', 0],
      ['2026-09', 0],
      ['2026-10', 90_000],
    ]);
  });
});

describe('interest on cash', () => {
  const bank = (
    id: string,
    subtype: string,
    cents: number,
    extra: Partial<AccountRecord['user']> = {},
  ) => ({
    id,
    data: {
      ...acct('p2', 'depository', cents),
      plaid: { ...acct('p2', 'depository', cents).plaid, name: id, subtype },
      user: { hidden: false, owner: 'p2' as const, ...extra },
    },
  });
  const paid = (
    date: string,
    cents: number,
    accountId: string,
    code = 'INCOME_INTEREST_EARNED',
  ) => {
    const t = txn(date, cents, 'INCOME', accountId, 'Interest Paid');
    return { ...t, data: { ...t.data, plaid: { ...t.data.plaid, categoryDetailed: code } } };
  };
  const f = buildFacts({
    ...base,
    kind: 'monthly',
    accounts: [
      bank('High', 'savings', 1_000_000),
      bank('Low', 'savings', 2_400_000),
      bank('CD', 'cd', 500_000),
      bank('Checking', 'checking', 900_000),
      bank('Hidden', 'savings', 50_000, { hidden: true }),
      { id: 'card', data: acct('p2', 'credit', 30_000) },
    ],
    transactions: [
      ...['2026-08-31', '2026-09-30', '2026-10-31'].flatMap((d) => [
        paid(d, 2_900, 'High'),
        paid(d, 1_700, 'CD'),
        paid(d, 500, 'Hidden'),
      ]),
      paid('2026-08-21', 80, 'Low'),
      paid('2026-09-22', 80, 'Low'),
      // A credit union calls it a dividend.
      paid('2026-10-22', 80, 'Low', 'INCOME_DIVIDENDS'),
      // Outside the 3 months, money out, and a card's interest charge: none of it counts.
      paid('2026-07-31', 9_999, 'Checking'),
      paid('2026-11-19', 9_999, 'Checking'),
      paid('2026-10-15', -9_999, 'Checking'),
      paid('2026-10-20', 9_999, 'card'),
    ],
  });
  if (f.kind !== 'monthly') throw new Error('expected monthly');
  const cash = f.interestOnCash;

  it("reads each open, shown bank account's interest over the 3 months to the reported one", () => {
    expect(cash.months).toEqual(['2026-08', '2026-09', '2026-10']);
    expect(cash.accounts.map((a) => a.name)).toEqual(['Low', 'High', 'Checking', 'CD']);
    expect(cash.accounts.find((a) => a.name === 'Low')?.interestByMonthCents).toEqual([80, 80, 80]);
    expect(cash.accounts.find((a) => a.name === 'Checking')?.interestByMonthCents).toEqual([
      0, 0, 0,
    ]);
    expect(cash.interestInMonthCents).toBe(2_900 + 1_700 + 80);
  });

  it('gives a rough yearly rate, and what each balance would earn at your best flexible rate', () => {
    expect(cash.accounts.find((a) => a.name === 'High')?.roughYearlyRate).toBe(0.0348);
    expect(cash.accounts.find((a) => a.name === 'Low')?.roughYearlyRate).toBe(0.0004);
    // The CD pays more, but its money is locked in: the yardstick is the best savings rate.
    expect(cash.accounts.find((a) => a.name === 'CD')?.roughYearlyRate).toBe(0.0408);
    expect(cash.highest).toEqual({ account: 'High', roughYearlyRate: 0.0348 });
    expect(cash.accounts.find((a) => a.name === 'Low')).toMatchObject({
      atYourHighestRatePerMonthCents: 6_960,
    });
    expect(cash.accounts.find((a) => a.name === 'Checking')).toMatchObject({
      atYourHighestRatePerMonthCents: 2_610,
    });
    expect(cash.accounts.find((a) => a.name === 'High')).not.toHaveProperty(
      'atYourHighestRatePerMonthCents',
    );
    expect(cash.accounts.find((a) => a.name === 'CD')).not.toHaveProperty(
      'atYourHighestRatePerMonthCents',
    );
    expect(cash.earningNothingCents).toBe(900_000);
  });

  it('lets a report write a rate as a percent', () => {
    const known = factNumbers(f);
    expect(known.has(3.48)).toBe(true);
    expect(known.has(69.6)).toBe(true);
  });

  it('has no best rate when no flexible account pays anything', () => {
    const none = buildFacts({ ...base, kind: 'monthly' });
    if (none.kind !== 'monthly') throw new Error('expected monthly');
    expect(none.interestOnCash.highest).toBeNull();
    expect(none.interestOnCash.accounts.every((a) => a.roughYearlyRate === 0)).toBe(true);
    expect(none.interestOnCash.accounts[0]).not.toHaveProperty('atYourHighestRatePerMonthCents');
  });
});

describe('paychecks', () => {
  const pay = ['09-04', '09-18', '10-02', '10-16', '10-30', '11-13'].map((d) =>
    txn(`2026-${d}`, 200_000, 'INCOME', 'sam', 'Hospital Payroll'),
  );

  it('gives regular take-home, a third paycheck in the month, and the steadier left over', () => {
    const f = buildFacts({
      ...base,
      kind: 'monthly',
      transactions: [...base.transactions, ...pay],
    });
    if (f.kind !== 'monthly') throw new Error('expected monthly');
    expect(f.paychecks).toEqual([
      {
        payer: 'Hospital Payroll',
        whose: 'Sam',
        howOften: 'Every 2 weeks',
        typicalCents: 200_000,
        latestCents: 200_000,
        perMonthCents: 433_333,
        lastDate: '2026-11-13',
        nextDate: '2026-11-27',
      },
    ]);
    expect(f.regularTakeHomePerMonthCents).toBe(433_333);
    // October had 3 paydays where most months have 2.
    expect(f.paydaysInMonth).toEqual([
      { payer: 'Hospital Payroll', count: 3, usualCount: 2, extraCents: 200_000 },
    ]);
    // $600 of spending over August to October is $200 a month.
    expect(f.leftOverLastThreeMonths.atRegularTakeHomePerMonthCents).toBe(433_333 - 20_000);
  });

  it('lists paydays in the next two weeks, and has no take-home without paychecks', () => {
    const w = buildFacts({ ...base, transactions: [...base.transactions, ...pay] });
    if (w.kind !== 'weekly') throw new Error('expected weekly');
    expect(w.comingUpInTwoWeeks.paydays.map((p) => p.nextDate)).toEqual(['2026-11-27']);
    const m = buildFacts({ ...base, kind: 'monthly' });
    if (m.kind !== 'monthly') throw new Error('expected monthly');
    expect(m.paychecks).toEqual([]);
    expect(m.leftOverLastThreeMonths.atRegularTakeHomePerMonthCents).toBeNull();
  });
});

describe('follow-up', () => {
  it("carries the last report's steps, what was decided, why not, and the charges it asked about", () => {
    const f = buildFacts({
      ...base,
      lastReport: {
        id: 'r1',
        data: {
          content: {
            kind: 'weekly',
            title: 'Last week',
            headline: 'x',
            summary: 'x',
            sections: [],
            steps: [
              { id: 'a', text: 'Cancel the gym' },
              { id: 'b', text: 'Move $500 to savings' },
              { id: 'c', text: 'Pay off the Rewards card now' },
            ],
            explanations: [],
            questions: [],
            sinceLast: [],
            gaps: [],
            askAbout: [
              { txnId: 'askedAAAAAAAAAAAAAAA1', question: 'What was this?', wants: 'note' },
            ],
            workings: [],
            budgetChanges: [],
            budgetMoves: [],
          },
          period: { from: '2026-11-10', to: '2026-11-16' },
          unverified: [],
          decisions: { a: 'done', c: 'notnow' },
          reasons: { c: 'We pay it on December 20 to keep the interest' },
          asked: {},
          createdAt: '2026-11-17T00:00:00.000Z',
        },
      },
    });
    expect(f.lastReport?.steps).toEqual([
      { step: 'Cancel the gym', decision: 'we did this' },
      { step: 'Move $500 to savings', decision: 'no decision recorded' },
      {
        step: 'Pay off the Rewards card now',
        decision: 'not now',
        whyNot: 'We pay it on December 20 to keep the interest',
      },
    ]);
    expect(f.lastReport?.askedAbout).toEqual([
      { id: 'askedAAAAAAAAAAAAAAA1', question: 'What was this?' },
    ]);
  });
});

describe('the raw material', () => {
  const card: { id: string; data: AccountRecord } = {
    id: 'reflect',
    data: {
      ...acct('p1', 'credit', 512_340),
      plaid: { ...acct('p1', 'credit', 512_340).plaid, name: 'REWARDS', mask: '1234' },
    },
  };
  const payment = (date: string, cents: number) => {
    const t = txn(date, cents, 'LOAN_PAYMENTS', 'reflect', 'Payment');
    const plaid: TxnRecord['plaid'] = {
      ...t.data.plaid,
      categoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    };
    return { id: t.id, data: { ...t.data, plaid } };
  };
  const noted = txn('2026-10-12', -140_000, 'TRAVEL', 'alex', 'ITA Airways');
  noted.data.user = { notes: 'Flight to see my sister' };
  noted.data.plaid.name = 'ITA AIRWAYS ROMA';
  const input: FactsInput = {
    ...base,
    kind: 'monthly',
    accounts: [...base.accounts, card],
    transactions: [
      ...base.transactions,
      noted,
      payment('2026-09-15', 6_700),
      payment('2026-10-15', 6_500),
    ],
    plans: [
      ...base.plans,
      {
        id: 'promo-reflect',
        data: {
          type: 'promo',
          name: 'Wells Fargo Rewards',
          accountId: 'reflect',
          endDate: '2026-12-27',
          status: 'active',
          createdAt: '2026-11-01T00:00:00.000Z',
        },
      },
    ],
    log: [
      ...base.log,
      {
        id: 'h1',
        data: {
          type: 'household',
          date: '2026-11-24',
          text: 'We pay every card in full on its due date.',
          createdAt: '2026-11-24T00:00:00.000Z',
        },
      },
    ],
  };

  it("lists every transaction in the ledger with its note, card and the bank's description", () => {
    const f = buildFacts(input);
    const row = f.ledger.transactions.find((t) => t.id === noted.id);
    expect(row).toMatchObject({
      date: '2026-10-12',
      merchant: 'ITA Airways',
      description: 'ITA AIRWAYS ROMA',
      cents: -140_000,
      category: 'Travel',
      account: 'p1 account',
      whose: 'Alex',
      note: 'Flight to see my sister',
    });
    expect(f.ledger.from).toBe('2025-11-01');
  });

  it("gives each card its payments, and a 0% card's likely minimum to its promotion", () => {
    const f = buildFacts(input);
    if (f.kind !== 'monthly') throw new Error('expected monthly');
    expect(f.cards).toEqual([
      expect.objectContaining({
        card: 'REWARDS ending 1234',
        zeroPercentOffer: 'Wells Fargo Rewards',
        recentPayments: [
          { date: '2026-10-15', cents: 6_500 },
          { date: '2026-09-15', cents: 6_700 },
        ],
        interestLast12MonthsCents: 0,
        likelyMinimumCents: 6_500,
        earlierSmallPaymentsCents: [6_700],
      }),
    ]);
    expect(f.promos.find((p) => p.name === 'Wells Fargo Rewards')).toMatchObject({
      minimumCents: null,
      likelyMinimumCents: 6_500,
    });
  });

  it("carries household notes whatever their date, and keeps them out of the month's log", () => {
    const f = buildFacts(input);
    expect(f.householdNotes).toEqual([
      {
        text: 'We pay every card in full on its due date.',
        whose: 'not set',
        writtenOn: '2026-11-24',
      },
    ]);
    expect(f.log.some((l) => l.type === 'household')).toBe(false);
  });
});

describe('facts by budget kind, from December 2026', () => {
  // Paid every 2 weeks into Alex's account: 26 a year, $4,333.33 a month.
  const pay = [
    '2026-10-23',
    '2026-11-06',
    '2026-11-20',
    '2026-12-04',
    '2026-12-18',
    '2027-01-01',
    '2027-01-15',
  ].map((d) => txn(d, 200_000, 'INCOME', 'alex', 'Acme Payroll'));
  const takeHome = Math.round((200_000 * 26) / 12);
  const limits = {
    p1: { FOOD_AND_DRINK: 30_000, MEDICAL: 10_000 },
    p2: { FOOD_AND_DRINK: 20_000, MEDICAL: 5_000 },
    joint: { RENT_AND_UTILITIES: 100_000 },
  };
  const input: FactsInput = {
    ...base,
    kind: 'monthly',
    today: '2027-01-16',
    now: new Date('2027-01-16T15:00:00Z'),
    savingTargetCents: 100_000,
    transactions: [
      ...pay,
      txn('2026-12-03', -104_000, 'RENT_AND_UTILITIES', 'both', 'Landlord'),
      txn('2026-12-05', -26_000, 'FOOD_AND_DRINK', 'alex', 'Whole Foods'),
      txn('2026-12-08', -9_000, 'FOOD_AND_DRINK', 'sam', 'Cafe'),
      txn('2026-12-12', -32_000, 'MEDICAL', 'alex', 'Dentist'),
      txn('2026-12-20', -7_000, 'ENTERTAINMENT', 'sam', 'Cinema'),
    ],
    budgetsByOwner: { '2026-12': limits, '2027-01': limits, '2027-02': limits },
  };
  const f = buildFacts(input);
  if (f.kind !== 'monthly') throw new Error('expected monthly');
  const [combined, alex] = f.budgets;

  it("gives the reported month's budget by kind: flexible lines, bills and set-asides", () => {
    expect(combined).toMatchObject({
      byKind: true,
      timing: 'past',
      // Flexible lines only: Food & drink for both people.
      totalLimitCents: 50_000,
      budgetedSpentCents: 35_000,
      leftCents: 15_000,
      // Entertainment has no amount set.
      unbudgetedSpentCents: 7_000,
      totalSpentCents: 104_000 + 35_000 + 32_000 + 7_000,
      billsExpectedCents: 100_000,
      billsPaidCents: 104_000,
    });
    expect(combined?.lines.map((l) => l.category)).toEqual(['Food & drink']);
    expect(combined?.bills).toEqual([
      {
        category: 'Rent & utilities',
        expectedCents: 100_000,
        paidCents: 104_000,
        differenceCents: 4_000,
      },
    ]);
    expect(alex?.setAsides).toEqual([
      {
        category: 'Medical',
        yearlyCents: 120_000,
        addedEachMonthCents: 10_000,
        monthsAdded: 1,
        setAsideSoFarCents: 10_000,
        spentSoFarCents: 32_000,
        spentInMonthCents: 32_000,
        inItNowCents: -22_000,
      },
    ]);
  });

  it('keeps one list of limits for a month before December 2026', () => {
    const before = buildFacts({ ...base, kind: 'monthly' });
    if (before.kind !== 'monthly') throw new Error('expected monthly');
    expect(before.budgets[0]).toMatchObject({ byKind: false });
    expect(before.budgets[0]).not.toHaveProperty('bills');
  });

  it("names each planning line's kind, and a set-aside's yearly amount and last 12 months", () => {
    expect(f.budgetPlanning).toMatchObject({ startsIn: '2027-02', byKind: true });
    const alex = f.budgetPlanning.owners.find((o) => o.owner === 'p1');
    expect(alex?.limitsByKindCents).toEqual({ flexible: 30_000, setAside: 10_000, bills: 0 });
    expect(alex?.lines.find((l) => l.categoryKey === 'MEDICAL')).toMatchObject({
      kind: 'setAside',
      limitCents: 10_000,
      yearlyCents: 120_000,
      spentLast12MonthsCents: 32_000,
    });
    const food = alex?.lines.find((l) => l.categoryKey === 'FOOD_AND_DRINK');
    expect(food).toMatchObject({ kind: 'flexible', limitCents: 30_000 });
    expect(food).not.toHaveProperty('yearlyCents');
  });

  it("works the flexible total out as the Month screen's saving target does", () => {
    // $4,333.33 take-home, less $1,000 target, $280 loan, $1,000 rent and $150 of set-asides.
    const flexibleTotal = takeHome - 100_000 - 28_000 - 100_000 - 15_000;
    expect(f.budgetPlanning.flexiblePlan).toEqual({
      month: '2027-02',
      regularTakeHomeCents: takeHome,
      savingTargetCents: 100_000,
      requiredLoanPaymentsCents: 28_000,
      billsExpectedCents: 100_000,
      setAsidesPerMonthCents: 15_000,
      flexibleTotalCents: flexibleTotal,
      flexibleLimitsCents: 50_000,
      unassignedCents: flexibleTotal - 50_000,
    });
  });

  it('leaves the flexible total out without a saving target, or before December 2026', () => {
    const noTarget = buildFacts({ ...input, savingTargetCents: null });
    if (noTarget.kind !== 'monthly') throw new Error('expected monthly');
    expect(noTarget.budgetPlanning.flexiblePlan).toBeNull();
    expect(noTarget.savingTarget).toBeNull();
    const early = buildFacts({
      ...base,
      kind: 'monthly',
      today: '2026-11-05',
      savingTargetCents: 100_000,
    });
    if (early.kind !== 'monthly') throw new Error('expected monthly');
    expect(early.budgetPlanning).toMatchObject({ startsIn: '2026-11', byKind: false });
    expect(early.budgetPlanning.flexiblePlan).toBeNull();
    expect(early.budgetPlanning.owners[0]?.lines[0]).not.toHaveProperty('kind');
    // The target is set, but no month it counts for has finished.
    expect(early.savingTarget).toMatchObject({ month: null, budgetYearSoFar: null });
  });

  it('checks the reported month and the budget year so far against the target', () => {
    // December: two paydays in, less rent, flexible spending and the loan.
    const left = 400_000 - 104_000 - (35_000 + 7_000) - 28_000;
    expect(f.savingTarget).toEqual({
      targetPerMonthCents: 100_000,
      countsFrom: '2026-12',
      month: {
        month: '2026-12',
        incomeCents: 400_000,
        billsPaidCents: 104_000,
        flexibleSpentCents: 42_000,
        setAsideSpentCents: 32_000,
        requiredLoanPaymentsCents: 28_000,
        leftCents: left,
        neededCents: 100_000 + 15_000,
        aboveCents: left - 115_000,
        keptCents: left - 32_000,
      },
      budgetYearSoFar: {
        months: ['2026-12'],
        keptCents: left - 32_000,
        targetCents: 100_000,
        aboveCents: left - 32_000 - 100_000,
      },
    });
  });

  it("doesn't count a card's typed minimum as a loan payment", () => {
    const card = {
      id: 'card',
      data: {
        ...acct('p1', 'credit', 50_000),
        itemId: 'manual',
        manual: { updatedAt: '2026-11-01T00:00:00.000Z', minimumCents: 3_500 },
      },
    };
    const g = buildFacts({ ...input, accounts: [...input.accounts, card] });
    if (g.kind !== 'monthly') throw new Error('expected monthly');
    expect(g.budgetPlanning.owners.find((o) => o.owner === 'p1')?.loanPaymentsPerMonthCents).toBe(
      28_000,
    );
    expect(g.budgetPlanning.flexiblePlan?.requiredLoanPaymentsCents).toBe(28_000);
  });

  it('gives the upload check what it needs to hold changes to the flexible total', () => {
    const changes = (limitCents: number) =>
      reportContentSchema.parse({
        kind: 'monthly',
        title: 'December',
        headline: 'A quiet month.',
        summary: 'Nothing to add.',
        sections: [],
        steps: [],
        budgetChanges: [{ owner: 'p1', category: 'FOOD_AND_DRINK', limitCents, why: 'It fits.' }],
      });
    // The flexible total is $1,903.33 and Sam's line holds $200 of it.
    expect(budgetRuleProblems(changes(170_000), f)).toEqual([]);
    expect(budgetRuleProblems(changes(180_000), f)).toEqual([
      'After these changes the flexible limits add up to $2,000, $96.67 more than the flexible total of $1,903.33.',
    ]);
  });

  it("gives a weekly report this month's budget by kind too", () => {
    const w = buildFacts({ ...input, kind: 'weekly' });
    if (w.kind !== 'weekly') throw new Error('expected weekly');
    expect(w.monthToDateBudgets[0]).toMatchObject({ byKind: true, timing: 'current' });
    // The month isn't over: a bill has no difference yet.
    expect(w.monthToDateBudgets[0]?.bills?.[0]).toEqual({
      category: 'Rent & utilities',
      expectedCents: 100_000,
      paidCents: 0,
    });
  });
});

describe('weekly facts for moves between flexible lines', () => {
  const limits = {
    p1: { FOOD_AND_DRINK: 30_000, MEDICAL: 10_000 },
    p2: { FOOD_AND_DRINK: 26_000, GENERAL_MERCHANDISE: 9_000, ENTERTAINMENT: 5_000 },
    joint: { RENT_AND_UTILITIES: 100_000 },
  };
  const input: FactsInput = {
    ...base,
    today: '2027-01-16',
    now: new Date('2027-01-16T15:00:00Z'),
    transactions: [
      txn('2027-01-05', -16_000, 'FOOD_AND_DRINK', 'sam', 'Market'),
      txn('2027-01-09', -4_000, 'GENERAL_MERCHANDISE', 'sam', 'Shop'),
      // A streaming charge on the 20th of each month: one more is due before January ends.
      txn('2026-10-20', -1_599, 'ENTERTAINMENT', 'sam', 'Netflix'),
      txn('2026-11-20', -1_599, 'ENTERTAINMENT', 'sam', 'Netflix'),
      txn('2026-12-20', -1_599, 'ENTERTAINMENT', 'sam', 'Netflix'),
      txn('2027-01-03', -9_000, 'MEDICAL', 'alex', 'Dentist'),
    ],
    budgetsByOwner: { '2026-12': limits, '2027-01': limits },
    budgetMoves: {
      '2027-01': {
        p1: [],
        p2: [{ key: 'r1:p2', from: 'GENERAL_MERCHANDISE', to: 'FOOD_AND_DRINK', cents: 6_000 }],
        joint: [],
      },
    },
    plans: [
      ...base.plans,
      {
        id: 'gift',
        data: {
          type: 'cost',
          name: 'Birthday gift',
          amountCents: 7_500,
          date: '2027-01-28',
          cadence: 'once',
          category: 'GENERAL_MERCHANDISE',
          owner: 'p2',
          status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      },
    ],
  };
  const f = buildFacts(input);
  if (f.kind !== 'weekly') throw new Error('expected weekly');
  const sam = f.budgetMoves?.owners.find((o) => o.owner === 'p2');

  it("lists each owner's flexible lines with a limit, and nothing else", () => {
    expect(f.budgetMoves).toMatchObject({ month: '2027-01', daysLeftInMonth: 16 });
    expect(f.budgetMoves?.owners.map((o) => o.whose)).toEqual(['Alex', 'Sam', 'joint accounts']);
    // Medical is a set-aside and rent a bill: neither can give or take a move.
    expect(f.budgetMoves?.owners[0]?.lines.map((l) => l.categoryKey)).toEqual(['FOOD_AND_DRINK']);
    expect(f.budgetMoves?.owners[2]?.lines).toEqual([]);
    expect(sam?.lines.map((l) => l.category)).toEqual([
      'Entertainment',
      'Food & drink',
      'Shopping',
    ]);
  });

  it('gives the limit in force, what is spent and what is still to come in the line', () => {
    expect(sam?.lines.find((l) => l.categoryKey === 'ENTERTAINMENT')).toEqual({
      category: 'Entertainment',
      categoryKey: 'ENTERTAINMENT',
      limitCents: 5_000,
      spentCents: 0,
      leftCents: 5_000,
      repeatsBeforeMonthEnd: [{ merchant: 'Netflix', date: '2027-01-20', cents: 1_599 }],
      repeatsBeforeMonthEndCents: 1_599,
      plannedCosts: [],
      plannedCostsCents: 0,
      leftAfterThoseCents: 3_401,
    });
    // A cost planned on Plans in this line, this month, for this person.
    expect(sam?.lines.find((l) => l.categoryKey === 'GENERAL_MERCHANDISE')).toMatchObject({
      limitCents: 9_000,
      spentCents: 4_000,
      plannedCosts: [{ name: 'Birthday gift', date: '2027-01-28', cents: 7_500 }],
      leftAfterThoseCents: 9_000 - 4_000 - 7_500,
    });
  });

  it('says which moves the limits already include', () => {
    expect(f.budgetMoves?.alreadyMoved).toEqual([
      { owner: 'p2', whose: 'Sam', from: 'Shopping', to: 'Food & drink', cents: 6_000 },
    ]);
  });

  it('has no moves to weigh before December 2026', () => {
    const before = buildFacts(base);
    if (before.kind !== 'weekly') throw new Error('expected weekly');
    expect(before.budgetMoves).toBeNull();
  });

  it('gives the upload check what it needs to judge a move', () => {
    const moves = (cents: number) =>
      reportContentSchema.parse({
        kind: 'weekly',
        title: 'A week',
        headline: 'A quiet week.',
        summary: 'Nothing to add.',
        sections: [],
        steps: [],
        budgetMoves: [
          { owner: 'p2', from: 'GENERAL_MERCHANDISE', to: 'ENTERTAINMENT', cents, why: 'Room.' },
        ],
      });
    expect(budgetMoveProblems(moves(5_000), f)).toEqual([]);
    expect(budgetMoveProblems(moves(6_000), f)).toEqual([
      'The moves would leave Shopping with a limit of $30, below the $40 already spent.',
    ]);
  });
});
