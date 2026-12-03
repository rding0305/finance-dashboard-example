import { describe, expect, it } from 'vitest';
import {
  budgetMoveProblems,
  budgetRuleProblems,
  factNumbers,
  missingWorkingIds,
  reportContentSchema,
  unknownBudgetLines,
  unverifiedNumbers,
  type ReportContent,
} from './reports.js';

const report = (over: Partial<ReportContent> = {}): ReportContent =>
  reportContentSchema.parse({
    kind: 'weekly',
    title: 'Week of November 16',
    headline: 'Food spending ran $84 over pace.',
    summary: 'You spent $1,179 on food, against a $1,550 limit.',
    sections: [],
    steps: [{ id: 'cut-dining', text: 'Skip two takeout meals this week.' }],
    ...over,
  });

describe('factNumbers', () => {
  it('reads cents as dollars and shares as percents, anywhere in the facts', () => {
    const known = factNumbers({
      budget: { spentCents: 117900, limitCents: 155000 },
      savingsRate: 0.237,
      note: 'Paid 2,500 on Nov 3',
    });
    for (const n of [1179, 1550, 23.7, 24, 2500]) expect(known.has(n)).toBe(true);
  });

  it('reads coveredBy amounts, keyed by whose, as cents too', () => {
    const known = factNumbers({
      goals: [{ coveredBySavingsCents: 3_496_573, coveredBy: { Alex: 147_478, Sam: 3_349_095 } }],
    });
    for (const n of [34_965.73, 1_474.78, 33_490.95]) expect(known.has(n)).toBe(true);
  });
});

describe('unverifiedNumbers', () => {
  const facts = {
    period: { from: '2026-11-16', to: '2026-11-22' },
    pace: { overCents: 8400 },
    food: { spentCents: 117900, limitCents: 155000 },
  };

  it('accepts numbers that come from the facts, with rounding, and small counts', () => {
    expect(unverifiedNumbers(report(), facts)).toEqual([]);
  });

  it('lists numbers that appear nowhere in the facts', () => {
    const r = report({ summary: 'You spent $1,179 on food and $430 on gas, 37% more.' });
    expect(unverifiedNumbers(r, facts)).toEqual(['430', '37']);
  });
});

describe('workings', () => {
  const facts = {
    period: { from: '2026-10-01', to: '2026-10-31' },
    ledger: {
      transactions: [
        { id: 'flightAAAAAAAAAAAAAAA1', cents: -140_000, merchant: 'ITA Airways' },
        { id: 'hotelAAAAAAAAAAAAAAAA2', cents: -74_550, merchant: 'Hotel Roma' },
        {
          id: 'refundAAAAAAAAAAAAAAA3',
          cents: 4_550,
          merchant: 'Hotel Roma',
          description: 'POS 574',
        },
      ],
    },
  };
  const ids = ['flightAAAAAAAAAAAAAAA1', 'hotelAAAAAAAAAAAAAAAA2', 'refundAAAAAAAAAAAAAAA3'];

  it('accepts a total added up from listed charges, refunds netted off', () => {
    const r = report({
      title: 'October 2026',
      headline: 'The Italy trip came to $2,100.',
      summary: 'Flights were $1,400.',
      steps: [],
      workings: [{ label: 'The Italy trip', txnIds: ids }],
    });
    expect(unverifiedNumbers(r, facts)).toEqual([]);
    expect(missingWorkingIds(r, facts)).toEqual([]);
  });

  it('names charge ids that are not in the ledger, and never reads digits inside ids', () => {
    const r = report({ workings: [{ label: 'Trip', txnIds: ['missingAAAAAAAAAAAAAA9'] }] });
    expect(missingWorkingIds(r, facts)).toEqual(['missingAAAAAAAAAAAAAA9']);
    for (const n of [2, 3, 9, 574]) expect(factNumbers(facts).has(n)).toBe(false);
  });
});

