import { describe, expect, it } from 'vitest';
import { factNumbers } from './reports.js';
import { sharesFacts } from './sharesFacts.js';
import type { LotRecord, QuoteSummary } from './shares.js';

const lot = (id: string, date: string, over: Partial<LotRecord> = {}) => ({
  id,
  data: {
    ticker: 'BNKA',
    owner: 'p1' as const,
    date,
    sharesE4: 79_280,
    costCents: 144_631,
    aspp: true,
    sales: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    ...over,
  },
});

const quote: QuoteSummary = {
  ticker: 'BNKA',
  name: 'Northwind Bank',
  fetchedAt: '2026-11-28T08:00:00.000Z',
  asOf: '2026-11-27',
  closeCents: 18_493,
  yearLowCents: 15_000,
  yearHighCents: 22_000,
  returnBps: { y1: 1234, y3: null, y5: null },
  dividend12mCents: 240,
  pe: { now: 1450, avg5y: 1100, note: null },
  history: { prior11m: null, vol1y: null, maxDrawdown1y: null },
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

describe('sharesFacts', () => {
  it('is null with nothing held or watched', () => {
    expect(
      sharesFacts(undefined, '2026-12-02', { from: '2026-11-01', to: '2026-11-30' }, () => 'x'),
    ).toBeNull();
  });

  it('describes lots, the ones turning long-term soon, sales in the period and the watchlist', () => {
    const facts = sharesFacts(
      {
        lots: [
          lot('a', '2026-03-31'),
          lot('b', '2026-10-31'),
          lot('c', '2025-01-02', {
            sharesE4: 10_000,
            costCents: 10_000,
            sales: [{ date: '2026-11-10', sharesE4: 10_000, proceedsCents: 18_000 }],
          }),
        ],
        watchlist: [
          {
            id: 'w',
            data: {
              ticker: 'BNKA',
              addedOn: '2026-11-01',
              addedCloseCents: 20_000,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          },
        ],
        quotes: [quote],
      },
      '2026-12-02',
      { from: '2026-11-01', to: '2026-11-30' },
      () => 'Alex',
    );
    expect(
      facts?.lots.map((l) => [l.bought, l.shares, l.worthCents, l.gainCents, l.longTermFrom]),
    ).toEqual([
      ['2026-03-31', 7.928, 146_613, 1_982, '2027-04-01'],
      ['2026-10-31', 7.928, 146_613, 1_982, '2027-11-01'],
    ]);
    expect(facts?.turningLongTermWithin3Months).toEqual([]);
    expect(facts?.soldInPeriod).toEqual([
      {
        ticker: 'BNKA',
        bought: '2025-01-02',
        sold: '2026-11-10',
        shares: 1,
        proceedsCents: 18_000,
        gainCents: 8_000,
        longTerm: true,
        taxed: true,
      },
    ]);
    expect(facts?.watchlist[0]).toMatchObject({
      sinceAddedPct: -7.5,
      totalReturnPct: { oneYear: 12.34, threeYears: null, fiveYears: null },
      priceToEarnings: 14.5,
      priceToEarnings5YearAverage: 11,
    });
    // The number check finds the figures as a report would write them.
    const known = factNumbers(facts);
    for (const n of [7.928, 1466.13, 19.82, 14.5, 12.34, 7.5]) expect(known.has(n)).toBe(true);
  });

  it('lists a lot turning long-term within three months', () => {
    const facts = sharesFacts(
      { lots: [lot('a', '2026-01-31')], watchlist: [], quotes: [] },
      '2026-12-02',
      { from: '2026-11-01', to: '2026-11-30' },
      () => 'Alex',
    );
    expect(facts?.turningLongTermWithin3Months.map((l) => l.longTermFrom)).toEqual(['2027-02-01']);
    expect(facts?.lots[0]?.worthCents).toBeNull();
  });
});
