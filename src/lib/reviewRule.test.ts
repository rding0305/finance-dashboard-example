import { describe, expect, it } from 'vitest';
import { DEFAULT_FACTOR_SETTINGS } from './factorScore';
import {
  firstReviewMonth,
  GAIN_TIERS,
  isReviewMonth,
  keptTo,
  monthEnds,
  nextReviewMonth,
  reviewStatus,
  reviewText,
  shortMonth,
  tierFor,
  type MonthEnd,
} from './reviewRule';
import type { SnapshotRecord, SnapshotStock } from './snapshots';

const NO_FILINGS = {
  asOf: null,
  latestBalance: null,
  earningsYield: null,
  bookToMarket: null,
  fcfYield: null,
  grossProfitability: null,
  assetGrowth: null,
};

/** A stock in a month-end with all four figures equal to `v`; without `v`, none of them. */
function stock(ticker: string, v: number | null, sic: number | null = 3570): SnapshotStock {
  return {
    ticker,
    sic,
    asOf: '2027-12-31',
    history: { prior11m: null, vol1y: null, maxDrawdown1y: null },
    fundamentals: NO_FILINGS,
    ...(v === null
      ? {}
      : {
          designM: {
            asOf: '2027-12-31',
            cashProfitability: v,
            cashValue: v,
            netPayoutYield: v,
            residualMomentum: v,
            momentumMonth: '2027-12',
            momentumEstimatedMonths: 2,
          },
        }),
  };
}

const snapshot = (month: string, stocks: SnapshotStock[]): SnapshotRecord => ({
  month,
  takenAt: `${month}-28T08:00:00.000Z`,
  stocks,
});

/** Ten ranked stocks, T0 the best. */
const ten = (month: string) =>
  snapshot(
    month,
    Array.from({ length: 10 }, (_, i) => stock(`T${String(i)}`, 10 - i)),
  );

describe('monthEnds', () => {
  it("ranks each saved month-end by design M's score, newest first, and marks the top half", () => {
    const history = monthEnds(
      [ten('2027-11'), ten('2027-12'), ten('2028-01')],
      DEFAULT_FACTOR_SETTINGS,
      '2028-01',
    );
    // January is still under way: not a month-end yet.
    expect(history.get('T0')?.map((m) => m.month)).toEqual(['2027-12', '2027-11']);
    expect(history.get('T0')?.[0]).toMatchObject({ rank: 1, scored: 10, below: false });
    expect(history.get('T4')?.[0]).toMatchObject({ rank: 5, below: false });
    expect(history.get('T5')?.[0]).toMatchObject({ rank: 6, below: true });
    expect(history.get('T0')?.[0]?.asOf).toBe('2027-12-31');
  });

  it('has no score for a stock without the four figures, or a financial company', () => {
    const history = monthEnds(
      [snapshot('2027-12', [stock('AAA', 2), stock('OLD', null), stock('BANK', 9, 6021)])],
      DEFAULT_FACTOR_SETTINGS,
      '2028-01',
    );
    expect(history.get('OLD')?.[0]).toMatchObject({ score: null, rank: null, below: null });
    expect(history.get('BANK')?.[0]).toMatchObject({ rank: null, scored: 1 });
  });
});

describe('the review month', () => {
  it('is the month after the anniversary of the first purchase, every year', () => {
    expect(firstReviewMonth('2026-12-02')).toBe('2028-01');
    expect(firstReviewMonth('2027-01-31')).toBe('2028-02');
    // Bought on a leap day: the anniversary is February 28.
    expect(firstReviewMonth('2028-02-29')).toBe('2029-03');
    expect(isReviewMonth('2026-12-02', '2028-01')).toBe(true);
    expect(isReviewMonth('2026-12-02', '2029-01')).toBe(true);
    expect(isReviewMonth('2026-12-02', '2028-02')).toBe(false);
    // The January a month after buying is not a review: the lot isn't long-term.
    expect(isReviewMonth('2026-12-02', '2027-01')).toBe(false);
  });

  it('names the review at or after a month', () => {
    expect(nextReviewMonth('2026-12-02', '2026-12')).toBe('2028-01');
    expect(nextReviewMonth('2026-12-02', '2028-01')).toBe('2028-01');
    expect(nextReviewMonth('2026-12-02', '2028-02')).toBe('2029-01');
    expect(nextReviewMonth('2026-12-02', '2030-11')).toBe('2031-01');
  });

  it('spreads the reviews out when a stock is bought each month', () => {
    const bought = ['2026-12-02', '2027-01-04', '2027-02-02', '2027-03-02'];
    expect(bought.map(firstReviewMonth)).toEqual(['2028-01', '2028-02', '2028-03', '2028-04']);
  });
});