describe('budget changes', () => {
  const facts = {
    period: { from: '2026-11-16', to: '2026-11-22' },
    pace: { overCents: 8400 },
    recurring: [{ merchant: 'Progressive', perMonthCents: 8_817 }],
    budgetPlanning: {
      startsIn: '2026-12',
      owners: [
        {
          owner: 'p2',
          whose: 'Sam',
          limitsTotalCents: 405_000,
          roomCents: 120_000,
          lines: [
            { category: 'Services', categoryKey: 'GENERAL_SERVICES', limitCents: 5_000 },
            { category: 'Shopping', categoryKey: 'GENERAL_MERCHANDISE', limitCents: 40_000 },
          ],
        },
      ],
    },
  };
  const change = (over: Partial<ReportContent['budgetChanges'][number]> = {}) => ({
    owner: 'p2' as const,
    category: 'GENERAL_SERVICES',
    limitCents: 15_000,
    why: 'Progressive alone is $88.17 a month.',
    ...over,
  });

  it("names a change whose line isn't in the facts' budget planning", () => {
    expect(unknownBudgetLines(report({ budgetChanges: [change()] }), facts)).toEqual([]);
    expect(
      unknownBudgetLines(
        report({ budgetChanges: [change({ owner: 'p1' }), change({ category: 'TRAVEL' })] }),
        facts,
      ),
    ).toEqual(['p1 GENERAL_SERVICES', 'p2 TRAVEL']);
    // A weekly bundle has no budget planning: any change is unknown.
    expect(unknownBudgetLines(report({ budgetChanges: [change()] }), { period: {} })).toEqual([
      'p2 GENERAL_SERVICES',
    ]);
  });

  it('refuses a report that changes the same line twice', () => {
    expect(
      reportContentSchema.safeParse({ ...report(), budgetChanges: [change(), change()] }).success,
    ).toBe(false);
  });

  it('knows the new limit, the change, the new total and the room it leaves', () => {
    const r = report({
      summary:
        "Raise Sam's Services to $150, $100 more, and lower Shopping to $350, $50 less: $50 more in all, $4,100 of limits, leaving $1,150.",
      budgetChanges: [change(), change({ category: 'GENERAL_MERCHANDISE', limitCents: 35_000 })],
    });
    expect(unverifiedNumbers(r, facts)).toEqual([]);
  });
});

