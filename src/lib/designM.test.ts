/**
 * Design M's figures in the app against the shared cases in designM.fixture.json. The research
 * code is held to the same file by scripts/test_design_signals.py, so the two give the same
 * numbers. scripts/checkDesignM.ts runs the same comparison on real companies from the cache.
 */
import { describe, expect, it } from 'vitest';
import {
  cashProfit,
  designMFigures,
  filingCutoff,
  monthEndDate,
  monthlyReturns,
  residualMomentum,
  wholeMonthAt,
  type Bar,
} from './designM';
import fixture from './designM.fixture.json';
import type { MarketFactors } from './marketFactors';

/** What the research code gives for one case. */
interface Expected {
  cashProfitability: number | null;
  cashValue: number | null;
  netPayoutYield: number | null;
  source: string | null;
  residualMomentum: number | null;
  momentumMonth: string | null;
  momentumEstimatedMonths: number;
  shareCountsSetAside: number;
}

const factors = fixture.factors as unknown as MarketFactors;
const barsOf = (rows: (string | number)[][]): Bar[] =>
  rows.map(([date, close, adjClose, divCash, splitFactor]) => ({
    date: String(date),
    close: Number(close),
    adjClose: Number(adjClose),
    divCash: Number(divCash),
    splitFactor: Number(splitFactor),
  }));
/** The factor file as it would be with only the months up to `through` published. */
const publishedThrough = (through: string): MarketFactors =>
  Object.fromEntries(Object.entries(factors).filter(([month]) => month <= through));

describe('design M figures agree with the research code', () => {
  for (const c of fixture.cases) {
    for (const [label, want] of Object.entries(c.expected) as [string, Expected][]) {
      it(`${c.name}, ${label}`, () => {
        const through = fixture.publishedThrough[label as keyof typeof fixture.publishedThrough];
        const got = designMFigures({
          t: fixture.date,
          bars: barsOf(c.bars),
          filings: c.filings,
          factors: publishedThrough(through),
          market: fixture.market,
        });
        expect(got).not.toBeNull();
        const close = (actual: number | null | undefined, expected: number | null) => {
          if (expected === null) expect(actual ?? null).toBeNull();
          else expect(actual).toBeCloseTo(expected, 5);
        };
        close(got?.cashProfitability, want.cashProfitability);
        close(got?.cashValue, want.cashValue);
        close(got?.netPayoutYield, want.netPayoutYield);
        close(got?.residualMomentum, want.residualMomentum);
        expect(got?.momentumMonth ?? null).toBe(want.momentumMonth);
        expect(got?.momentumEstimatedMonths).toBe(want.momentumEstimatedMonths);
        expect(got?.workings.profit?.source ?? null).toBe(want.source);
        expect(got?.workings.shareCountsSetAside ?? 0).toBe(want.shareCountsSetAside);
      });
    }
  }
});

