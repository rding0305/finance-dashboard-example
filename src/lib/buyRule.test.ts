import { describe, expect, it } from 'vitest';
import {
  buyPlan,
  MAX_PURCHASE_BPS,
  MAX_STOCKS,
  SECTOR_CAP,
  UNKNOWN_SECTOR,
  type HeldStock,
  type RankedStock,
} from './buyRule';

/** Thirty ranked stocks, R01 the best: the first six are Energy, then sectors in turn. */
const SECTORS = ['Health care', 'Technology', 'Industrials', 'Consumer staples', 'Materials'];
const ranked: RankedStock[] = Array.from({ length: 30 }, (_, i) => ({
  ticker: `R${String(i + 1).padStart(2, '0')}`,
  rank: i + 1,
  score: 95 - i,
  sector: i < 6 ? 'Energy' : (SECTORS[i % SECTORS.length] ?? null),
}));
const hold = (ticker: string, worthCents: number | null = 30_000): HeldStock => ({
  ticker,
  sector: ranked.find((r) => r.ticker === ticker)?.sector ?? null,
  worthCents,
});
const base = { ranked, scored: 30, amountCents: null, holdingsCents: 0, split: true };
const tickers = (plan: ReturnType<typeof buyPlan>) =>
  plan.kind === 'buy' ? plan.picks.map((p) => p.ticker) : [];

describe('the registered figures', () => {
  it('are 15 stocks, 4 a sector and 2.5% a purchase', () => {
    expect([MAX_STOCKS, SECTOR_CAP, MAX_PURCHASE_BPS]).toEqual([15, 4, 250]);
  });
});

describe('buying a stock you do not hold', () => {
  it('takes the best-ranked stock when nothing is held', () => {
    const plan = buyPlan({ ...base, held: [] });
    expect(plan).toMatchObject({ kind: 'buy', mode: 'new', passed: [], wanted: 1 });
    expect(tickers(plan)).toEqual(['R01']);
  });

  it('passes over what you hold', () => {
    expect(tickers(buyPlan({ ...base, held: [hold('R01'), hold('R02')] }))).toEqual(['R03']);
  });

  it('passes over a stock whose sector already has four, and says which', () => {
    const held = ['R01', 'R02', 'R03', 'R04'].map((t) => hold(t));
    const plan = buyPlan({ ...base, held });
    // R05 and R06 are Energy too: the first that fits is R07.
    expect(tickers(plan)).toEqual(['R07']);
    expect(plan).toMatchObject({
      passed: [
        { ticker: 'R05', rank: 5, sector: 'Energy' },
        { ticker: 'R06', rank: 6, sector: 'Energy' },
      ],
    });
  });

  it('counts the picks themselves towards the sector cap, as the test did', () => {
    // A large amount on small holdings: six stocks wanted. Four Energy, then the cap bites.
    const plan = buyPlan({ ...base, held: [], amountCents: 150_000, holdingsCents: 850_000 });
    expect(plan).toMatchObject({ wanted: 6, capCents: 25_000 });
    expect(tickers(plan)).toEqual(['R01', 'R02', 'R03', 'R04', 'R07', 'R08']);
    expect(plan.kind === 'buy' && plan.passed.map((p) => p.ticker)).toEqual(['R05', 'R06']);
  });

  it('puts a stock with no known sector in a group of its own', () => {
    const odd: RankedStock[] = ranked.map((r) => ({ ...r, sector: null }));
    const held = ['R01', 'R02', 'R03', 'R04'].map((t): HeldStock => ({
      ticker: t,
      sector: null,
      worthCents: 1,
    }));
    const plan = buyPlan({ ...base, ranked: odd, held });
    // Four with no sector are held: nothing else without a sector fits.
    expect(plan).toEqual({ kind: 'none', why: 'nothing-fits' });
    const one = buyPlan({ ...base, ranked: odd, held: [] });
    expect(one.kind === 'buy' && one.picks[0]?.sector).toBe(UNKNOWN_SECTOR);
  });

  it('says so when nothing has a rank', () => {
    expect(buyPlan({ ...base, ranked: [], held: [] })).toEqual({ kind: 'none', why: 'no-ranks' });
  });
});