describe('budget changes by kind', () => {
  // Take-home $9,000, target $3,000, loans $600, bills $2,400, set-asides $400: $2,600 flexible.
  const planning = (flexibleLimitsCents: number) => ({
    period: { from: '2026-12-01', to: '2026-12-31' },
    budgetPlanning: {
      startsIn: '2027-02',
      byKind: true,
      flexiblePlan: {
        month: '2027-02',
        regularTakeHomeCents: 900_000,
        savingTargetCents: 300_000,
        requiredLoanPaymentsCents: 60_000,
        billsExpectedCents: 240_000,
        setAsidesPerMonthCents: 40_000,
        flexibleTotalCents: 260_000,
        flexibleLimitsCents,
        unassignedCents: 260_000 - flexibleLimitsCents,
      },
      owners: [
        {
          owner: 'p1',
          whose: 'Alex',
          limitsTotalCents: 0,
          roomCents: 0,
          lines: [
            {
              category: 'Food & drink',
              categoryKey: 'FOOD_AND_DRINK',
              kind: 'flexible',
              limitCents: 80_000,
            },
            {
              category: 'Shopping',
              categoryKey: 'GENERAL_MERCHANDISE',
              kind: 'flexible',
              limitCents: 40_000,
            },
            {
              category: 'Medical',
              categoryKey: 'MEDICAL',
              kind: 'setAside',
              limitCents: 10_000,
              yearlyCents: 120_000,
            },
          ],
        },
        {
          owner: 'joint',
          whose: 'joint accounts',
          limitsTotalCents: 0,
          roomCents: 0,
          lines: [
            {
              category: 'Rent & utilities',
              categoryKey: 'RENT_AND_UTILITIES',
              kind: 'bills',
              limitCents: 240_000,
            },
          ],
        },
      ],
    },
  });
  const change = (
    category: string,
    amount: { limitCents: number } | { yearlyCents: number },
    owner: 'p1' | 'joint' = 'p1',
  ) => ({ owner, category, why: 'It fits how the line ran.', ...amount });
  const withChanges = (budgetChanges: unknown[], over: Record<string, unknown> = {}) =>
    reportContentSchema.parse({
      ...report({
        kind: 'monthly',
        title: 'December',
        headline: 'A quiet month.',
        summary: 'Nothing to add.',
      }),
      ...over,
      budgetChanges,
    });

  it("keeps a set-aside's yearly amount as a twelfth a month", () => {
    const r = withChanges([change('MEDICAL', { yearlyCents: 100_000 })]);
    expect(r.budgetChanges[0]).toMatchObject({ yearlyCents: 100_000, limitCents: 8_333 });
    // Saved and read back, it stays the same.
    expect(reportContentSchema.parse(r).budgetChanges[0]?.limitCents).toBe(8_333);
  });

  it('refuses a change with no amount, or a monthly amount that is not a twelfth of the yearly one', () => {
    const base = { ...report({ kind: 'monthly' }) };
    const bad = (c: Record<string, unknown>) =>
      reportContentSchema.safeParse({ ...base, budgetChanges: [c] }).success;
    expect(bad({ owner: 'p1', category: 'MEDICAL', why: 'x' })).toBe(false);
    expect(
      bad({ owner: 'p1', category: 'MEDICAL', yearlyCents: 120_000, limitCents: 12_000, why: 'x' }),
    ).toBe(false);
  });

  it('accepts flexible limits that fit inside the flexible total', () => {
    // $1,200 of limits, raised by $100: well inside $2,600.
    const r = withChanges([change('FOOD_AND_DRINK', { limitCents: 90_000 })]);
    expect(budgetRuleProblems(r, planning(120_000))).toEqual([]);
  });

  it('refuses flexible limits that end above the flexible total', () => {
    // $2,550 of limits, raised by $100: $2,650 against $2,600.
    const r = withChanges([change('FOOD_AND_DRINK', { limitCents: 90_000 })]);
    expect(budgetRuleProblems(r, planning(255_000))).toEqual([
      'After these changes the flexible limits add up to $2,650, $50 more than the flexible total of $2,600.',
    ]);
  });

  it('when the limits are already above the total, refuses a raise and accepts a cut', () => {
    const raise = withChanges([change('FOOD_AND_DRINK', { limitCents: 90_000 })]);
    expect(budgetRuleProblems(raise, planning(300_000))).toEqual([
      'The flexible limits are already above the flexible total, and these changes raise them by $100.',
    ]);
    // A cut that doesn't close the whole gap is still a step the right way.
    const cut = withChanges([change('FOOD_AND_DRINK', { limitCents: 70_000 })]);
    expect(budgetRuleProblems(cut, planning(300_000))).toEqual([]);
    // One line up and another down by more: the limits don't rise.
    const swap = withChanges([
      change('FOOD_AND_DRINK', { limitCents: 90_000 }),
      change('GENERAL_MERCHANDISE', { limitCents: 25_000 }),
    ]);
    expect(budgetRuleProblems(swap, planning(300_000))).toEqual([]);
  });

  it('takes a set-aside by the year only, and a flexible line or a bill by the month only', () => {
    const r = withChanges([
      change('MEDICAL', { limitCents: 12_000 }),
      change('FOOD_AND_DRINK', { yearlyCents: 960_000 }),
    ]);
    expect(budgetRuleProblems(r, planning(120_000)).slice(0, 2)).toEqual([
      'p1 Medical is a set-aside: give its yearly amount (yearlyCents).',
      "p1 Food & drink isn't a set-aside, so it takes a monthly amount (limitCents).",
    ]);
  });

  it('lowers the flexible total when a bill or a set-aside goes up, and wants the new total said', () => {
    // Rent $2,400 to $2,500 and Medical $1,200 to $1,800 a year ($50 more a month): $2,450 left.
    const changes = [
      change('RENT_AND_UTILITIES', { limitCents: 250_000 }, 'joint'),
      change('MEDICAL', { yearlyCents: 180_000 }),
    ];
    expect(budgetRuleProblems(withChanges(changes), planning(120_000))).toEqual([
      "These changes make the flexible total $2,450, and the report doesn't say so.",
    ]);
    const said = withChanges(changes, {
      summary:
        'Rent is expected at $2,500, $100 more, and Medical takes $1,800 a year, $600 more, or $150 a month. Bills come to $2,500 and set-asides to $450, which leaves a flexible total of $2,450 against $1,200 of limits: $1,250 not given to any line.',
    });
    expect(budgetRuleProblems(said, planning(120_000))).toEqual([]);
    // Every figure in that sentence is one the changes make true.
    expect(unverifiedNumbers(said, planning(120_000))).toEqual([]);
    // With the limits near the total, the same two changes push them above it.
    expect(budgetRuleProblems(said, planning(250_000))).toEqual([
      'After these changes the flexible limits add up to $2,500, $50 more than the flexible total of $2,450.',
    ]);
  });

  it('checks no flexible total when the facts have none', () => {
    const facts = planning(255_000);
    const without = { ...facts, budgetPlanning: { ...facts.budgetPlanning, flexiblePlan: null } };
    const r = withChanges([change('FOOD_AND_DRINK', { limitCents: 90_000 })]);
    expect(budgetRuleProblems(r, without)).toEqual([]);
  });
});

