import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import { csvCell, transactionsCsv, watchlistCsv } from './csv.js';
import type { QuoteSummary } from './shares.js';

describe('csvCell', () => {
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });

  it('defuses text a spreadsheet would run as a formula', () => {
    for (const evil of ['=HYPERLINK("x")', '+1', '-2+3', '@SUM(A1)', '\tx', '\rx']) {
      expect(csvCell(evil).replace(/^"/, '')).toMatch(/^'/);
    }
  });

  it('writes numbers as plain numbers, negative ones included', () => {
    expect(csvCell(-12.34)).toBe('-12.34');
  });
});

describe('transactionsCsv', () => {
  const cats = categoryIndex(DEFAULT_CATEGORIES);
  const accounts = [
    {
      id: 'acct1',
      plaid: { name: 'Checking', mask: '0000' },
      user: { hidden: false, owner: 'p2' as const },
    },
  ];
  const txn = (
    id: string,
    date: string,
    cents: number,
    user: Record<string, unknown> = {},
    merchant: string | null = 'Whole Foods',
  ) => ({
    id,
    data: {
      itemId: 'bank',
      user,
      plaid: {
        accountId: 'acct1',
        date,
        authorizedDate: null,
        name: 'WHOLEFDS #123',
        merchant,
        cents,
        currency: 'USD',
        pending: false,
        category: 'FOOD_AND_DRINK',
        categoryDetailed: null,
      },
    },
  });

  it('writes one row per transaction (one per part of a split), oldest first, in the period only', () => {
    const csv = transactionsCsv({
      txns: [
        txn('b', '2026-11-20', -8412, { notes: 'weekly shop, with "extras"' }),
        txn('a', '2026-11-02', -10000, {
          split: [
            { category: 'FOOD_AND_DRINK', cents: -6000 },
            { category: 'GENERAL_MERCHANDISE', cents: -4000 },
          ],
        }),
        txn('c', '2026-10-31', -1, {}),
        txn('d', '2026-11-03', 250000, {}, '=cmd'),
      ],
      accounts,
      categories: cats,
      people: { p1: 'Alex', p2: 'Sam' },
      months: ['2026-11'],
    });
    expect(csv.split('\r\n')).toEqual([
      'Date,Description,Account,Whose,Category,Amount,Pending,Notes',
      '2026-11-02,Whole Foods,Checking ending 0000,Sam,Food & drink,-60,no,',
      '2026-11-02,Whole Foods,Checking ending 0000,Sam,Shopping,-40,no,',
      "2026-11-03,'=cmd,Checking ending 0000,Sam,Food & drink,2500,no,",
      '2026-11-20,Whole Foods,Checking ending 0000,Sam,Food & drink,-84.12,no,"weekly shop, with ""extras"""',
      '',
    ]);
  });
});

describe('watchlistCsv', () => {
  const nvda: QuoteSummary = {
    ticker: 'NVDA',
    name: '=NVIDIA, Corp',
    sic: 3674,
    fetchedAt: '2026-11-23T08:00:00.000Z',
    asOf: '2026-11-21',
    closeCents: 14_000,
    yearLowCents: 15_000,
    yearHighCents: 22_000,
    returnBps: { y1: 1234, y3: -500, y5: null },
    dividend12mCents: 70,
    pe: { now: 2450, avg5y: 3010, note: null },
    history: { prior11m: 1520, vol1y: 2875, maxDrawdown1y: -1834 },
    fundamentals: {
      asOf: '2026-09-30',
      latestBalance: '2026-09-30',
      earningsYield: 345,
      bookToMarket: 3512,
      fcfYield: -120,
      grossProfitability: 2850,
      assetGrowth: 910,
    },
  };
  const watch = (ticker: string, addedCloseCents: number | null, notFound?: true) => ({
    data: {
      ticker,
      addedOn: '2026-11-01',
      addedCloseCents,
      createdAt: '2026-11-01T00:00:00.000Z',
      ...(notFound ? { notFound } : {}),
    },
  });

  it('writes the numbers shown, in plain units, with the reason where one is missing', () => {
    const csv = watchlistCsv(
      [watch('NVDA', 12_500), watch('BNKA', null), watch('ZZZZ', null, true)],
      new Map([
        [
          'NVDA',
          {
            ...nvda,
            // Design M's figures: ratios written as percents, residual momentum as it is.
            designM: {
              asOf: '2026-11-21',
              cashProfitability: 0.264,
              cashValue: 0.33,
              netPayoutYield: 0.063462,
              residualMomentum: -1.4281,
              momentumMonth: '2026-10',
              momentumEstimatedMonths: 2,
              workings: {},
            },
          },
        ],
        [
          'BNKA',
          {
            ...nvda,
            ticker: 'BNKA',
            name: 'Northwind Bank',
            sic: 6021,
            pe: { now: null, avg5y: null, note: 'losses' as const },
          },
        ],
      ]),
    );
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'Ticker,Name,Sector,SEC industry code,Prices as of,Close,52-week low,52-week high,Total return 1 year (%),Total return 3 years (%),Total return 5 years (%),Dividends last 12 months (per share),Dividend yield (%),Price-to-earnings now,Price-to-earnings 5-year average,Return 12 to 1 months ago (%),Volatility 1 year (%),Max drawdown 1 year (%),Earnings yield (%),Book-to-market,FCF yield on EV (%),Gross profitability (%),Asset growth 1 year (%),Filings period end,Cash profitability (%),Cash value (%),Net payout yield (%),Residual momentum,Factor score,Factor rank,Added on,Change since added (%),Note',
    );
    // The name starts with "=": written so a spreadsheet won't run it as a formula.
    expect(lines[1]).toBe(
      `NVDA,"'=NVIDIA, Corp",Technology,3674,2026-11-21,140,150,220,12.34,-5,,0.7,0.5,24.5,30.1,15.2,28.75,-18.34,3.45,0.3512,-1.2,28.5,9.1,2026-09-30,26.4,33,6.3462,-1.4281,,,2026-11-01,12,`,
    );
    expect(lines[2]).toBe(
      'BNKA,Northwind Bank,Financials,6021,2026-11-21,140,150,220,12.34,-5,,0.7,0.5,,,15.2,28.75,-18.34,3.45,0.3512,-1.2,28.5,9.1,2026-09-30,,,,,,,2026-11-01,,Earnings below zero over the last year',
    );
    // No prices: every number blank (12, the 8 more, the filings date and design M's four), then
    // added on and the note.
    expect(lines[3]).toBe(
      `ZZZZ${','.repeat(30)}2026-11-01,,The price source doesn't know this ticker`,
    );
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
