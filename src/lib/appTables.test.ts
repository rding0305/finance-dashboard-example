import { describe, expect, it } from 'vitest';
import { monthlySpendingTable, watchlistTable, yearRangePositionBps } from './appTables';
import { categoryIndex } from './categories';
import { spendingByMonth } from './insights';
import type { TxnRecord } from './plaidSchemas';
import { datasetFromRecords } from './regression';
import type { QuoteSummary } from './shares';

const cats = categoryIndex([
  { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
  { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
  { key: 'TOTAL_X', name: 'Total', kind: 'spending' },
  { key: 'INCOME', name: 'Income', kind: 'income' },
]);

let n = 0;
function txn(date: string, cents: number, category: string): Pick<TxnRecord, 'user' | 'plaid'> {
  n++;
  return {
    user: {},
    plaid: {
      accountId: 'acct',
      date,
      authorizedDate: null,
      name: `PURCHASE ${String(n)}`,
      merchant: null,
      cents,
      currency: 'USD',
      pending: false,
      category,
      categoryDetailed: null,
    },
  };
}

const txns = [
  txn('2026-09-03', -12_050, 'FOOD_AND_DRINK'),
  txn('2026-09-20', -4_000, 'FOOD_AND_DRINK'),
  txn('2026-10-05', -30_000, 'TRAVEL'),
  txn('2026-10-06', -2_500, 'FOOD_AND_DRINK'),
  txn('2026-10-07', -1_000, 'TOTAL_X'),
  txn('2026-10-15', 500_000, 'INCOME'),
  // Outside the months asked for: not counted.
  txn('2026-08-30', -99_999, 'TRAVEL'),
];

describe('monthlySpendingTable', () => {
  it('gives one row per month, categories largest first, zero where nothing was spent', () => {
    expect(monthlySpendingTable(txns, ['2026-09', '2026-10'], cats)).toEqual([
      {
        Month: 'September 2026',
        Travel: 0,
        'Food & drink': 160.5,
        'Total (TOTAL_X)': 0,
        Total: 160.5,
      },
      { Month: 'October 2026', Travel: 300, 'Food & drink': 25, 'Total (TOTAL_X)': 10, Total: 335 },
    ]);
  });

  it('totals each month the same way as Insights', () => {
    const months = ['2026-09', '2026-10', '2026-11'];
    const rows = monthlySpendingTable(txns, months, cats);
    const insights = spendingByMonth(txns, months, cats);
    expect(rows.map((r) => r['Total'])).toEqual(insights.map((m) => m.cents / 100));
  });

  it('reads as a dataset: Month names the rows, every other column is a number', () => {
    const parsed = datasetFromRecords(monthlySpendingTable(txns, ['2026-09', '2026-10'], cats));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.labelColumn).toBe('Month');
    expect(parsed.dataset.columns.map((c) => c.name)).toEqual([
      'Travel',
      'Food & drink',
      'Total (TOTAL_X)',
      'Total',
    ]);
  });
});

describe('watchlistTable', () => {
  const nvda: QuoteSummary = {
    ticker: 'NVDA',
    name: 'NVIDIA Corp',
    fetchedAt: '2026-11-23T08:00:00.000Z',
    asOf: '2026-11-21',
    closeCents: 17_500,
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
  const watch = (ticker: string) => ({ data: { ticker } });

  it('puts the close in its 52-week range from 0 to 100%, and has none for a flat range', () => {
    expect(yearRangePositionBps(nvda)).toBe(3571); // (175 − 150) ÷ (220 − 150)
    expect(yearRangePositionBps({ ...nvda, closeCents: 15_000 })).toBe(0);
    expect(yearRangePositionBps({ ...nvda, closeCents: 22_000 })).toBe(10_000);
    expect(yearRangePositionBps({ ...nvda, yearLowCents: 22_000 })).toBeNull();
  });

  it('is one row per watched stock in order, in plain units, blank where there is no figure', () => {
    const rows = watchlistTable(
      [watch('NVDA'), watch('ZZZZ'), watch('BNKA')],
      new Map([
        ['NVDA', nvda],
        [
          'BNKA',
          {
            ...nvda,
            ticker: 'BNKA',
            returnBps: { y1: 800, y3: 2100, y5: 6000 },
            pe: { now: null, avg5y: null, note: 'losses' as const },
          },
        ],
      ]),
      new Set(),
      new Map([
        ['NVDA', { score: 61.234 }],
        ['BNKA', { score: 40 }],
      ]),
    );
    expect(rows.map((r) => r['Ticker'])).toEqual(['NVDA', 'ZZZZ', 'BNKA']);
    expect(rows[0]).toEqual({
      Ticker: 'NVDA',
      Held: 0,
      Sector: null,
      'Factor score': 61.2,
      Close: 175,
      '52-week range position (%)': 35.71,
      'Total return 1 year (%)': 12.34,
      'Total return 3 years (%)': -5,
      'Total return 5 years (%)': null,
      'Dividend yield (%)': 0.4,
      'Price-to-earnings now': 24.5,
      'Price-to-earnings 5-year average': 30.1,
      'Return 12 to 1 months ago (%)': 15.2,
      'Volatility 1 year (%)': 28.75,
      'Max drawdown 1 year (%)': -18.34,
      'Earnings yield (%)': 3.45,
      'Book-to-market': 0.3512,
      'FCF yield on EV (%)': -1.2,
      'Gross profitability (%)': 28.5,
      'Asset growth 1 year (%)': 9.1,
    });
    expect(Object.values(rows[1] ?? {}).slice(2)).toEqual(Array(18).fill(null));
    // Held is 1 for a ticker with shares left in a lot.
    const withHeld = watchlistTable(
      [watch('NVDA'), watch('BNKA')],
      new Map([['NVDA', nvda]]),
      new Set(['BNKA']),
    );
    expect(withHeld.map((r) => r['Held'])).toEqual([0, 1]);
    expect(rows[2]?.['Price-to-earnings now']).toBeNull();

    // Read like a file: Ticker names the rows, Sector is text (a group to rank within), and
    // every other column is a number column.
    const parsed = datasetFromRecords(rows);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.labelColumn).toBe('Ticker');
    expect(parsed.dataset.columns.map((c) => c.name)).toEqual(
      Object.keys(rows[0] ?? {})
        .slice(1)
        .filter((k) => k !== 'Sector'),
    );
    expect((parsed.dataset.text ?? []).map((t) => t.name)).toContain('Sector');
  });
});
