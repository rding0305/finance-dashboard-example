import { describe, expect, it } from 'vitest';
import {
  countsAsSavings,
  expectedCosts,
  expectedIncome,
  fundFromSavings,
  monthsLeft,
  planInputSchema,
  planRecordSchema,
  promoBalance,
  promoPayoff,
  rankForSavings,
  type SavingsAccount,
  longDate,
  longMonth,
  type PlanRecord,
} from './plans.js';

const base = { name: 'x', status: 'active' as const, createdAt: '2026-11-01T00:00:00.000Z' };

describe('planRecordSchema', () => {
  it('accepts each kind of plan and refuses a nonsense one', () => {
    expect(
      planRecordSchema.safeParse({
        ...base,
        type: 'goal',
        kind: 'house',
        targetCents: 6_000_000,
        targetMonth: '2028-06',
      }).success,
    ).toBe(true);
    expect(
      planRecordSchema.safeParse({
        ...base,
        type: 'promo',
        balanceCents: 240_000,
        endDate: '2027-06-15',
      }).success,
    ).toBe(true);
    expect(
      planRecordSchema.safeParse({
        ...base,
        type: 'income',
        amountCents: 500_000,
        date: '2027-03-01',
        cadence: 'yearly',
      }).success,
    ).toBe(true);
    expect(planRecordSchema.safeParse({ ...base, type: 'goal', targetCents: -1 }).success).toBe(
      false,
    );
  });

  it('drops the old "saved so far" fields from goals saved before the savings pool', () => {
    const old = planRecordSchema.parse({
      ...base,
      type: 'goal',
      kind: 'house',
      targetCents: 6_000_000,
      savedCents: 1_000_000,
      savedAccountId: 'acctSAVINGSAAAAAAAAAAA',
    });
    expect(old).not.toHaveProperty('savedCents');
    expect(old).not.toHaveProperty('savedAccountId');
  });

  it('needs a card or a balance for a promotion', () => {
    const promo = { name: 'x', status: 'active', type: 'promo', endDate: '2027-06-15' };
    expect(planInputSchema.safeParse(promo).success).toBe(false);
    expect(
      planInputSchema.safeParse({ ...promo, accountId: 'acctCARDAAAAAAAAAAAAAA' }).success,
    ).toBe(true);
    expect(planInputSchema.safeParse({ ...promo, balanceCents: 240_000 }).success).toBe(true);
  });
});

describe('monthsLeft', () => {
  it('counts the monthly payments left before a date, at least 1', () => {
    expect(monthsLeft('2026-11-23', '2027-06-15')).toBe(7);
    expect(monthsLeft('2026-11-23', '2026-12-01')).toBe(1);
    expect(monthsLeft('2026-11-23', '2026-11-30')).toBe(1);
  });
});

const acct = (
  id: string,
  type: string,
  subtype: string | null,
  currentCents: number | null,
  user: SavingsAccount['user'] = {},
  closed = false,
): SavingsAccount => ({ id, plaid: { type, subtype, currentCents }, user, closed });

describe('countsAsSavings', () => {
  it('counts savings, money market and CD accounts unless you say otherwise', () => {
    expect(countsAsSavings(acct('a', 'depository', 'savings', 1))).toBe(true);
    expect(countsAsSavings(acct('a', 'depository', 'money market', 1))).toBe(true);
    expect(countsAsSavings(acct('a', 'depository', 'checking', 1))).toBe(false);
    expect(countsAsSavings(acct('a', 'depository', 'savings', 1, { savings: false }))).toBe(false);
    expect(countsAsSavings(acct('a', 'depository', 'checking', 1, { savings: true }))).toBe(true);
    expect(countsAsSavings(acct('a', 'investment', 'brokerage', 1, { savings: true }))).toBe(true);
  });

  it('never counts a card, a loan or a closed account', () => {
    expect(countsAsSavings(acct('a', 'credit', 'credit card', 1, { savings: true }))).toBe(false);
    expect(countsAsSavings(acct('a', 'loan', 'student', 1, { savings: true }))).toBe(false);
    expect(countsAsSavings(acct('a', 'depository', 'savings', 1, {}, true))).toBe(false);
  });
});

