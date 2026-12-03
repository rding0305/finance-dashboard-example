import { describe, expect, it } from 'vitest';
import {
  fundamentals,
  isFinancial,
  NO_FUNDAMENTALS,
  priceHistoryStats,
  TRADING_YEAR,
  trailingTwelveMonths,
  type FilingFacts,
  type SecFact,
} from './fundamentals';
import { quoteStats, type DailyBar } from './quoteStats';

describe('priceHistoryStats', () => {
  it('measures 12-to-1-month return, volatility and drawdown on steady growth', () => {
    const closes = Array.from({ length: 300 }, (_, i) => 100 * 1.001 ** i);
    const s = priceHistoryStats(closes);
    // From 252 to 21 trading days ago: 231 days of 0.1% growth.
    expect(s.prior11m).toBe(Math.round((1.001 ** 231 - 1) * 10_000));
    expect(s.vol1y).toBe(0); // every daily return is the same
    expect(s.maxDrawdown1y).toBe(0); // never below a high
  });

  it('annualizes the sample standard deviation of the last 252 daily returns', () => {
    // Alternating +1% and −1% days.
    const closes = [100];
    for (let i = 1; i < 260; i++) closes.push((closes[i - 1] ?? 0) * (i % 2 ? 1.01 : 0.99));
    const r = closes
      .slice(-253)
      .map((c, i, a) => (i === 0 ? 0 : c / (a[i - 1] ?? 1) - 1))
      .slice(1);
    const mean = r.reduce((x, y) => x + y, 0) / r.length;
    const sd = Math.sqrt(r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1));
    expect(r).toHaveLength(TRADING_YEAR);
    expect(priceHistoryStats(closes).vol1y).toBe(Math.round(sd * Math.sqrt(252) * 10_000));
    expect(priceHistoryStats(closes).vol1y).toBeCloseTo(1588, -1); // about 15.9%
  });

  it('finds the largest fall from a high within the last year', () => {
    const closes = [
      ...Array.from({ length: 100 }, () => 100),
      120, // the high
      ...Array.from({ length: 50 }, () => 110),
      90, // the low after it: −25%
      ...Array.from({ length: 101 }, () => 100),
    ];
    expect(closes).toHaveLength(TRADING_YEAR + 1);
    expect(priceHistoryStats(closes).maxDrawdown1y).toBe(-2500);
    // An older, deeper fall outside the window doesn't count.
    expect(priceHistoryStats([1000, 10, ...closes.slice(1)]).maxDrawdown1y).toBe(-2500);
  });

  it('is blank without enough history', () => {
    const short = Array.from({ length: TRADING_YEAR }, (_, i) => 100 + i);
    expect(priceHistoryStats(short)).toEqual({
      prior11m: null,
      vol1y: null,
      maxDrawdown1y: 0, // 252 closes are a year of drawdown, but 251 returns aren't a year
    });
    expect(priceHistoryStats([])).toEqual({ prior11m: null, vol1y: null, maxDrawdown1y: null });
  });
});

/** A period fact (a flow): start, end, value, filed, form. */
const flow = (start: string, end: string, val: number, filed = end, form = '10-Q'): SecFact => ({
  start,
  end,
  val,
  filed,
  form,
});
const balance = (end: string, val: number, filed = end, form = '10-Q'): SecFact => ({
  end,
  val,
  filed,
  form,
});

describe('trailingTwelveMonths', () => {
  const year2025 = flow('2025-01-01', '2025-12-31', 1000, '2026-02-15', '10-K');
  const q3ytd2025 = flow('2025-01-01', '2025-09-30', 700, '2025-10-30');
  const q3ytd2026 = flow('2026-01-01', '2026-09-30', 900, '2026-10-30');

  it('adds the latest year-to-date to the last full year, less the same months a year before', () => {
    expect(trailingTwelveMonths([year2025, q3ytd2025, q3ytd2026], '2026-11-27')).toBe(
      1000 + 900 - 700,
    );
  });

  it('uses the full year when it is the latest', () => {
    expect(trailingTwelveMonths([q3ytd2025, year2025], '2026-03-01')).toBe(1000);
  });

  it('prefers the year-to-date figure over the quarter ending the same day', () => {
    const q3only = flow('2026-07-01', '2026-09-30', 350, '2026-10-30');
    expect(trailingTwelveMonths([year2025, q3ytd2025, q3ytd2026, q3only], '2026-11-27')).toBe(1200);
  });

  it('works from the first quarter, and with 52–53 week years', () => {
    const fy = flow('2024-12-29', '2025-12-27', 1000, '2026-02-15', '10-K');
    const q1Then = flow('2024-12-29', '2025-03-29', 200);
    const q1Now = flow('2025-12-28', '2026-03-28', 260);
    expect(trailingTwelveMonths([fy, q1Then, q1Now], '2026-05-01')).toBe(1060);
  });

  it('is blank without the year before, or when the latest period is old', () => {
    expect(trailingTwelveMonths([year2025, q3ytd2026], '2026-11-27')).toBeNull();
    expect(trailingTwelveMonths([year2025], '2026-09-01')).toBeNull(); // 244 days old
    expect(trailingTwelveMonths([], '2026-09-01')).toBeNull();
  });

  it('ignores periods ending after the date', () => {
    expect(trailingTwelveMonths([year2025, q3ytd2025, q3ytd2026], '2026-03-01')).toBe(1000);
  });
});

