/**
 * Dev-only mock API, for looking at the screens without the cloud: `MOCK_API=1 npx vite`.
 * Answers /api/* from sample data (signed in, one Sandbox-style bank, a month of transactions).
 * Never part of a build: vite.config.ts adds it only to the dev server, and only with MOCK_API=1.
 */
import type { Plugin } from 'vite';
import { householdLimits, withMoves, type BudgetMove } from '../src/lib/budget.js';

/** Moves made while the server runs, so making and undoing one can be tried in Review and Month. */
const movesMade: Record<'p1' | 'p2' | 'joint', BudgetMove[]> = { p1: [], p2: [], joint: [] };

function sample(now: Date, requested: string[] | null) {
  const month = now.toISOString().slice(0, 7);
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    .toISOString()
    .slice(0, 7);
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 7);
  const day = (d: number) => `${month}-${String(d).padStart(2, '0')}`;
  const bank = 'bankMOCKAAAAAAAAAAAAAA';
  const checking = 'acctCHECKINGMOCKAAAAAA';
  const card = 'acctCARDMOCKAAAAAAAAAA';
  let n = 0;
  const t = (date: string, cents: number, merchant: string, category: string, extra = {}) => ({
    id: `txnMOCK${String(++n).padStart(15, '0')}`,
    data: {
      itemId: bank,
      plaid: {
        accountId: cents > 0 ? checking : card,
        date,
        authorizedDate: null,
        name: merchant.toUpperCase(),
        merchant,
        cents,
        currency: 'USD',
        pending: false,
        category,
        categoryDetailed: null,
        ...extra,
      },
      user: {},
    },
  });
  const today = Math.min(now.getUTCDate(), 28);
  // Limits carry forward from the month they were set, as the server's do.
  const byOwner = {
    p1: { FOOD_AND_DRINK: 20_000, TRANSPORTATION: 20_000 },
    p2: { FOOD_AND_DRINK: 15_000, GENERAL_MERCHANDISE: 15_000, ENTERTAINMENT: 5_000 },
    joint: { FOOD_AND_DRINK: 25_000, RENT_AND_UTILITIES: 180_000, MEDICAL: 15_000 },
  };
  // The limits have stood for three months, so a set-aside has something in it.
  const limitsFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1))
    .toISOString()
    .slice(0, 7);
  // This month's limits include its moves; other months are the limits as set.
  const ownersIn = (m: string) =>
    m < limitsFrom
      ? { p1: {}, p2: {}, joint: {} }
      : m === month
        ? {
            p1: withMoves(byOwner.p1, movesMade.p1),
            p2: withMoves(byOwner.p2, movesMade.p2),
            joint: withMoves(byOwner.joint, movesMade.joint),
          }
        : byOwner;
  const anyMoves = movesMade.p1.length + movesMade.p2.length + movesMade.joint.length > 0;
  const asked = [...new Set([...(requested ?? []), prev, month])];
  return {
    sandbox: true,
    banks: [
      {
        id: bank,
        name: 'First Platypus Bank',
        status: 'ok',
        lastSyncAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
        newAccountsAvailable: false,
        accountCount: 2,
      },
    ],
    accounts: [
      {
        id: checking,
        itemId: bank,
        plaid: {
          name: 'Plaid Checking',
          officialName: null,
          mask: '0000',
          type: 'depository',
          subtype: 'checking',
          currentCents: 1_142_310,
          availableCents: 1_102_310,
          limitCents: null,
          currency: 'USD',
        },
        user: { hidden: false, owner: 'p1' },
        closed: false,
      },
      {
        id: card,
        itemId: bank,
        plaid: {
          name: 'Plaid Credit Card',
          officialName: null,
          mask: '3333',
          type: 'credit',
          subtype: 'credit card',
          currentCents: 41_088,
          availableCents: null,
          limitCents: 200_000,
          currency: 'USD',
        },
        user: { hidden: false, owner: 'p2' },
        closed: false,
      },
      {
        id: 'acctAPPLECARDMOCKAAAAA',
        itemId: 'manual',
        plaid: {
          name: 'Apple Card',
          officialName: null,
          mask: null,
          type: 'credit',
          subtype: 'credit card',
          currentCents: 64_210,
          availableCents: null,
          limitCents: null,
          currency: 'USD',
        },
        user: { hidden: false, owner: 'p2' },
        closed: false,
        manual: { updatedAt: '2026-11-20T12:00:00.000Z' },
      },
      {
        id: 'acctSAVINGSMOCKAAAAAAA',
        itemId: bank,
        plaid: {
          name: 'Plaid Saving',
          officialName: null,
          mask: '1111',
          type: 'depository',
          subtype: 'savings',
          currentCents: 1_800_000,
          availableCents: null,
          limitCents: null,
          currency: 'USD',
        },
        user: { hidden: false, owner: 'joint' },
        closed: false,
      },
      {
        id: 'acctSTUDENTLOANMOCKAAA',
        itemId: 'manual',
        plaid: {
          name: 'Student loan',
          officialName: null,
          mask: null,
          type: 'loan',
          subtype: 'student',
          currentCents: 1_850_000,
          availableCents: null,
          limitCents: null,
          currency: 'USD',
        },
        user: { hidden: false, owner: 'p1' },
        closed: false,
        manual: { updatedAt: '2026-11-20T12:00:00.000Z', aprBps: 550, minimumCents: 35_000 },
      },
    ],
    categories: [
      { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
      { key: 'GENERAL_MERCHANDISE', name: 'Shopping', kind: 'spending' },
      { key: 'RENT_AND_UTILITIES', name: 'Rent & utilities', kind: 'spending' },
      { key: 'TRANSPORTATION', name: 'Transportation', kind: 'spending' },
      { key: 'ENTERTAINMENT', name: 'Entertainment', kind: 'spending' },
      { key: 'MEDICAL', name: 'Medical', kind: 'spending' },
      { key: 'OTHER', name: 'Other', kind: 'spending' },
      { key: 'INCOME', name: 'Income', kind: 'income' },
      { key: 'TRANSFER_OUT', name: 'Transfers out', kind: 'transfer' },
      { key: 'LOAN_PAYMENTS', name: 'Loan payments', kind: 'transfer' },
    ],
    rules: [],
    months: requested ?? [prev, month],
    transactions: [
      t(day(1), 420_000, 'Payroll', 'INCOME'),
      ...(today >= 15 ? [t(day(15), 420_000, 'Payroll', 'INCOME')] : []),
      t(day(2), -180_000, 'Rent', 'RENT_AND_UTILITIES'),
      // Answered since the sample report asked about it (Review shows it as answered).
      ((row) => ({
        ...row,
        data: { ...row.data, user: { notes: 'Half of it was a birthday cake for the office.' } },
      }))(t(day(3), -12_840, 'Whole Foods', 'FOOD_AND_DRINK')),
      t(day(5), -4_215, 'Shell', 'TRANSPORTATION'),
      t(day(Math.max(6, today - 3)), -8_412, 'Whole Foods', 'FOOD_AND_DRINK'),
      t(day(Math.max(7, today - 2)), -6_300, 'Cinema', 'ENTERTAINMENT'),
      t(day(Math.max(8, today - 1)), -2_750, 'Corner Cafe', 'FOOD_AND_DRINK'),
      t(day(today), -15_999, 'Target', 'GENERAL_MERCHANDISE', { pending: true }),
      // A year of history for Insights: rent, a subscription and groceries every month.
      ...(requested ?? [])
        .filter((m) => m !== month)
        .flatMap((m, i) => [
          // Paid twice a month, so regular take-home is found (Month's saving target reads it).
          t(`${m}-01`, 420_000, 'Payroll', 'INCOME'),
          t(`${m}-15`, 420_000, 'Payroll', 'INCOME'),
          t(`${m}-02`, -180_000, 'Rent', 'RENT_AND_UTILITIES'),
          t(`${m}-15`, -1_599, 'Netflix', 'ENTERTAINMENT'),
          t(`${m}-09`, -(30_000 + ((i * 7_919) % 25_000)), 'Whole Foods', 'FOOD_AND_DRINK'),
          t(`${m}-20`, -(5_000 + ((i * 3_331) % 9_000)), 'Shell', 'TRANSPORTATION'),
          // A refill every third month: what a set-aside is for.
          ...(i % 3 === 0 ? [t(`${m}-11`, -38_000, 'Pharmacy', 'MEDICAL')] : []),
          // Autopay of the card's minimum, a little lower each month.
          t(`${m}-18`, 4_500 - i * 50, 'Card payment', 'LOAN_PAYMENTS', {
            accountId: card,
            categoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
          }),
        ]),
      t(day(Math.min(15, today)), -1_599, 'Netflix', 'ENTERTAINMENT'),
    ],
    // Alex's, Sam's and joint limits; budgets below is their sum.
    budgetsByOwner: Object.fromEntries(asked.map((m) => [m, ownersIn(m)])),
    budgets: Object.fromEntries(asked.map((m) => [m, householdLimits(ownersIn(m), true)])),
    budgetMoves: anyMoves ? { [month]: movesMade } : {},
    unusualThresholdCents: 20_000,
    // Month (Combined) works what's left for flexible spending back from this.
    savingTargetCents: 300_000,
    lastBackupAt: null,
    people: { p1: 'Alex', p2: 'Sam' },
    savingsOrders: { joint: [], p1: [], p2: [] },
    reports: [
      {
        id: 'reportSAMPLEAAAAAAAAAA',
        data: {
          content: {
            kind: 'weekly',
            title: 'Week of November 17',
            headline: 'A quiet week, with eating out running ahead of the plan.',
            summary:
              'You spent $412 across 14 charges. Eating out was most of it, mostly Sam on weeknights.',
            sections: [
              {
                heading: 'Eating out',
                status: 'act',
                paragraphs: [
                  'Eating out came to $186 this week, against a weekly average of $120 before it.',
                  'Sam has $40 left of the November food budget with a week to go.',
                ],
              },
              {
                heading: 'Bills and subscriptions',
                status: 'good',
                paragraphs: ['Netflix renewed at the usual $15.99. Nothing new started.'],
              },
              {
                heading: 'Coming up',
                status: 'watch',
                paragraphs: ['The card promotion ends in 45 days with $2,400 still on it.'],
              },
            ],
            steps: [
              {
                id: 'cook-twice',
                text: 'Cook at home two more weeknights next week.',
                why: 'That would bring eating out back to its usual level.',
              },
              { id: 'promo-payoff', text: 'Set up the $1,200 promo payment for December.' },
            ],
            explanations: [
              {
                title: 'Late nights at work',
                likelihood: 'plausible',
                evidence: 'Most charges were after 8 pm on weekdays.',
                against: 'Nothing in the Log mentions work.',
                check: 'Add a Log note if it was work, and see if next week drops back.',
              },
            ],
            questions: ['Should eating out get its own budget line?'],
            sinceLast: [
              { item: 'Cancel the unused gym plan', status: 'done', note: 'No charge this week.' },
            ],
            gaps: ['Cash and Venmo spending are not in the data.'],
            askAbout: [
              {
                txnId: 'txnMOCK000000000000007',
                question:
                  'Corner Cafe is new this month. Was it a one-off, or somewhere you go now?',
                wants: 'note',
              },
              {
                txnId: 'txnMOCK000000000000003',
                question:
                  'This Whole Foods charge was twice the usual. Was some of it not groceries?',
                wants: 'either',
              },
            ],
            workings: [],
            budgetMoves: [
              {
                owner: 'p1',
                from: 'TRANSPORTATION',
                to: 'FOOD_AND_DRINK',
                cents: 6_000,
                why: 'Transportation has spent little this month and has nothing planned in it. Food & drink is running ahead of an even pace.',
              },
            ],
          },
          period: { from: '2026-11-17', to: '2026-11-23' },
          asOf: '2026-11-23',
          budgetMonth: month,
          unverified: [],
          decisions: { 'cook-twice': 'done', 'promo-payoff': 'notnow' },
          reasons: { 'promo-payoff': 'We pay it all just before the offer ends.' },
          asked: {
            txnMOCK000000000000007: {
              date: day(Math.max(8, today - 1)),
              merchant: 'Corner Cafe',
              cents: -2_750,
              account: 'Plaid Credit Card ending 3333',
              notes: null,
              category: null,
              split: false,
            },
            txnMOCK000000000000003: {
              date: day(3),
              merchant: 'Whole Foods',
              cents: -12_840,
              account: 'Plaid Credit Card ending 3333',
              notes: null,
              category: null,
              split: false,
            },
          },
          createdAt: '2026-11-23T12:00:00.000Z',
        },
      },
      {
        id: 'reportSAMPLEMONTHLYAAA',
        data: {
          content: {
            kind: 'monthly',
            title: 'October 2026',
            headline: 'A steady month, with two budget lines set below how you actually spend.',
            summary:
              'You spent $2,310 in October, close to the 3 months before. Sam ran over Food & drink in 5 of the last 6 months, and Alex has room left for the house goal.',
            sections: [
              {
                heading: 'Budgets',
                status: 'watch',
                paragraphs: [
                  "Sam's Food & drink limit of $150 was over in 5 of the last 6 months; a typical month was $210. The suggested changes below fit it to that and still leave room for the house goal.",
                ],
              },
            ],
            steps: [],
            explanations: [],
            questions: [],
            sinceLast: [],
            gaps: [],
            askAbout: [],
            workings: [],
            budgetChanges: [
              {
                owner: 'p2',
                category: 'FOOD_AND_DRINK',
                limitCents: 21_000,
                why: 'A typical month was $210 and it was over $150 in 5 of the last 6. This still leaves $340 a month for the house goal.',
              },
              {
                owner: 'p2',
                category: 'GENERAL_MERCHANDISE',
                limitCents: 9_000,
                why: 'Shopping ran $60 to $90 a month, never near $150. Lowering it pays for most of the Food & drink change.',
              },
              {
                owner: 'p1',
                category: 'TRANSPORTATION',
                limitCents: 20_000,
                why: 'Already right: gas ran $50 to $140, under $200 every month.',
              },
              {
                owner: 'joint',
                category: 'MEDICAL',
                limitCents: 10_000,
                yearlyCents: 120_000,
                why: 'The pharmacy ran $380 every third month. $1,200 a year covers that and frees $50 a month.',
              },
              {
                owner: 'joint',
                category: 'RENT_AND_UTILITIES',
                limitCents: 185_000,
                why: 'Rent goes to $1,850 in the new lease, $50 more, which the Medical change pays for.',
              },
            ],
          },
          period: { from: '2026-10-01', to: '2026-10-31' },
          asOf: '2026-11-23',
          budgetMonth: month,
          unverified: [],
          decisions: {},
          reasons: {},
          asked: {},
          createdAt: '2026-11-23T12:00:00.000Z',
        },
      },
    ],
    log: [
      {
        id: 'logHOUSEHOLDAAAAAAAAAA',
        data: {
          type: 'household',
          date: `${month}-01`,
          text: "We pay every card's statement balance in full on its due date.",
          createdAt: '2026-11-01T12:00:00.000Z',
        },
      },
      {
        id: 'logRAISEAAAAAAAAAAAAAA',
        data: {
          type: 'income',
          date: `${month}-02`,
          text: 'Raise at work: base pay up 5%, starting this month.',
          amountCents: 600_000,
          owner: 'p1',
          createdAt: '2026-11-02T12:00:00.000Z',
        },
      },
    ],
    plans: [
      {
        id: 'planHOUSEAAAAAAAAAAAAA',
        data: {
          type: 'goal',
          kind: 'house',
          name: 'House down payment',
          targetCents: 6_000_000,
          targetMonth: '2028-09',
          owner: 'joint',
          status: 'active',
          createdAt: '2026-11-01T00:00:00.000Z',
        },
      },
      {
        id: 'planWEDDINGAAAAAAAAAAA',
        data: {
          type: 'goal',
          kind: 'wedding',
          name: 'Wedding',
          targetCents: 3_000_000,
          aim: 'summer 2028',
          status: 'active',
          createdAt: '2026-11-02T00:00:00.000Z',
        },
      },
      {
        id: 'planPROMOAAAAAAAAAAAAA',
        data: {
          type: 'promo',
          name: 'Card 0% APR',
          accountId: card,
          endDate: `${next}-20`,
          minimumCents: 3_500,
          owner: 'p2',
          status: 'active',
          createdAt: '2026-11-03T00:00:00.000Z',
        },
      },
      {
        id: 'planBONUSAAAAAAAAAAAAA',
        data: {
          type: 'income',
          name: 'Year-end bonus',
          amountCents: 500_000,
          date: `${next}-15`,
          cadence: 'once',
          owner: 'p1',
          status: 'active',
          createdAt: '2026-11-04T00:00:00.000Z',
        },
      },
    ],
    ...sampleWatchlist(now),
  };
}