describe('promoBalance', () => {
  const card = acct('card', 'credit', 'credit card', 180_000);
  const cards = new Map([['card', card]]);
  it("uses the card's balance, unless part of it is typed", () => {
    expect(promoBalance({ accountId: 'card' }, cards)).toBe(180_000);
    expect(promoBalance({ accountId: 'card', balanceCents: 90_000 }, cards)).toBe(90_000);
    expect(promoBalance({ balanceCents: 90_000 }, cards)).toBe(90_000);
  });

  it('is unknown when the card is gone or closed, and never below 0 (a credit balance)', () => {
    expect(promoBalance({ accountId: 'gone' }, cards)).toBeNull();
    const closed = new Map([['card', { ...card, closed: true }]]);
    expect(promoBalance({ accountId: 'card' }, closed)).toBeNull();
    const credit = new Map([['card', acct('card', 'credit', 'credit card', -2_500)]]);
    expect(promoBalance({ accountId: 'card' }, credit)).toBe(0);
  });
});

describe('fundFromSavings', () => {
  const at = (n: number) => `2026-11-0${String(n)}T00:00:00.000Z`;
  const goal = (id: string, targetCents: number, targetMonth?: string, n = 1) => ({
    id,
    data: {
      ...base,
      name: id,
      createdAt: at(n),
      type: 'goal' as const,
      kind: 'other' as const,
      targetCents,
      ...(targetMonth ? { targetMonth } : {}),
    },
  });
  const promo = {
    id: 'card-payoff',
    data: {
      ...base,
      name: 'card-payoff',
      type: 'promo' as const,
      accountId: 'card',
      endDate: '2027-01-07',
    },
  };
  const accounts = [
    acct('ally', 'depository', 'savings', 2_000_000),
    acct('marcus', 'depository', 'savings', 1_000_000),
    acct('checking', 'depository', 'checking', 500_000),
    acct('card', 'credit', 'credit card', 400_000),
  ];

  it('with no ranking, fills the soonest deadline first and undated goals last', () => {
    const plan = fundFromSavings(
      [
        goal('emergency', 1_000_000, undefined, 1),
        goal('wedding', 2_000_000, '2027-10'),
        goal('honeymoon', 800_000, '2027-11'),
        promo,
      ],
      accounts,
      '2026-11-23',
    );
    expect(plan.poolCents).toBe(3_000_000);
    expect(plan.savingsAccounts).toBe(2);
    expect(
      plan.items.map((i) => [i.name, i.needCents, i.coveredCents, i.shortCents, i.perMonthCents]),
    ).toEqual([
      ['card-payoff', 400_000, 400_000, 0, 0],
      ['wedding', 2_000_000, 2_000_000, 0, 0],
      // 600,000 left of the pool; 200,000 short over 12 months.
      ['honeymoon', 800_000, 600_000, 200_000, 16_667],
      ['emergency', 1_000_000, 0, 1_000_000, null],
    ]);
    expect(plan.spareCents).toBe(0);
    expect(plan.perMonthCents).toBe(16_667);
  });

  it('leaves the rest spare, skips done plans, and lists promotions with no known balance', () => {
    const plan = fundFromSavings(
      [
        goal('trip', 500_000, '2027-06'),
        {
          ...goal('house', 9_000_000, '2030-01'),
          data: { ...goal('house', 1).data, status: 'done' as const },
        },
        { ...promo, id: 'lost', data: { ...promo.data, name: 'lost', accountId: 'gone' } },
      ],
      accounts,
      '2026-11-23',
    );
    expect(plan.items.map((i) => i.name)).toEqual(['trip']);
    expect(plan.spareCents).toBe(2_500_000);
    expect(plan.unknown).toEqual(['lost']);
  });

  it('fills in the ranked order, and says what later items are ranked above a short one', () => {
    const plan = fundFromSavings(
      [promo, goal('house', 2_800_000, '2028-06'), goal('trip', 500_000)],
      accounts,
      '2026-11-23',
      { joint: ['house', 'trip', 'card-payoff'] },
    );
    expect(plan.items.map((i) => [i.name, i.coveredCents, i.shortCents, i.laterAhead])).toEqual([
      ['house', 2_800_000, 0, {}],
      ['trip', 200_000, 300_000, {}],
      // Short with its 0% ending first: the house and the trip took the savings ahead of it.
      ['card-payoff', 0, 400_000, { joint: ['house', 'trip'] }],
    ]);
    expect(plan.perMonthCents).toBe(200_000);
  });

  it('never blames an emergency fund, which goes first on purpose', () => {
    const rainyDay = {
      id: 'rainy',
      data: { ...goal('rainy day', 2_800_000).data, kind: 'emergency' as const },
    };
    const plan = fundFromSavings([rainyDay, promo, goal('trip', 100_000)], accounts, '2026-11-23', {
      joint: ['rainy', 'trip', 'card-payoff'],
    });
    expect(plan.items.map((i) => [i.name, i.shortCents, i.laterAhead])).toEqual([
      ['rainy day', 0, {}],
      ['trip', 0, {}],
      ['card-payoff', 300_000, { joint: ['trip'] }],
    ]);
  });

  it('names only later items that took savings, never earlier deadlines', () => {
    const plan = fundFromSavings(
      [goal('wedding', 2_900_000, '2027-01'), goal('honeymoon', 500_000, '2027-03'), promo],
      accounts,
      '2026-11-23',
      { joint: ['wedding', 'honeymoon', 'card-payoff'] },
    );
    expect(plan.items.map((i) => [i.name, i.laterAhead])).toEqual([
      ['wedding', {}],
      // The honeymoon (March) took $1,000, so the card ending in January names it.
      ['honeymoon', {}],
      ['card-payoff', { joint: ['honeymoon'] }],
    ]);
  });
});