describe('fundamentals', () => {
  const asOf = '2026-11-27';
  const d = '2026-09-30';
  const yearBefore = '2025-09-30';
  /** A company with every figure: $50 a share, 100 shares, so a market value of $5,000. */
  function company(overrides: FilingFacts = {}): FilingFacts {
    const ttmFlows = (total: number) => [
      flow('2025-01-01', '2025-12-31', total, '2026-02-15', '10-K'),
      flow('2025-01-01', '2025-09-30', total * 0.7, '2025-10-30'),
      flow('2026-01-01', '2026-09-30', total * 0.7, '2026-10-30'),
    ];
    return {
      'dei:EntityCommonStockSharesOutstanding': [balance('2026-10-20', 100, '2026-10-30')],
      NetIncomeLoss: ttmFlows(250),
      StockholdersEquity: [balance(d, 2000)],
      NetCashProvidedByUsedInOperatingActivities: ttmFlows(600),
      PaymentsToAcquirePropertyPlantAndEquipment: ttmFlows(100),
      GrossProfit: ttmFlows(1200),
      Assets: [balance(yearBefore, 3200, '2025-10-30'), balance(d, 4000)],
      LongTermDebt: [balance(d, 1500)],
      ShortTermBorrowings: [balance(d, 500)],
      CashAndCashEquivalentsAtCarryingValue: [balance(d, 1000)],
      ...overrides,
    };
  }
  const run = (filings: FilingFacts | null, split = 1) =>
    fundamentals(filings, { asOf, close: 50, splitsAfter: () => split });

  it('works out each ratio from the latest filings', () => {
    expect(run(company())).toEqual({
      asOf: d,
      latestBalance: d,
      earningsYield: 500, // 250 / 5,000
      bookToMarket: 4000, // 2,000 / 5,000 = 0.40
      fcfYield: 833, // (600 − 100) / (5,000 + 2,000 − 1,000)
      grossProfitability: 3000, // 1,200 / 4,000
      assetGrowth: 2500, // 4,000 / 3,200 − 1
    });
  });

  it('falls back to the diluted weighted-average share count when no single count is filed', () => {
    // Several share classes: neither the cover page nor the balance sheet has one total.
    const classes = company({
      'dei:EntityCommonStockSharesOutstanding': [],
      WeightedAverageNumberOfDilutedSharesOutstanding: [
        flow('2026-07-01', '2026-09-30', 100, '2026-10-30'),
        flow('2025-07-01', '2025-09-30', 90, '2025-10-30'),
      ],
    });
    expect(run(classes)).toMatchObject({ earningsYield: 500, bookToMarket: 4000 });
    // The cover page's count still comes first when there is one.
    expect(
      run(
        company({
          WeightedAverageNumberOfDilutedSharesOutstanding: [
            flow('2026-07-01', '2026-09-30', 400, '2026-10-30'),
          ],
        }),
      ).bookToMarket,
    ).toBe(4000);
  });

  it('counts shares in today’s terms after a split', () => {
    // A 2-for-1 split since the count was filed doubles the shares, so halves the yields.
    expect(run(company(), 2)).toMatchObject({ earningsYield: 250, bookToMarket: 2000 });
  });

  it('builds debt from its parts, and leaves FCF yield blank with no debt reported', () => {
    const parts = company({
      LongTermDebt: [],
      LongTermDebtNoncurrent: [balance(d, 1200)],
      LongTermDebtCurrent: [balance(d, 300)],
    });
    expect(run(parts).fcfYield).toBe(833);
    const none = run(company({ LongTermDebt: [], ShortTermBorrowings: [] }));
    expect(none.fcfYield).toBeNull();
    expect(none.earningsYield).toBe(500);
  });

  it('leaves a ratio blank when a part is missing or its denominator isn’t above 0', () => {
    expect(run(company({ GrossProfit: [] })).grossProfitability).toBeNull();
    expect(run(company({ PaymentsToAcquirePropertyPlantAndEquipment: [] })).fcfYield).toBeNull();
    expect(run(company({ Assets: [balance(d, 4000)] })).assetGrowth).toBeNull();
    // Cash above market value plus debt: no meaningful enterprise value.
    expect(
      run(company({ CashAndCashEquivalentsAtCarryingValue: [balance(d, 9000)] })).fcfYield,
    ).toBeNull();
    expect(run(company({ 'dei:EntityCommonStockSharesOutstanding': [] }))).toMatchObject({
      earningsYield: null,
      bookToMarket: null,
      fcfYield: null,
      grossProfitability: 3000,
    });
  });

  it('keeps losses and negative equity as they are', () => {
    const losing = run(
      company({
        NetIncomeLoss: [
          flow('2025-01-01', '2025-12-31', -100, '2026-02-15', '10-K'),
          flow('2025-01-01', '2025-09-30', -70, '2025-10-30'),
          flow('2026-01-01', '2026-09-30', -70, '2026-10-30'),
        ],
        StockholdersEquity: [balance(d, -500)],
      }),
    );
    expect(losing.earningsYield).toBe(-200);
    expect(losing.bookToMarket).toBe(-1000);
  });

  it('reads the tag with the latest figures, and only 10-K and 10-Q filings', () => {
    const switched = run(
      company({
        NetIncomeLoss: [flow('2020-01-01', '2020-12-31', 999, '2021-02-15', '10-K')],
        ProfitLoss: company()['NetIncomeLoss'] ?? [],
      }),
    );
    expect(switched.earningsYield).toBe(500);
    const fromPressRelease = run(
      company({ StockholdersEquity: [balance(d, 2000), balance(d, 9999, '2026-11-01', '8-K')] }),
    );
    expect(fromPressRelease.bookToMarket).toBe(4000);
    // A later 10-Q/A restating a balance wins.
    const restated = run(
      company({ StockholdersEquity: [balance(d, 2000), balance(d, 2500, '2026-11-15', '10-Q/A')] }),
    );
    expect(restated.bookToMarket).toBe(5000);
  });

  it('is blank with no filings or an old balance sheet', () => {
    expect(run(null)).toEqual(NO_FUNDAMENTALS);
    const old = '2026-03-31';
    expect(
      run({
        Assets: [balance(old, 4000)],
        StockholdersEquity: [balance(old, 2000)],
        'dei:EntityCommonStockSharesOutstanding': [balance(old, 100)],
      }),
      // The SEC's data stops at an old balance sheet: blank, but saying where it stops.
    ).toEqual({ ...NO_FUNDAMENTALS, latestBalance: old });
  });

  it('works out gross profit as revenue less its cost when that is more recent', () => {
    const ttmFlows = (total: number) => [
      flow('2025-01-01', '2025-12-31', total, '2026-02-15', '10-K'),
      flow('2025-01-01', '2025-09-30', total * 0.7, '2025-10-30'),
      flow('2026-01-01', '2026-09-30', total * 0.7, '2026-10-30'),
    ];
    // No GrossProfit line at all: revenue 3,000 − cost 1,800 = 1,200, over assets of 4,000.
    const noLine = company({
      GrossProfit: [],
      RevenueFromContractWithCustomerExcludingAssessedTax: ttmFlows(3000),
      CostOfGoodsAndServicesSold: ttmFlows(1800),
    });
    expect(run(noLine).grossProfitability).toBe(3000);
    // A GrossProfit line that stopped two years ago is passed over for the newer figures.
    const stale = company({
      GrossProfit: [flow('2023-01-01', '2023-12-31', 9999, '2024-02-15', '10-K')],
      Revenues: ttmFlows(3000),
      CostOfRevenue: ttmFlows(2000),
    });
    expect(run(stale).grossProfitability).toBe(2500);
    // The filed line wins a tie.
    expect(
      run(company({ Revenues: ttmFlows(3000), CostOfRevenue: ttmFlows(0) })).grossProfitability,
    ).toBe(3000);
    // Revenue and cost over different twelve months don't mix.
    const mismatched = company({
      GrossProfit: [],
      Revenues: ttmFlows(3000),
      CostOfRevenue: ttmFlows(1800).slice(0, 1),
    });
    expect(run(mismatched).grossProfitability).toBeNull();
  });

  it('leaves FCF yield and gross profitability blank for financial companies', () => {
    const bank = fundamentals(company(), {
      asOf,
      close: 50,
      splitsAfter: () => 1,
      sic: 6021,
    });
    expect(bank.fcfYield).toBeNull();
    expect(bank.grossProfitability).toBeNull();
    expect(bank.earningsYield).toBe(500);
    expect(bank.bookToMarket).toBe(4000);
    expect(bank.assetGrowth).toBe(2500);
    const utility = fundamentals(company(), { asOf, close: 50, splitsAfter: () => 1, sic: 4931 });
    expect(utility.fcfYield).toBe(833);
    expect(isFinancial(6798)).toBe(true); // property trusts
    expect(isFinancial(5999)).toBe(false);
    expect(isFinancial(null)).toBe(false);
  });

  it('feeds the quote summary, with the price-history figures', () => {
    const bars: DailyBar[] = Array.from({ length: 300 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      return { date, close: 50, adjClose: 50, divCash: 0, splitFactor: 1 };
    });
    const last = bars.at(-1)?.date ?? '';
    const s = quoteStats({
      ticker: 'ACME',
      name: null,
      bars,
      eps: null,
      filings: company({}),
      earningsSetUp: true,
      fetchedAt: '2026-11-28T00:00:00.000Z',
    });
    expect(last > d).toBe(true);
    expect(s?.history).toEqual({ prior11m: 0, vol1y: 0, maxDrawdown1y: 0 });
    expect(s?.fundamentals.bookToMarket).toBe(4000);
    expect(s?.fundamentals.asOf).toBe(d);
  });
});