describe('budget moves', () => {
  const facts = {
    kind: 'weekly',
    period: { from: '2027-01-10', to: '2027-01-16' },
    budgetMoves: {
      month: '2027-01',
      owners: [
        {
          owner: 'p2',
          whose: 'Sam',
          lines: [
            {
              category: 'Food & drink',
              categoryKey: 'FOOD_AND_DRINK',
              limitCents: 20_000,
              spentCents: 16_000,
            },
            {
              category: 'Shopping',
              categoryKey: 'GENERAL_MERCHANDISE',
              limitCents: 15_000,
              spentCents: 4_000,
            },
            {
              category: 'Entertainment',
              categoryKey: 'ENTERTAINMENT',
              limitCents: 5_000,
              spentCents: 1_599,
            },
          ],
        },
        {
          owner: 'p1',
          whose: 'Alex',
          lines: [
            {
              category: 'Food & drink',
              categoryKey: 'FOOD_AND_DRINK',
              limitCents: 30_000,
              spentCents: 0,
            },
          ],
        },
      ],
    },
  };
  const move = (over: Record<string, unknown> = {}) => ({
    owner: 'p2',
    from: 'GENERAL_MERCHANDISE',
    to: 'FOOD_AND_DRINK',
    cents: 6_000,
    why: 'Shopping has room and nothing planned.',
    ...over,
  });
  const withMoves = (budgetMoves: unknown[], over: Record<string, unknown> = {}) =>
    reportContentSchema.parse({
      ...report({ title: 'A week', headline: 'A quiet week.', summary: 'Nothing to add.' }),
      ...over,
      budgetMoves,
    });

  it("accepts a move between two of one person's flexible lines, and knows what it leaves", () => {
    const r = withMoves([move()], {
      summary:
        'Move $60 from Shopping to Food & drink: Shopping goes to $90 with $50 left, and Food & drink to $260 with $100 left.',
    });
    expect(budgetMoveProblems(r, facts)).toEqual([]);
    expect(unverifiedNumbers(r, facts)).toEqual([]);
  });

  it('refuses a move that takes a line below what it has already spent', () => {
    // Shopping has $40 spent of $150: $120 out would leave a $30 limit.
    expect(budgetMoveProblems(withMoves([move({ cents: 12_000 })]), facts)).toEqual([
      'The moves would leave Shopping with a limit of $30, below the $40 already spent.',
    ]);
  });

  it('adds up every move on a line before judging it', () => {
    // $60 out and $60 in again leaves Shopping where it was.
    const r = withMoves([
      move({ cents: 12_000 }),
      move({ from: 'ENTERTAINMENT', to: 'GENERAL_MERCHANDISE', cents: 3_000 }),
    ]);
    expect(budgetMoveProblems(r, facts)).toEqual([]);
  });

  it("refuses a line that isn't that owner's flexible line: no moves between the two of you", () => {
    expect(budgetMoveProblems(withMoves([move({ owner: 'p1' })]), facts)).toEqual([
      "p1 GENERAL_MERCHANDISE isn't a flexible line with a limit in the report's data.",
    ]);
    expect(budgetMoveProblems(withMoves([move({ to: 'MEDICAL' })]), facts)).toEqual([
      "p2 MEDICAL isn't a flexible line with a limit in the report's data.",
    ]);
  });

  it('refuses moves in a monthly report, or without the facts for them', () => {
    const monthly = withMoves([move()], { kind: 'monthly' });
    expect(budgetMoveProblems(monthly, facts)).toHaveLength(1);
    expect(budgetMoveProblems(withMoves([move()]), { period: {} })).toHaveLength(1);
  });

  it('refuses a move from a line to itself, or the same move twice', () => {
    const bad = (budgetMoves: unknown[]) =>
      reportContentSchema.safeParse({ ...report(), budgetMoves }).success;
    expect(bad([move({ to: 'GENERAL_MERCHANDISE' })])).toBe(false);
    expect(bad([move(), move({ cents: 1_000 })])).toBe(false);
  });
});

describe('reportContentSchema', () => {
  it('refuses a malformed step id or an empty headline', () => {
    expect(() => report({ steps: [{ id: 'Bad Id!', text: 'x' }] })).toThrow();
    expect(() => report({ headline: '  ' })).toThrow();
  });
});