describe('fundFromSavings, split by whose savings', () => {
  const split = [
    acct('alex', 'depository', 'savings', 3_000_000, { owner: 'p1' }),
    acct('sam', 'depository', 'savings', 1_000_000, { owner: 'p2' }),
    acct('both', 'depository', 'savings', 500_000, { owner: 'joint' }),
    // Nobody's yet: counts as joint.
    acct('old', 'depository', 'savings', 100_000),
    acct('alexCard', 'credit', 'credit card', 400_000, { owner: 'p1' }),
  ];
  const at = '2026-11-01T00:00:00.000Z';
  const card = {
    id: 'card',
    data: {
      ...base,
      name: 'card',
      createdAt: at,
      type: 'promo' as const,
      accountId: 'alexCard',
      endDate: '2027-01-07',
    },
  };
  const house = (targetCents: number) => ({
    id: 'house',
    data: {
      ...base,
      name: 'house',
      createdAt: at,
      type: 'goal' as const,
      kind: 'house' as const,
      owner: 'joint' as const,
      targetCents,
      targetMonth: '2028-06',
    },
  });
  const trip = {
    id: 'trip',
    data: {
      ...base,
      name: 'trip',
      createdAt: at,
      type: 'goal' as const,
      kind: 'trip' as const,
      owner: 'p2' as const,
      targetCents: 200_000,
    },
  };
  const orders = { joint: ['house'], p1: ['card', 'house'], p2: ['trip', 'house'] };

  it("fills joint goals from joint savings first, then from each person's list", () => {
    const plan = fundFromSavings([card, house(5_000_000), trip], split, '2026-11-23', orders, true);
    // The card is Alex's (his card), so it's never in Sam's list.
    expect(plan.pools.p2.ranked.map((p) => p.id)).toEqual(['trip', 'house']);
    expect(plan.pools.p1.ranked.map((p) => p.id)).toEqual(['card', 'house']);
    expect(plan.pools.joint.ranked.map((p) => p.id)).toEqual(['house']);
    expect(plan.items.map((i) => [i.name, i.owner, i.byPool, i.shortCents])).toEqual([
      // $6,000 joint, then what's left of each person's savings after their own items.
      ['house', 'joint', { joint: 600_000, p1: 2_600_000, p2: 800_000 }, 1_000_000],
      ['card', 'p1', { joint: 0, p1: 400_000, p2: 0 }, 0],
      ['trip', 'p2', { joint: 0, p1: 0, p2: 200_000 }, 0],
    ]);
    expect(plan.pools.joint).toMatchObject({
      poolCents: 600_000,
      savingsAccounts: 2,
      spareCents: 0,
    });
    // The house's $10,000 short over 19 months is joint: no person's own monthly need.
    expect(plan.pools.p1.perMonthCents).toBe(0);
    expect(plan.pools.joint.perMonthCents).toBe(52_632);
    expect(plan.poolCents).toBe(4_600_000);
  });

  it('splits a joint goal both lists would cover in proportion to what each had left', () => {
    const plan = fundFromSavings([card, house(2_000_000), trip], split, '2026-11-23', orders, true);
    const home = plan.items.find((i) => i.id === 'house');
    // $14,000 left after joint savings; Alex had $26,000 left and Sam $8,000.
    expect(home?.byPool).toEqual({ joint: 600_000, p1: 1_070_588, p2: 329_412 });
    expect(home?.shortCents).toBe(0);
    expect(plan.pools.p1.spareCents).toBe(3_000_000 - 400_000 - 1_070_588);
    expect(plan.pools.p2.spareCents).toBe(1_000_000 - 200_000 - 329_412);
  });

  it("names what's ranked above a short item in that person's list", () => {
    const plan = fundFromSavings(
      [card, house(5_000_000), trip],
      split,
      '2026-11-23',
      { ...orders, p1: ['house', 'card'] },
      true,
    );
    expect(plan.items.find((i) => i.id === 'card')?.laterAhead).toEqual({ p1: ['house'] });
  });
});