/**
 * Made-up watched stocks for the Watchlist and its score: eight ranked companies, two banks
 * (never ranked) and one whose SEC data stops early (no score). AAAA and FFFF are held, and the
 * two month-ends before this one are saved with today's figures. FFFF was first bought 13 months
 * ago, so its yearly review falls this month: near the bottom, it shows Review.
 */
function sampleWatchlist(now: Date) {
  const asOf = now.toISOString().slice(0, 10);
  const priorMonth = (month: string) => {
    const d = new Date(`${month}-15T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return d.toISOString().slice(0, 7);
  };
  const stocks: [string, number, number[], (number | null)[], string | null][] = [
    // ticker, SIC, [12-1 return, vol, drawdown], [E/P, B/M, FCF/EV, GP/A, asset growth], stale
    ['AAAA', 3674, [4200, 4100, -2300], [280, 900, 210, 4100, 2200], null],
    ['BBBB', 3674, [1800, 3300, -1900], [420, 1500, 380, 3300, 900], null],
    ['CCCC', 7372, [900, 2400, -1200], [350, 1200, 450, 5200, 600], null],
    ['DDDD', 7372, [-600, 2900, -2800], [610, 2600, 720, 2900, 300], null],
    ['EEEE', 3571, [2500, 2600, -1500], [330, 400, 360, 3800, 400], null],
    ['FFFF', 3674, [300, 5200, -4100], [120, 700, -150, 2100, 4600], null],
    ['GGGG', 6021, [1500, 2200, -1400], [910, 9800, null, null, 500], null],
    ['HHHH', 6021, [700, 2500, -1800], [760, 11200, null, null, 300], null],
    ['IIII', 4931, [1100, 1600, -900], [null, null, null, null, null], '2026-03-31'],
    ['JJJJ', 3728, [1300, 2100, -1300], [480, 1900, 520, 2400, -3400], null],
  ];
  // Design M's four figures for each, made up from the older ones so the list has a spread:
  // cash profitability, cash value, net payout yield, residual momentum. None without filings.
  const designM = (i: number) => {
    const row = stocks[i];
    if (!row) return undefined;
    const [, , history, filings, stale] = row;
    if (stale) return undefined;
    const mom = history[0] ?? 0;
    const ey = filings[0] ?? 0;
    const fcf = filings[2] ?? null;
    const gp = filings[3] ?? null;
    return {
      asOf,
      cashProfitability: gp === null ? 0.02 : gp / 10_000,
      cashValue: fcf === null ? ey / 10_000 : fcf / 10_000,
      netPayoutYield: ey / 20_000,
      residualMomentum: Math.round((mom / 2_000) * 100) / 100,
      momentumMonth: priorMonth(asOf.slice(0, 7)),
      momentumEstimatedMonths: 2,
    };
  };
  const figures = stocks.map(([ticker, sic, [mom, vol, dd], [ey, bm, fcf, gp, ag], stale], i) => ({
    ticker,
    sic,
    asOf,
    ...(designM(i) ? { designM: designM(i) } : {}),
    history: { prior11m: mom ?? null, vol1y: vol ?? null, maxDrawdown1y: dd ?? null },
    fundamentals: {
      asOf: stale ? null : '2026-09-30',
      latestBalance: stale ?? '2026-09-30',
      earningsYield: ey ?? null,
      bookToMarket: bm ?? null,
      fcfYield: fcf ?? null,
      grossProfitability: gp ?? null,
      assetGrowth: ag ?? null,
    },
  }));
  const month = asOf.slice(0, 7);
  const monthsBack = (n: number) => {
    const d = new Date(`${month}-15T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - n);
    return d.toISOString().slice(0, 7);
  };
  const lot = (
    ticker: string,
    date = '2026-03-31',
    account?: 'roth',
    more: {
      costCents?: number;
      sales?: { date: string; sharesE4: number; proceedsCents: number }[];
    } = {},
  ) => ({
    id: `lot${ticker}AAAAAAAAAAAAAAA`,
    data: {
      ticker,
      owner: 'p1',
      date,
      sharesE4: 100_000,
      costCents: more.costCents ?? 900_000,
      aspp: false,
      ...(account ? { account } : {}),
      sales: more.sales ?? [],
      createdAt: '2026-04-01T00:00:00.000Z',
    },
  });
  // The Roth IRA lots, for Shares > Record: one held, one partly sold, one bought today (so it
  // waits for its day's close). Each day is marked on its stock's quote and on VOO's.
  const rothDays = {
    cccc: `${monthsBack(1)}-03`,
    eeee: `${monthsBack(5)}-10`,
    eeeeSold: `${monthsBack(2)}-20`,
  };
  const since: Record<string, Record<string, { total: number; price: number }>> = {
    CCCC: { [rothDays.cccc]: { total: 1.062, price: 1.058 } },
    EEEE: {
      [rothDays.eeee]: { total: 1.214, price: 1.196 },
      [rothDays.eeeeSold]: { total: 1.048, price: 1.044 },
    },
    VOO: {
      [rothDays.cccc]: { total: 1.021, price: 1.019 },
      [rothDays.eeee]: { total: 1.094, price: 1.088 },
      [rothDays.eeeeSold]: { total: 1.037, price: 1.034 },
    },
  };
  const sample = {
    // One taxable lot waiting to turn long-term, one long-term, and three in a Roth IRA.
    lots: [
      lot('AAAA'),
      lot('FFFF', `${monthsBack(13)}-15`),
      lot('CCCC', rothDays.cccc, 'roth', { costCents: 104_000 }),
      lot('EEEE', rothDays.eeee, 'roth', {
        costCents: 92_000,
        sales: [{ date: rothDays.eeeeSold, sharesE4: 40_000, proceedsCents: 42_100 }],
      }),
      lot('JJJJ', asOf, 'roth', { costCents: 110_500 }),
    ],
    snapshots: [2, 1].map((n) => ({
      month: monthsBack(n),
      takenAt: `${monthsBack(n - 1)}-01T08:00:30.000Z`,
      // The latest month-end as it looks a night or two in: two stocks still at an earlier close.
      stocks: figures.map((f, i) => ({
        ...f,
        asOf: `${monthsBack(n)}-${n === 1 && i < 2 ? '25' : '28'}`,
      })),
    })),
    watchlist: stocks.map(([ticker]) => ({
      id: `watch${ticker}AAAAAAAAAAAAA`,
      data: {
        ticker,
        addedOn: '2026-11-01',
        addedCloseCents: 10_000,
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    })),
    quotes: stocks.map(([ticker, sic, [mom, vol, dd], [ey, bm, fcf, gp, ag], stale]) => ({
      ticker,
      name: `${ticker} Sample Co`,
      sic,
      ...(since[ticker] ? { since: since[ticker] } : {}),
      fetchedAt: now.toISOString(),
      asOf,
      closeCents: 11_000,
      yearLowCents: 8_000,
      yearHighCents: 12_500,
      returnBps: { y1: 1200, y3: 3000, y5: null },
      dividend12mCents: 120,
      pe: { now: 2200, avg5y: 2500, note: null },
      history: { prior11m: mom ?? null, vol1y: vol ?? null, maxDrawdown1y: dd ?? null },
      fundamentals: {
        asOf: stale ? null : '2026-09-30',
        latestBalance: stale ?? '2026-09-30',
        earningsYield: ey ?? null,
        bookToMarket: bm ?? null,
        fcfYield: fcf ?? null,
        grossProfitability: gp ?? null,
        assetGrowth: ag ?? null,
      },
      // Design M's figures on every stock that has filings; AAAA also carries the workings, to
      // see the stock page's section. The newest two months of market factors are estimated.
      ...(ticker === 'AAAA'
        ? {
            designM: {
              ...(designM(0) ?? { asOf }),
              asOf,
              cashProfitability: 0.264,
              cashValue: 0.33,
              netPayoutYield: 0.063462,
              residualMomentum: 0.84,
              momentumMonth: monthsBack(1),
              momentumEstimatedMonths: 2,
              workings: {
                profit: {
                  source: 'operating income' as const,
                  balanceDate: '2026-09-30',
                  operatingIncome: 1_080_000_000,
                  rnd: 220_000_000,
                  receivablesChange: 60_000_000,
                  inventoryChange: -10_000_000,
                  payablesChange: 40_000_000,
                  deferredRevenueChange: 30_000_000,
                  cashProfit: 1_320_000_000,
                  assets: 5_000_000_000,
                },
                marketValue: 4_000_000_000,
                close: 110,
                dividends12m: 2.75,
                shareChange: -0.038462,
                momentum: { sum: 0.0504, spread: 0.06 },
              },
            },
          }
        : designM(stocks.findIndex(([t]) => t === ticker))
          ? {
              designM: {
                ...designM(stocks.findIndex(([t]) => t === ticker)),
                workings: {},
              },
            }
          : {}),
    })),
  };
  // The benchmark's own quote: a fund, so no filings and no score.
  const benchmark = {
    ticker: 'VOO',
    name: 'Vanguard S&P 500 ETF',
    sic: null,
    since: since['VOO'],
    fetchedAt: now.toISOString(),
    asOf,
    closeCents: 67_600,
    yearLowCents: 52_000,
    yearHighCents: 68_900,
    returnBps: { y1: 1400, y3: 5200, y5: 9800 },
    dividend12mCents: 745,
    pe: { now: null, avg5y: null, note: 'no-filings' as const },
    history: { prior11m: 1300, vol1y: 1500, maxDrawdown1y: -900 },
    fundamentals: {
      asOf: null,
      latestBalance: null,
      earningsYield: null,
      bookToMarket: null,
      fcfYield: null,
      grossProfitability: null,
      assetGrowth: null,
    },
  };
  // The record on paper, as the server would send it 14 months in (made-up figures).
  const names = ['AAAA', 'BBBB', 'CCCC', 'DDDD', 'EEEE', 'JJJJ'];
  const holding = (ticker: string, i: number, bought: string) => ({
    ticker,
    sector: i % 2 === 0 ? 'Technology' : 'Industrials',
    bought,
    shareBps: i === 0 ? 2100 : 1580,
    growth: 1.31 - i * 0.07,
  });
  const paperRecord = {
    start: monthsBack(15),
    through: monthsBack(1),
    months: 14,
    settling: null,
    benchmark: { growth: 1.118, afterTax: 1.098 },
    designM: {
      growth: 1.164,
      afterTax: 1.131,
      holdings: names.map((t, i) => holding(t, i, i === 5 ? monthsBack(3) : monthsBack(15))),
      cashBps: 0,
      reviews: [
        { month: monthsBack(15), soldBps: 0, sold: [], bought: names.slice(0, 5) },
        {
          month: monthsBack(3),
          soldBps: 1320,
          sold: [{ ticker: 'FFFF', why: 'out of the top half' }],
          bought: ['JJJJ'],
        },
      ],
      asCash: [],
    },
    plan: {
      deposits: 15,
      value: 16.42,
      benchmark: 16.08,
      holdings: names.map((t, i) => holding(t, i, monthsBack(15 - i))),
      cashBps: 0,
      soldLast12Bps: 610,
    },
    ic: {
      quarters: [
        { month: monthsBack(12), ic: 0.061, stocks: 7 },
        { month: monthsBack(9), ic: -0.024, stocks: 7 },
        { month: monthsBack(6), ic: 0.048, stocks: 7 },
      ],
      average: 0.028333,
    },
    stop: { applies: false, gapPoints: 4.6, turnoverBps: 1320, broken: [] },
  };
  return { ...sample, quotes: [...sample.quotes, benchmark], paperRecord };
}

export function devMockApi(): Plugin {
  return {
    name: 'dev-mock-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/api/')) {
          next();
          return;
        }
        const send = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(body));
        };
        if (url.startsWith('/api/auth/session')) send(200, { authenticated: true });
        else if (url.startsWith('/api/edit/budget-move')) {
          // Kept in memory only: enough to try a move and its undo.
          let text = '';
          req.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8');
          });
          req.on('end', () => {
            const body = JSON.parse(text) as {
              owner?: 'p1' | 'p2';
              add?: BudgetMove;
              remove?: string;
            };
            const list = movesMade[body.owner ?? 'joint'];
            const key = body.add?.key ?? body.remove;
            list.splice(0, list.length, ...list.filter((m) => m.key !== key));
            if (body.add) list.push(body.add);
            send(200, { ok: true });
          });
        } else if (url.startsWith('/api/data')) {
          const months = new URL(url, 'http://localhost').searchParams.get('months');
          // MOCK_NOW=2027-01-16 gives the sample data as of that day (to look at a later month).
          const asOf = process.env['MOCK_NOW'];
          send(
            200,
            sample(asOf ? new Date(asOf) : new Date(), months ? months.split(',').sort() : null),
          );
        } else if (url.startsWith('/api/download/')) {
          const kind = url.includes('backup')
            ? 'backup'
            : url.includes('report-facts')
              ? 'report-data'
              : 'export';
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.setHeader(
            'content-disposition',
            `attachment; filename="household-finance-${kind}-sample.${kind === 'backup' ? 'jsonl' : 'json'}"`,
          );
          res.end(JSON.stringify({ sample: kind }));
        } else if (url.startsWith('/api/sync'))
          send(200, { ok: true, changed: 0, needsReconnect: 0, failed: 0 });
        else send(200, { ok: true });
      });
    },
  };
}
