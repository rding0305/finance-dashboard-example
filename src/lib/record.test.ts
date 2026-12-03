import { describe, expect, it } from 'vitest';
import { BENCHMARK, inSatellite, satelliteRecord, wholeMonths } from './record.js';
import type { LotRecord, QuoteSummary, SinceMark } from './shares.js';

const lot = (over: Partial<LotRecord> = {}): LotRecord => ({
  ticker: 'AAA',
  owner: 'p1',
  date: '2026-06-01',
  sharesE4: 100_000,
  costCents: 100_000,
  aspp: false,
  account: 'roth',
  sales: [],
  createdAt: '2026-06-01T00:00:00.000Z',
  ...over,
});

/** A quote with only what the record reads. */
const quote = (
  ticker: string,
  closeCents: number,
  since?: Record<string, SinceMark | null>,
  asOf = '2026-12-01',
) => ({ ticker, closeCents, asOf, ...(since ? { since } : {}) }) as unknown as QuoteSummary;

const record = (lots: LotRecord[], quotes: QuoteSummary[], today = '2026-12-01') =>
  satelliteRecord({
    lots: lots.map((data, i) => ({ id: `lot${String(i)}`, data })),
    quotes: new Map(quotes.map((q) => [q.ticker, q])),
    counts: () => true,
    today,
  });