describe('rankForSavings', () => {
  const goal = (id: string, extra: Record<string, unknown> = {}, n = 1) => ({
    id,
    data: {
      ...base,
      name: id,
      createdAt: `2026-11-0${String(n)}T00:00:00.000Z`,
      type: 'goal' as const,
      kind: 'other' as const,
      targetCents: 100,
      ...extra,
    } as PlanRecord,
  });
  const promo = (id: string, endDate: string) => ({
    id,
    data: { ...base, name: id, type: 'promo' as const, balanceCents: 100, endDate } as PlanRecord,
  });
  const names = (r: { id: string }[]) => r.map((p) => p.id);

  it('puts emergency funds first, then deadlines, then undated goals oldest first', () => {
    const plans = [
      goal('house', {}, 2),
      goal('car', {}, 1),
      goal('wedding', { targetMonth: '2027-10' }),
      promo('citi', '2027-03-01'),
      goal('rainy day', { kind: 'emergency' }, 3),
      {
        id: 'rent',
        data: {
          ...base,
          type: 'cost',
          amountCents: 1,
          date: '2027-01-01',
          cadence: 'once',
        } as PlanRecord,
      },
      goal('old', { status: 'done' }),
    ];
    expect(names(rankForSavings(plans, []))).toEqual([
      'rainy day',
      'citi',
      'wedding',
      'car',
      'house',
    ]);
  });

  it("keeps the household's order, and slots in what it doesn't list yet", () => {
    const plans = [
      goal('house', { targetMonth: '2028-06' }),
      promo('citi', '2027-03-01'),
      promo('wells', '2027-09-01'),
      goal('rainy day', { kind: 'emergency' }),
    ];
    // Ranked: the house above both cards. Wells is new: it goes before the first listed item
    // that comes after it by default (the house, June 2028).
    expect(names(rankForSavings(plans, ['citi', 'house', 'gone', 'citi']))).toEqual([
      'rainy day',
      'citi',
      'wells',
      'house',
    ]);
    expect(names(rankForSavings(plans, ['house', 'wells', 'citi', 'rainy day']))).toEqual([
      'house',
      'wells',
      'citi',
      'rainy day',
    ]);
  });
});