describe('the gain tiers', () => {
  it('ask for a lower rank the larger the gain', () => {
    expect(tierFor(-0.2).keep).toBe(0.5);
    expect(tierFor(0.35).keep).toBe(0.5);
    expect(tierFor(0.36).keep).toBe(0.7);
    expect(tierFor(0.75).keep).toBe(0.7);
    expect(tierFor(0.76).keep).toBe(0.9);
    expect(tierFor(4).keep).toBe(0.9);
    // No price, so no gain to weigh: the plain rule.
    expect(tierFor(null)).toBe(GAIN_TIERS[0]);
    // Of 110 ranked: the top half is 55, the bottom 30% starts below 77, the bottom 10% below 99.
    expect([0.5, 0.7, 0.9].map((share) => keptTo(110, share))).toEqual([55, 77, 99]);
  });
});

describe('reviewStatus', () => {
  const at = (rank: number | null, scored = 110): MonthEnd[] => [
    { month: '2027-12', score: rank === null ? null : 50, rank, scored, below: null },
  ];
  const input = (longTermGain: number | null = 0.1) => ({
    firstBought: '2026-12-02',
    financial: false,
    longTermGain,
  });

  it('checks nothing outside the review month', () => {
    const status = reviewStatus(at(109), input(), '2027-12');
    expect(status).toMatchObject({ due: false, review: false, reviewMonth: '2028-01' });
    expect(reviewText(status)).toBe('Reviewed each January. Next: January 2028.');
    // The month after its review, the next one is a year off.
    expect(reviewText(reviewStatus(at(109), input(), '2028-02'))).toBe(
      'Reviewed each January. Next: January 2029.',
    );
  });

  it('flags a small gain once the rank is outside the top half', () => {
    const inside = reviewStatus(at(55), input(), '2028-01');
    expect(inside).toMatchObject({ due: true, review: false, readMonth: '2027-12' });
    expect(reviewText(inside)).toBe(
      'Reviewed this month: #55 of 110 at the Dec 2027 month-end, inside the top half (the top 55), so it stays. Reviewed each January.',
    );
    const outside = reviewStatus(at(56), input(), '2028-01');
    expect(outside).toMatchObject({ review: true, why: 'rank' });
    expect(reviewText(outside)).toBe(
      'Review: #56 of 110 at the Dec 2027 month-end, outside the top half (the top 55).',
    );
    // A loss is weighed like a small gain.
    expect(reviewStatus(at(56), input(-0.3), '2028-01').review).toBe(true);
  });

  it('keeps a gain of 35% to 75% until the bottom 30%', () => {
    const kept = reviewStatus(at(70), input(0.52), '2028-01');
    expect(kept.review).toBe(false);
    expect(reviewText(kept)).toBe(
      'Reviewed this month: #70 of 110 at the Dec 2027 month-end, above the bottom 30% (which starts below #77), so it stays. Its long-term lots show a gain of 52%, and a gain of 35% to 75% is flagged only in the bottom 30%. Reviewed each January.',
    );
    const flagged = reviewStatus(at(78), input(0.52), '2028-01');
    expect(flagged.review).toBe(true);
    expect(reviewText(flagged)).toBe(
      'Review: #78 of 110 at the Dec 2027 month-end, in the bottom 30% (below #77). Its long-term lots show a gain of 52%, and a gain of 35% to 75% is flagged only in the bottom 30%.',
    );
  });

  it('keeps a gain above 75% until the bottom 10%', () => {
    expect(reviewStatus(at(99), input(1.4), '2028-01').review).toBe(false);
    expect(reviewStatus(at(100), input(1.4), '2028-01').review).toBe(true);
  });

  it('flags a stock that had no score at its review', () => {
    const status = reviewStatus(at(null), input(), '2028-01');
    expect(status).toMatchObject({ review: true, why: 'no-score' });
    expect(reviewText(status)).toBe('Review: no score at the Dec 2027 month-end.');
  });

  it("can't judge without a month-end saved for the month before", () => {
    const status = reviewStatus([], input(), '2028-01');
    expect(status).toMatchObject({ due: true, review: false, check: null });
    expect(reviewText(status)).toBe(
      'Its yearly review is this month, but no month-end rank was saved for December 2027.',
    );
    expect(reviewStatus(undefined, input(), '2028-01').review).toBe(false);
  });

  it('never reviews a financial company', () => {
    const status = reviewStatus(at(null), { ...input(), financial: true }, '2028-01');
    expect(status).toMatchObject({ due: false, review: false, financial: true });
    expect(reviewText(status)).toBe(
      "Financial companies aren't ranked, so it has no yearly review.",
    );
  });
});

describe('shortMonth', () => {
  it('is a short month and the year', () => {
    expect(shortMonth('2026-11')).toBe('Nov 2026');
  });
});
