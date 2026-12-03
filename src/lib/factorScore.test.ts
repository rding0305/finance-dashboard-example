import { describe, expect, it } from 'vitest';
import fixture from './designM.fixture.json';
import {
  DEFAULT_FACTOR_SETTINGS,
  factorScores,
  factorSettingsSchema,
  percentiles,
  SIGNAL_WEIGHTS,
  SIGNALS,
  type Figures,
} from './factorScore';
import { keptTo, SELL_LINE } from './reviewRule';

const figures = (
  values: Partial<Record<(typeof SIGNALS)[number], number | null>>,
  sic: number | null = 3570,
): Figures => ({
  sic,
  designM: {
    asOf: '2026-11-30',
    cashProfitability: null,
    cashValue: null,
    netPayoutYield: null,
    residualMomentum: null,
    momentumMonth: null,
    momentumEstimatedMonths: 0,
    ...values,
  },
});
const all = (v: number) => ({
  cashProfitability: v,
  cashValue: v,
  netPayoutYield: v,
  residualMomentum: v,
});

describe('percentiles', () => {
  it('runs 0 to 100 among the values present, with ties sharing their average place', () => {
    expect(percentiles([10, 30, 20])).toEqual([0, 100, 50]);
    expect(percentiles([5, 5, 9])).toEqual([25, 25, 100]);
    expect(percentiles([1, null, 3])).toEqual([0, null, 100]);
    // One value alone sits in the middle.
    expect(percentiles([7])).toEqual([50]);
    expect(percentiles([])).toEqual([]);
  });
});

describe('the weights', () => {
  it("are design M's, and add up to 100", () => {
    expect(SIGNAL_WEIGHTS).toEqual({
      cashProfitability: 45,
      cashValue: 15,
      netPayoutYield: 15,
      residualMomentum: 25,
    });
    expect(SIGNALS.reduce((n, s) => n + SIGNAL_WEIGHTS[s], 0)).toBe(100);
  });
});

describe('factorScores agrees with the test', () => {
  const { byTicker, scored } = factorScores(
    fixture.ranking.stocks.map((s) => ({
      ticker: s.ticker,
      figures: figures(s.figures, s.sic),
    })),
    DEFAULT_FACTOR_SETTINGS,
  );

  it('gives every stock the score and rank the test gives it', () => {
    expect(scored).toBe(fixture.ranking.scored);
    const expected = fixture.ranking.expected as Record<string, { score: number; rank: number }>;
    for (const [ticker, want] of Object.entries(expected)) {
      const got = byTicker.get(ticker);
      expect(got?.rank, ticker).toBe(want.rank);
      expect(got?.score ?? Number.NaN).toBeCloseTo(want.score, 9);
    }
    // And nothing the test left unranked has a rank here.
    const ranked = [...byTicker].filter(([, s]) => s.rank !== null).map(([t]) => t);
    expect(ranked.sort()).toEqual(Object.keys(expected).sort());
  });

  it("draws the top half where the test's sell line does", () => {
    expect(keptTo(scored, SELL_LINE)).toBe(fixture.ranking.topHalf);
    // 13 ranked stocks: ranks 1 to 7 are inside.
    expect(keptTo(13, SELL_LINE)).toBe(7);
    expect(keptTo(12, SELL_LINE)).toBe(6);
  });

  it('leaves a financial company unranked whatever its figures, and out of every percentile', () => {
    const bank = byTicker.get('BANK');
    expect(bank).toMatchObject({ score: null, rank: null, financial: true, missing: [] });
    expect(bank?.workings.every((w) => w.percentile === null)).toBe(true);
    // Its 0.9 cash profitability would be the highest: the best of the rest still gets 100.
    const top = [...byTicker.values()]
      .filter((s) => !s.financial)
      .map((s) => s.workings[0]?.percentile ?? -1);
    expect(Math.max(...top)).toBe(100);
  });

  it('gives no score without all four figures, and says which are missing', () => {
    expect(byTicker.get('S09')).toMatchObject({ score: null, rank: null, missing: ['cashValue'] });
    expect(byTicker.get('S11')?.missing).toEqual(['residualMomentum']);
    // The figures it does have are still ranked, so its page can show them.
    expect(byTicker.get('S09')?.workings[0]?.percentile).not.toBeNull();
  });

  it('ranks two stocks with the same score by ticker', () => {
    expect(byTicker.get('S02')?.score).toBe(byTicker.get('S05')?.score);
    expect(byTicker.get('S05')?.rank).toBe((byTicker.get('S02')?.rank ?? 0) + 1);
  });
});