describe('satelliteRecord', () => {
  it('sets a held lot against the same dollars in the benchmark', () => {
    // 10 shares bought for $1,000, now $120 each. The stock is up 20% on price and 23% with
    // dividends; the benchmark is up 10% with dividends.
    const r = record(
      [lot()],
      [
        quote('AAA', 12_000, { '2026-06-01': { total: 1.23, price: 1.2 } }),
        quote(BENCHMARK, 60_000, { '2026-06-01': { total: 1.1, price: 1.09 } }),
      ],
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      costCents: 100_000,
      worthCents: 120_000,
      // $1,200 with its dividends reinvested: 1,200 × 1.23 ÷ 1.2.
      withDividendsCents: 123_000,
      // $1,000 in the benchmark, dividends reinvested: 1,000 × 1.1.
      benchmarkCents: 110_000,
      aheadCents: 13_000,
      waiting: null,
    });
    expect(r).toMatchObject({
      compared: 1,
      waiting: 0,
      costCents: 100_000,
      worthCents: 120_000,
      withDividendsCents: 123_000,
      benchmarkCents: 110_000,
      aheadCents: 13_000,
      // 130 ÷ 1,100.
      aheadBps: 1182,
      from: '2026-06-01',
      asOf: '2026-12-01',
      months: 6,
    });
  });

  it('uses what you paid, not the close, for your own side', () => {
    // Bought above that day's close: the shares are worth what they are worth, while the
    // benchmark still gets every dollar paid.
    const r = record(
      [lot({ costCents: 105_000 })],
      [
        quote('AAA', 10_000, { '2026-06-01': { total: 1, price: 1 } }),
        quote(BENCHMARK, 60_000, { '2026-06-01': { total: 1, price: 1 } }),
      ],
    );
    expect(r.rows[0]).toMatchObject({
      withDividendsCents: 100_000,
      benchmarkCents: 105_000,
      aheadCents: -5_000,
    });
  });

  it('stops a sold part on its sale day, on both sides', () => {
    // 4 of 10 shares sold on September 1 for $500. Since then the stock paid no dividend
    // (its dividend factor is the same on both days), and the benchmark rose 5%.
    const r = record(
      [
        lot({
          sales: [{ date: '2026-09-01', sharesE4: 40_000, proceedsCents: 50_000 }],
        }),
      ],
      [
        quote('AAA', 12_000, {
          '2026-06-01': { total: 1.224, price: 1.2 },
          '2026-09-01': { total: 1.02, price: 1 },
        }),
        quote(BENCHMARK, 60_000, {
          '2026-06-01': { total: 1.155, price: 1.14 },
          '2026-09-01': { total: 1.05, price: 1.045 },
        }),
      ],
    );
    const [row] = r.rows;
    expect(row).toMatchObject({ sharesLeftE4: 60_000, soldCents: 50_000, worthCents: 122_000 });
    // Held: 6 × $120 × (1.224 ÷ 1.2) = $734.40. Sold: $500 × (1.02 ÷ 1.02) = $500.
    expect(row?.withDividendsCents).toBe(123_440);
    // Held: $600 × 1.155 = $693. Sold: $400 × (1.155 ÷ 1.05) = $440.
    expect(row?.benchmarkCents).toBe(113_300);
    expect(row?.aheadCents).toBe(10_140);
    expect(r.soldLast12MonthsCents).toBe(50_000);
  });

  it('counts dividends paid while a sold part was held', () => {
    // All 10 shares sold for $1,100. From purchase to sale the stock's dividends were worth
    // 2% reinvested: its dividend factor is 1.05 ÷ 1 at purchase and 1.0294… at the sale.
    const r = record(
      [lot({ sales: [{ date: '2026-09-01', sharesE4: 100_000, proceedsCents: 110_000 }] })],
      [
        quote('AAA', 12_000, {
          '2026-06-01': { total: 1.26, price: 1.2 },
          '2026-09-01': { total: 1.05, price: 1.02 },
        }),
        quote(BENCHMARK, 60_000, {
          '2026-06-01': { total: 1.1, price: 1.1 },
          '2026-09-01': { total: 1.1, price: 1.1 },
        }),
      ],
    );
    // $1,100 × (1.05 ÷ 1.029412) = $1,122.00.
    expect(r.rows[0]).toMatchObject({
      sharesLeftE4: 0,
      worthCents: 110_000,
      withDividendsCents: 112_200,
      benchmarkCents: 100_000,
      aheadCents: 12_200,
      dividendsMissed: false,
    });
  });

  it('keeps a sold lot whose prices are gone, without its dividends', () => {
    const r = record(
      [lot({ sales: [{ date: '2026-09-01', sharesE4: 100_000, proceedsCents: 110_000 }] })],
      [
        quote(BENCHMARK, 60_000, {
          '2026-06-01': { total: 1.2, price: 1.2 },
          '2026-09-01': { total: 1.1, price: 1.1 },
        }),
      ],
    );
    expect(r.rows[0]).toMatchObject({
      withDividendsCents: 110_000,
      // $1,000 × (1.2 ÷ 1.1).
      benchmarkCents: 109_091,
      waiting: null,
      dividendsMissed: true,
    });
  });

  it('leaves a lot out of the totals until both sides have its day', () => {
    const marked = { '2026-06-01': { total: 1.1, price: 1.1 } };
    const fresh = lot({ ticker: 'BBB', date: '2026-12-01' });
    const r = record(
      [lot(), fresh],
      [
        quote('AAA', 11_000, marked),
        quote('BBB', 5_000),
        quote(BENCHMARK, 60_000, { ...marked, '2026-12-01': { total: 1, price: 1 } }),
      ],
    );
    expect(r).toMatchObject({ compared: 1, waiting: 1, costCents: 100_000, from: '2026-06-01' });
    expect(r.rows.map((x) => [x.ticker, x.waiting])).toEqual([
      ['AAA', null],
      ['BBB', 'prices'],
    ]);
    expect(r.rows[1]).toMatchObject({ worthCents: 50_000, aheadCents: null });

    // The stock's day is in, the benchmark's isn't.
    const other = record(
      [fresh],
      [quote('BBB', 5_000, { '2026-12-01': { total: 1, price: 1 } }), quote(BENCHMARK, 60_000, {})],
    );
    expect(other.rows[0]?.waiting).toBe('benchmark');
    expect(other).toMatchObject({ compared: 0, aheadBps: null, from: null, months: null });
  });

  it('says so when a lot is older than the price history', () => {
    const r = record(
      [lot({ date: '2019-01-02' })],
      [
        quote('AAA', 11_000, { '2019-01-02': null }),
        quote(BENCHMARK, 60_000, { '2019-01-02': null }),
      ],
    );
    expect(r.rows[0]?.waiting).toBe('too-old');
  });

  it('has no price for a held lot without a quote', () => {
    const r = record([lot()], []);
    expect(r.rows[0]).toMatchObject({ worthCents: null, waiting: 'prices' });
    expect(r.asOf).toBeNull();
  });

  it('counts only the lots it is told to, oldest first, and sales of the last 12 months', () => {
    const r = satelliteRecord({
      lots: [
        { id: 'b', data: lot({ ticker: 'BBB', date: '2026-08-01' }) },
        { id: 'c', data: lot({ ticker: 'CCC', account: 'taxable' }) },
        {
          id: 'a',
          data: lot({
            date: '2025-01-15',
            sales: [
              { date: '2025-11-30', sharesE4: 10_000, proceedsCents: 9_000 },
              { date: '2026-03-01', sharesE4: 10_000, proceedsCents: 11_000 },
            ],
          }),
        },
      ],
      quotes: new Map(),
      counts: (l) => l.account === 'roth',
      today: '2026-11-30',
    });
    expect(r.rows.map((x) => x.id)).toEqual(['a', 'b']);
    // The sale a year ago to the day is outside the 12 months.
    expect(r.soldLast12MonthsCents).toBe(11_000);
  });
});

describe('inSatellite', () => {
  const funds = new Set(['AVUV']);
  const apart = new Set(['BNKA']);
  it('counts Roth IRA lots that are not the benchmark, a named fund or held apart', () => {
    const counts = (ticker: string, account?: 'roth' | 'taxable') =>
      inSatellite({ ticker, ...(account ? { account } : {}) }, funds, apart);
    expect(counts('COP', 'roth')).toBe(true);
    expect(counts('COP')).toBe(false);
    expect(counts('COP', 'taxable')).toBe(false);
    expect(counts(BENCHMARK, 'roth')).toBe(false);
    expect(counts('AVUV', 'roth')).toBe(false);
    expect(counts('BNKA', 'roth')).toBe(false);
  });
});

describe('wholeMonths', () => {
  it('counts finished months only', () => {
    expect(wholeMonths('2026-07-10', '2026-12-01')).toBe(4);
    expect(wholeMonths('2026-07-10', '2026-12-10')).toBe(5);
    expect(wholeMonths('2026-11-30', '2026-12-01')).toBe(0);
    expect(wholeMonths('2025-12-01', '2026-12-01')).toBe(12);
    expect(wholeMonths('2026-12-01', '2026-11-01')).toBe(0);
  });
});