describe('the 2.5% line', () => {
  it('leaves a small amount whole', () => {
    // $1,400 into $60,000: 2.5% of $61,400 is $1,535.
    const plan = buyPlan({ ...base, held: [], amountCents: 140_000, holdingsCents: 6_000_000 });
    expect(plan).toMatchObject({ wanted: 1, capCents: 153_500 });
    expect(plan.kind === 'buy' && plan.picks).toMatchObject([
      { ticker: 'R01', amountCents: 140_000 },
    ]);
  });

  it('splits a larger amount in equal parts, to the cent', () => {
    // $1,446.31 into $12,132.48: 2.5% of $13,578.79 is $339.46, so five stocks.
    const plan = buyPlan({
      ...base,
      held: [],
      amountCents: 144_631,
      holdingsCents: 1_213_248,
    });
    expect(plan).toMatchObject({ wanted: 5, capCents: 33_946 });
    const amounts = plan.kind === 'buy' ? plan.picks.map((p) => p.amountCents) : [];
    expect(amounts).toEqual([28_927, 28_926, 28_926, 28_926, 28_926]);
    expect(amounts.reduce((n, a) => (n ?? 0) + (a ?? 0), 0)).toBe(144_631);
  });

  it('never asks for more new stocks than there are places left', () => {
    const held = ranked.slice(6, 19).map((r) => hold(r.ticker));
    expect(held).toHaveLength(13);
    const plan = buyPlan({ ...base, held, amountCents: 300_000, holdingsCents: 1_000_000 });
    // Ten wanted, two places left: the two best that fit, half each.
    expect(plan).toMatchObject({ wanted: 10 });
    expect(plan.kind === 'buy' && plan.picks.map((p) => [p.ticker, p.amountCents])).toEqual([
      ['R01', 150_000],
      ['R02', 150_000],
    ]);
  });

  it('gives no amounts when none was typed', () => {
    const plan = buyPlan({ ...base, held: [], holdingsCents: 500_000 });
    expect(plan).toMatchObject({ capCents: null, wanted: 1 });
    expect(plan.kind === 'buy' && plan.picks[0]?.amountCents).toBeNull();
  });
});

describe('with 15 stocks held', () => {
  const fifteen = ranked.slice(0, 15).map((r, i) => hold(r.ticker, 30_000 + i * 1_000));

  it('tops up the smallest holding still in the top half', () => {
    // R03 is the smallest; all fifteen are in the top half of 30.
    const held = fifteen.map((h) => (h.ticker === 'R03' ? { ...h, worthCents: 5_000 } : h));
    const plan = buyPlan({ ...base, held, amountCents: 20_000, holdingsCents: 5_000_000 });
    expect(plan).toMatchObject({ kind: 'buy', mode: 'top-up' });
    expect(plan.kind === 'buy' && plan.picks).toMatchObject([
      { ticker: 'R03', amountCents: 20_000 },
    ]);
  });

  it('skips a holding outside the top half, however small', () => {
    // R20 is rank 20 of 30: outside the top 15.
    const held = [...fifteen.slice(0, 14), hold('R20', 1_000)];
    const plan = buyPlan({ ...base, held });
    expect(tickers(plan)).toEqual(['R01']);
  });

  it('splits a larger amount across the smallest holdings', () => {
    const plan = buyPlan({ ...base, held: fifteen, amountCents: 100_000, holdingsCents: 900_000 });
    expect(plan).toMatchObject({ wanted: 4, mode: 'top-up' });
    expect(tickers(plan)).toEqual(['R01', 'R02', 'R03', 'R04']);
  });

  it('says so when no holding is in the top half', () => {
    const held = ranked.slice(15, 30).map((r) => hold(r.ticker));
    expect(buyPlan({ ...base, held })).toEqual({ kind: 'none', why: 'none-in-top-half' });
  });
});

describe("an ordinary month's cash", () => {
  it('buys one stock, however large it is beside your holdings', () => {
    // $1,446.31 into $12,132.48 would be five stocks if split.
    const plan = buyPlan({
      ...base,
      held: [],
      amountCents: 144_631,
      holdingsCents: 1_213_248,
      split: false,
    });
    expect(plan).toMatchObject({ kind: 'buy', mode: 'new', wanted: 1 });
    expect(plan.kind === 'buy' && plan.picks).toMatchObject([
      { ticker: 'R01', amountCents: 144_631 },
    ]);
  });

  it('tops up one holding when 15 are held', () => {
    const held = ranked.slice(0, 15).map((r, i) => hold(r.ticker, 30_000 + i * 1_000));
    const plan = buyPlan({
      ...base,
      held,
      amountCents: 100_000,
      holdingsCents: 900_000,
      split: false,
    });
    expect(plan).toMatchObject({ mode: 'top-up', wanted: 1 });
    expect(tickers(plan)).toEqual(['R01']);
  });
});

describe('stocks held some other way', () => {
  it('are never picked, and count towards nothing', () => {
    const plan = buyPlan({ ...base, held: [], heldElsewhere: new Set(['R01', 'R02']) });
    expect(tickers(plan)).toEqual(['R03']);
    // Four Energy stocks can still be bought: the two held elsewhere aren't counted.
    const many = buyPlan({
      ...base,
      held: [],
      heldElsewhere: new Set(['R01', 'R02']),
      amountCents: 150_000,
      holdingsCents: 850_000,
    });
    expect(tickers(many)).toEqual(['R03', 'R04', 'R05', 'R06', 'R07', 'R08']);
  });
});