describe('promoPayoff', () => {
  it('splits the balance over the payments left, and warns from 60 days out', () => {
    expect(promoPayoff(240_000, '2027-06-15', '2026-11-23')).toEqual({
      daysLeft: 204,
      monthsLeft: 7,
      perMonthCents: 34_286,
      soon: false,
      ended: false,
    });
    expect(promoPayoff(240_000, '2027-06-15', '2027-04-20')).toMatchObject({
      daysLeft: 56,
      soon: true,
    });
    expect(promoPayoff(240_000, '2027-06-15', '2027-06-16')).toMatchObject({
      ended: true,
      soon: false,
    });
  });
});

describe('expectedCosts', () => {
  it('repeats every 3 or 6 months and leaves income out', () => {
    const plans = [
      { ...base, type: 'cost', amountCents: 50_000, date: '2026-12-10', cadence: 'quarterly' },
      { ...base, type: 'cost', amountCents: 90_000, date: '2027-02-01', cadence: 'semiannual' },
      { ...base, type: 'income', amountCents: 1, date: '2026-12-01', cadence: 'once' },
    ] as PlanRecord[];
    const next = expectedCosts(
      plans.map((data, i) => ({ id: `c${String(i)}`, data })),
      '2026-11-23',
    );
    expect(next.items.filter((x) => x.id === 'c0').map((x) => x.date)).toEqual([
      '2026-12-10',
      '2027-03-10',
      '2027-06-10',
      '2027-09-10',
    ]);
    expect(next.items.filter((x) => x.id === 'c1').map((x) => x.date)).toEqual([
      '2027-02-01',
      '2027-08-01',
    ]);
    expect(next.totalCents).toBe(4 * 50_000 + 2 * 90_000);
    expect(
      expectedIncome(
        plans.map((data, i) => ({ id: `c${String(i)}`, data })),
        '2026-11-23',
      ).items,
    ).toHaveLength(1);
  });

  it('accepts a cost with a category and refuses a bad cadence', () => {
    const cost = {
      ...base,
      type: 'cost',
      amountCents: 50_000,
      date: '2026-12-10',
      cadence: 'quarterly',
      category: 'MEDICAL',
    };
    expect(planRecordSchema.safeParse(cost).success).toBe(true);
    expect(planRecordSchema.safeParse({ ...cost, cadence: 'weekly' }).success).toBe(false);
  });
});

describe('expectedIncome', () => {
  it('lists what comes in over the next 12 months, repeating ones included', () => {
    const plans = [
      { ...base, type: 'income', amountCents: 500_000, date: '2027-03-01', cadence: 'yearly' },
      { ...base, type: 'income', amountCents: 40_000, date: '2026-12-05', cadence: 'monthly' },
      { ...base, type: 'income', amountCents: 9_999, date: '2026-10-01', cadence: 'once' },
      {
        ...base,
        status: 'cancelled',
        type: 'income',
        amountCents: 1,
        date: '2026-12-01',
        cadence: 'once',
      },
    ] as PlanRecord[];
    const next = expectedIncome(
      plans.map((data, i) => ({ id: `p${String(i)}`, data })),
      '2026-11-23',
    );
    expect(next.totalCents).toBe(500_000 + 12 * 40_000);
    expect(next.items[0]).toMatchObject({ id: 'p1', date: '2026-12-05', amountCents: 40_000 });
  });

  it('keeps a month-end payday on the last day of shorter months', () => {
    const next = expectedIncome(
      [
        {
          id: 'pay',
          data: { ...base, type: 'income', amountCents: 1, date: '2027-01-31', cadence: 'monthly' },
        },
      ],
      '2027-01-01',
    );
    expect(next.items.slice(0, 3).map((x) => x.date)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
    ]);
  });
});

describe('longDate and longMonth', () => {
  it('spell out dates the way the screen says them', () => {
    expect(longDate('2027-06-15')).toBe('June 15, 2027');
    expect(longMonth('2028-06')).toBe('June 2028');
  });
});