describe('the workings add up by hand', () => {
  const alder = fixture.cases[0];
  const birch = fixture.cases[1];
  if (!alder || !birch) throw new Error('fixture cases missing');

  it('cash profit is operating income plus R&D less accruals, over assets as filed by the cutoff', () => {
    const got = designMFigures({
      t: fixture.date,
      bars: barsOf(alder.bars),
      filings: alder.filings,
      factors: null,
    });
    const M = 1_000_000;
    // Twelve months: the year, plus this year's half, less last year's half.
    expect(got?.workings.profit).toEqual({
      source: 'operating income',
      balanceDate: '2026-06-30',
      operatingIncome: (1000 + 560 - 480) * M,
      rnd: (200 + 110 - 90) * M,
      receivablesChange: 60 * M,
      inventoryChange: -10 * M,
      payablesChange: 40 * M,
      deferredRevenueChange: 30 * M,
      // 1,080 + 220 less accruals of 60 - 10 - 40 - 30 = -20.
      cashProfit: 1320 * M,
      // The $9,999M restatement was filed on September 29, inside the two business days.
      assets: 5000 * M,
    });
    expect(got?.cashProfitability).toBe(0.264);
    // $40 a share on the 100M shares filed in July: $4,000M.
    expect(got?.workings.marketValue).toBe(4000 * M);
    expect(got?.cashValue).toBe(0.33);
    // $1.00 of dividends on $40, and the count fell from 104M to 100M.
    expect(got?.workings.dividends12m).toBe(1);
    expect(got?.workings.shareChange).toBeCloseTo(100 / 104 - 1, 6);
    expect(got?.netPayoutYield).toBeCloseTo(0.025 + (1 - 100 / 104), 6);
    // No factors given: no residual momentum.
    expect(got).toMatchObject({ residualMomentum: null, momentumMonth: null });
  });

  it('brings a share count and a dividend from before a split into the later share terms', () => {
    const got = designMFigures({
      t: fixture.date,
      bars: barsOf(birch.bars),
      filings: birch.filings,
      factors: null,
    });
    // 21M shares before the 4-for-1 split are 84M after it; 80M are out now.
    expect(got?.workings.shareChange).toBeCloseTo(80 / 84 - 1, 6);
    // Two $0.40 dividends before the split are $0.10 each in today's shares, plus two of $0.10.
    expect(got?.workings.dividends12m).toBeCloseTo(0.4, 6);
    expect(got?.workings.profit).toMatchObject({
      source: 'revenue, cost and SG&A',
      revenue: 2_100_000_000,
      cost: 1_240_000_000,
      sga: 420_000_000,
      // Last year's balance sheet was dated June 28: within 20 days of a year before.
      inventoryChange: 20_000_000,
    });
  });

  it('counts a restatement once it has been filed two business days', () => {
    const facts = alder.filings;
    expect(cashProfit(facts, '2026-09-30')?.assets).toBe(5_000_000_000);
    expect(cashProfit(facts, '2026-10-01')?.assets).toBe(9_999_000_000);
  });

  it('is null without a close within a week of the date', () => {
    expect(
      designMFigures({ t: '2027-01-31', bars: barsOf(alder.bars), filings: null, factors: null }),
    ).toBeNull();
  });
});

describe('dates', () => {
  it('puts the filing cutoff two business days before the date', () => {
    expect(filingCutoff('2026-09-30')).toBe('2026-09-28'); // Wednesday back to Monday
    expect(filingCutoff('2026-11-30')).toBe('2026-11-26'); // Monday back to Thursday
    expect(filingCutoff('2026-10-31')).toBe('2026-10-28'); // Saturday: from Friday back two
    expect(filingCutoff('2026-11-01')).toBe('2026-10-28'); // Sunday too
  });

  it('knows the last day of a month and the latest whole month', () => {
    expect(monthEndDate('2028-02')).toBe('2028-02-29');
    expect(wholeMonthAt('2026-11-30')).toBe('2026-11');
    expect(wholeMonthAt('2026-11-29')).toBe('2026-10');
  });
});

describe('residual momentum', () => {
  const alder = fixture.cases[0];
  if (!alder) throw new Error('fixture cases missing');
  const returns = monthlyReturns(barsOf(alder.bars));

  it('reads each month from the adjusted close at successive month-ends', () => {
    const bars = barsOf(alder.bars).filter((b) => b.date.slice(0, 7) <= '2023-07');
    const ends = new Map(bars.map((b) => [b.date.slice(0, 7), b.adjClose]));
    const june = ends.get('2023-06') ?? 0;
    const july = ends.get('2023-07') ?? 0;
    expect(returns.get('2023-07')).toBeCloseTo(july / june - 1, 12);
    // The first month has nothing before it.
    expect(returns.has('2023-05')).toBe(false);
  });

  it('needs all 36 months, and estimates at most three', () => {
    expect(residualMomentum(returns, factors, '2026-09')?.estimatedMonths).toBe(0);
    // The stock has no return 36 months before June 2026's window began.
    expect(residualMomentum(returns, factors, '2026-04')).toBeNull();
    const june = publishedThrough('2026-06');
    expect(residualMomentum(returns, june, '2026-09', fixture.market)?.estimatedMonths).toBe(3);
    // Without the market's return for the missing months there is nothing to estimate from.
    expect(residualMomentum(returns, june, '2026-09', null)).toBeNull();
    expect(residualMomentum(returns, june, '2026-09', { '2026-09': 0.01 })).toBeNull();
  });
});