describe('factorScores', () => {
  it('is the weighted average of the four percentiles, with its workings', () => {
    const { byTicker } = factorScores(
      [
        { ticker: 'AAA', figures: figures({ ...all(1), cashProfitability: 3 }) },
        { ticker: 'BBB', figures: figures(all(2)) },
        { ticker: 'CCC', figures: figures({ ...all(3), cashProfitability: 1 }) },
      ],
      DEFAULT_FACTOR_SETTINGS,
    );
    // AAA: the best cash profitability (100) and the lowest of the other three (0).
    expect(byTicker.get('AAA')?.score).toBe(45);
    expect(byTicker.get('BBB')?.score).toBe(50);
    expect(byTicker.get('CCC')?.score).toBe(55);
    expect(byTicker.get('AAA')?.workings).toEqual([
      { signal: 'cashProfitability', value: 3, percentile: 100, among: 3 },
      { signal: 'cashValue', value: 1, percentile: 0, among: 3 },
      { signal: 'netPayoutYield', value: 1, percentile: 0, among: 3 },
      { signal: 'residualMomentum', value: 1, percentile: 0, among: 3 },
    ]);
  });

  it('has no score for a stock whose figures are not worked out yet, or with no quote', () => {
    const { byTicker, scored } = factorScores(
      [
        { ticker: 'AAA', figures: figures(all(1)) },
        { ticker: 'OLD', figures: { sic: 3570 } },
        { ticker: 'NEW', figures: null },
      ],
      DEFAULT_FACTOR_SETTINGS,
    );
    expect(scored).toBe(1);
    expect(byTicker.get('OLD')).toMatchObject({ score: null, missing: [...SIGNALS] });
    expect(byTicker.get('NEW')?.rank).toBeNull();
    // One scored stock sits in the middle.
    expect(byTicker.get('AAA')?.score).toBe(50);
  });

  it('labels by your cutoffs: the top 12% and the bottom 50% of the scored', () => {
    const stocks = Array.from({ length: 10 }, (_, i) => ({
      ticker: `T${String(i)}`,
      figures: figures(all(10 - i)),
    }));
    const { byTicker } = factorScores(stocks, DEFAULT_FACTOR_SETTINGS);
    const labelsOf = (t: string) => byTicker.get(t)?.labels.map((l) => l.label);
    // 12% of 10 rounds up to 2.
    expect(labelsOf('T0')).toEqual(['Buy']);
    expect(labelsOf('T1')).toEqual(['Buy']);
    expect(labelsOf('T2')).toEqual([]);
    expect(labelsOf('T5')).toEqual(['Trim']);
    expect(labelsOf('T9')).toEqual(['Trim']);
  });

  it("names the stock's sector from its industry code", () => {
    const { byTicker } = factorScores(
      [{ ticker: 'AAA', figures: figures(all(1), 3570) }],
      DEFAULT_FACTOR_SETTINGS,
    );
    expect(byTicker.get('AAA')?.sector).not.toBeNull();
  });
});

describe('settings', () => {
  it('keep only the labels: weights and a review rule saved before are dropped', () => {
    const old = {
      weights: { value: 30, quality: 25, momentum: 25, lowVol: 20 },
      labels: [{ label: 'Buy', kind: 'top', percent: 10, tone: 'pine' }],
      rankWithin: 'sector',
      review: { percent: 50, checks: 2 },
    };
    expect(factorSettingsSchema.parse(old)).toEqual({ labels: old.labels });
  });
});
