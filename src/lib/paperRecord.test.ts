import { describe, expect, it } from 'vitest';
import { addMonths } from './dates.js';
import { paperRecord, paperRecordSchema, settled } from './paperRecord.js';
import type { SnapshotRecord, SnapshotStock } from './snapshots.js';

// Thirty-eight ranked stocks in nine sectors, best first, and one bank. With four to a sector,
// the fifteen bought at the start are TA to TD, EA to ED, HA to HD and IA to IC: ranks 1 to 17,
// all inside the top half (19).
const SIC: Record<string, number> = {
  T: 7372,
  E: 1311,
  H: 2834,
  I: 3500,
  M: 1040,
  C: 4813,
  U: 4911,
  S: 2000,
  D: 5812,
};
const RANKED = [
  ...['TA', 'TB', 'TC', 'TD', 'TE', 'TF'],
  ...['EA', 'EB', 'EC', 'ED'],
  ...['HA', 'HB', 'HC', 'HD'],
  ...['IA', 'IB', 'IC', 'ID'],
  ...['MA', 'MB', 'MC', 'MD'],
  ...['CA', 'CB', 'CC', 'CD'],
  ...['UA', 'UB', 'UC', 'UD'],
  ...['SA', 'SB', 'SC', 'SD'],
  ...['DA', 'DB', 'DC', 'DD'],
];
const FIRST_FIFTEEN = [
  ...['TA', 'TB', 'TC', 'TD'],
  ...['EA', 'EB', 'EC', 'ED'],
  ...['HA', 'HB', 'HC', 'HD'],
  ...['IA', 'IB', 'IC'],
];

interface Tweak {
  /** A stock's level, in place of its usual one (higher ranks higher). */
  level?: Record<string, number>;
  /** Stocks with no figures, so no score. */
  unscored?: string[];
  /** Stocks that have become financial companies. */
  financial?: string[];
  /** Stocks no longer on the list. */
  gone?: string[];
  /** The month's return for each stock: [total, price]; the rest get `all`. */
  returns?: Record<string, [number, number] | null>;
  all?: [number, number];
  fund?: [number, number];
  /** Stocks still at an earlier close. */
  behind?: string[];
}

function stock(ticker: string, month: string, level: number, t: Tweak): SnapshotStock {
  const r = t.returns && ticker in t.returns ? t.returns[ticker] : (t.all ?? [0, 0]);
  const figures = {
    asOf: `${month}-28`,
    cashProfitability: level,
    cashValue: level,
    netPayoutYield: level,
    residualMomentum: level,
    momentumMonth: month,
    momentumEstimatedMonths: 0,
  };
  return {
    ticker,
    sic: t.financial?.includes(ticker) ? 6021 : (SIC[ticker.charAt(0)] ?? 6021),
    asOf: t.behind?.includes(ticker) ? `${month}-25` : `${month}-28`,
    ...(t.unscored?.includes(ticker) ? {} : { designM: figures }),
    totalReturn: r ? r[0] : null,
    priceReturn: r ? r[1] : null,
  } as unknown as SnapshotStock;
}

function monthEnd(month: string, t: Tweak = {}): SnapshotRecord {
  const tickers = [...RANKED, 'FA'].filter((x) => !t.gone?.includes(x));
  return {
    month,
    takenAt: `${addMonths(month, 1)}-01T08:00:00.000Z`,
    stocks: tickers.map((x) =>
      stock(x, month, t.level?.[x] ?? (RANKED.length - RANKED.indexOf(x)) / 100, t),
    ),
    benchmarkReturn: t.fund?.[0] ?? 0,
    benchmarkPriceReturn: t.fund?.[1] ?? 0,
  };
}

/** Month-ends in a row from a month, each with its own tweak. */
const run = (from: string, tweaks: Tweak[]) =>
  tweaks.map((t, i) => monthEnd(addMonths(from, i), t));

describe('settled', () => {
  it('waits for the month to end and its stocks to reach the last close', () => {
    const november = monthEnd('2026-11');
    expect(settled(november, '2026-11-30')).toBe(false);
    expect(settled(november, '2026-12-01')).toBe(true);
    const straggler = monthEnd('2026-11', { behind: ['MC'] });
    expect(settled(straggler, '2026-12-05')).toBe(false);
    // Six days in, the stragglers are left behind.
    expect(settled(straggler, '2026-12-06')).toBe(true);
  });
});

describe('paperRecord', () => {
  it('is null until a month-end with fifteen ranked stocks has settled', () => {
    expect(paperRecord([], '2026-12-01')).toBeNull();
    expect(paperRecord([monthEnd('2026-11')], '2026-11-30')).toBeNull();
    // A month-end from before design M ranked anything doesn't start it.
    expect(paperRecord([monthEnd('2026-10')], '2026-12-01')).toBeNull();
    const thin = monthEnd('2026-11', { unscored: RANKED.slice(14) });
    expect(paperRecord([thin], '2026-12-01')).toBeNull();
  });

  it('buys the fifteen highest-ranked at the start, four to a sector', () => {
    const r = paperRecord([monthEnd('2026-11'), monthEnd('2026-12')], '2026-12-01');
    expect(r).toMatchObject({
      start: '2026-11',
      through: '2026-11',
      months: 0,
      settling: null,
      benchmark: { growth: 1, afterTax: 1 },
      plan: { deposits: 1, value: 1, benchmark: 1, cashBps: 0, soldLast12Bps: 0 },
      ic: { quarters: [], average: null },
      stop: { applies: false, gapPoints: 0, turnoverBps: null, broken: [] },
    });
    expect(r?.designM.holdings.map((h) => h.ticker).sort()).toEqual([...FIRST_FIFTEEN].sort());
    expect(r?.designM.holdings.every((h) => h.shareBps === 667 && h.bought === '2026-11')).toBe(
      true,
    );
    expect(r?.designM.holdings.find((h) => h.ticker === 'TA')?.sector).toBe('Technology');
    expect(r?.designM.reviews).toEqual([
      { month: '2026-11', soldBps: 0, sold: [], bought: FIRST_FIFTEEN },
    ]);
    // The plan's first dollar buys the number 1 stock.
    expect(r?.plan.holdings).toEqual([
      { ticker: 'TA', sector: 'Technology', bought: '2026-11', shareBps: 10_000, growth: 1 },
    ]);
    expect(paperRecordSchema.safeParse(r).success).toBe(true);
  });

  it('counts a month once it has settled, before tax and after', () => {
    // December: every stock up 10%, 9% of it price; VOO up 2%, 1.9% of it price.
    const snaps = run('2026-11', [{}, { all: [0.1, 0.09], fund: [0.02, 0.019] }]);
    // On January 1 one stock is still behind, so December isn't counted yet.
    const early = run('2026-11', [{}, { all: [0.1, 0.09], behind: ['CB'] }]);
    expect(paperRecord(early, '2027-01-02')).toMatchObject({ months: 0, settling: '2026-12' });

    const r = paperRecord(snaps, '2027-01-02');
    expect(r).toMatchObject({ start: '2026-11', through: '2026-12', months: 1, settling: null });
    expect(r?.benchmark).toEqual({ growth: 1.02, afterTax: 1.017 });
    expect(r?.designM.growth).toBe(1.1);
    // The 1% dividend keeps 85%: 1.09 + 0.0085 = 1.0985 on a cost of 1.0085. Selling it all
    // taxes the 0.09 gain: 1.0985 − 0.0135.
    expect(r?.designM.afterTax).toBe(1.085);
    expect(r?.stop).toMatchObject({ gapPoints: 8, applies: false });
    // The plan: $1 in TA grew to $1.10, then $1 bought TB. In VOO: $1.02 and $1.
    expect(r?.plan).toMatchObject({ deposits: 2, value: 2.1, benchmark: 2.02 });
    expect(r?.plan.holdings.map((h) => [h.ticker, h.shareBps, h.growth])).toEqual([
      ['TA', 5238, 1.1],
      ['TB', 4762, 1],
    ]);
  });

  it('stops at a gap in the month-ends', () => {
    const snaps = [monthEnd('2026-11'), monthEnd('2026-12'), monthEnd('2027-02')];
    expect(paperRecord(snaps, '2027-06-01')).toMatchObject({ through: '2026-12', months: 1 });
    // VOO's return for a month not in yet stops it too.
    const noFund = monthEnd('2026-12');
    delete noFund.benchmarkReturn;
    expect(paperRecord([monthEnd('2026-11'), noFund], '2027-06-01')).toMatchObject({
      through: '2026-11',
      settling: '2026-12',
    });
  });

  it('reviews each September by the registered rules', () => {
    const september: Tweak = {
      all: [0.1, 0.1],
      // TA has fallen to the bottom, EA is now a bank, HA has no figures, IA is off the list.
      level: { TA: -1 },
      financial: ['EA'],
      unscored: ['HA'],
      gone: ['IA'],
    };
    const snaps = run('2027-08', [{}, september, { ...september, all: [0, 0] }]);
    const r = paperRecord(snaps, '2027-11-15');
    expect(r).toMatchObject({ start: '2027-08', through: '2027-10', months: 2 });
    const review = r?.designM.reviews[1];
    expect(review?.month).toBe('2027-09');
    expect(review?.sold).toEqual([
      { ticker: 'TA', why: 'out of the top half' },
      { ticker: 'EA', why: 'now a financial company' },
      { ticker: 'HA', why: 'no score' },
      { ticker: 'IA', why: 'no longer on the list' },
    ]);
    // With TA sold there is room for one more technology stock: TE, not TF. Then the next ranks.
    expect(review?.bought).toEqual(['TE', 'ID', 'MA', 'MB']);
    // IA had no price in September, so it sat at its last value: sold $4.30 of $16.40.
    expect(review?.soldBps).toBe(2622);
    expect(r?.designM.asCash).toEqual([{ ticker: 'IA', from: '2027-09' }]);
    expect(r?.designM.holdings).toHaveLength(15);
    expect(r?.designM.holdings.filter((h) => h.bought === '2027-09').map((h) => h.ticker)).toEqual([
      'ID',
      'MA',
      'MB',
      'TE',
    ]);
    // Holdings kept are left alone: eleven at 1.1 ÷ 15 each, four sharing the 4.3 ÷ 15 sold.
    expect(r?.designM.growth).toBe(1.093333);
    expect(r?.stop.turnoverBps).toBe(2622);
    // October isn't a review month: nothing more is sold.
    expect(r?.designM.reviews).toHaveLength(2);
  });

  it('taxes a gain when sold and carries a loss forward', () => {
    // August to September: TA up 50% and then out of the top half; everything else flat.
    const snaps = run('2027-08', [
      {},
      { returns: { TA: [0.5, 0.5] }, level: { TA: -1 } },
      { level: { TA: -1 } },
    ]);
    const r = paperRecord(snaps, '2027-11-15');
    // $1 ÷ 15 grew by half: a gain of 1 ÷ 30, taxed at 15%.
    expect(r?.designM.growth).toBe(1.033333);
    expect(r?.designM.afterTax).toBe(1.028333);
  });

  it('measures the ranking each quarter-end against the next three months', () => {
    // After December, each stock's return follows its rank exactly, in each of three months.
    const byRank = Object.fromEntries(
      RANKED.map((t, i): [string, [number, number]] => [t, [(RANKED.length - i) / 1000, 0]]),
    );
    const snaps = run('2026-11', [{}, {}, { returns: byRank }, { returns: byRank }, {}]);
    // January and February are in, March isn't: no quarter yet.
    expect(paperRecord(snaps.slice(0, 4), '2027-03-10')?.ic).toEqual({
      quarters: [],
      average: null,
    });
    const r = paperRecord(snaps, '2027-04-10');
    expect(r?.ic).toEqual({ quarters: [{ month: '2026-12', ic: 1, stocks: 38 }], average: 1 });

    // With too few stocks there is no figure for the quarter.
    const few = run('2026-11', [
      {},
      { unscored: RANKED.slice(19) },
      { returns: byRank },
      { returns: byRank },
      {},
    ]);
    expect(paperRecord(few, '2027-04-10')?.ic).toEqual({
      quarters: [{ month: '2026-12', ic: null, stocks: 19 }],
      average: null,
    });
  });

  it('runs the plan as traded: a stock a month, a yearly review, then top-ups', () => {
    // Flat prices for sixteen month-ends. At the fourteenth, TA (bought first) is reviewed and
    // has fallen out of the top half.
    const tweaks: Tweak[] = Array.from({ length: 16 }, (_, i) =>
      i >= 13 ? { level: { TA: -1 } } : {},
    );
    const snaps = run('2026-11', tweaks);
    const at = (count: number) => paperRecord(snaps.slice(0, count), '2029-01-01')?.plan;

    // Thirteen month-ends: thirteen stocks, a dollar each.
    expect(at(13)).toMatchObject({ deposits: 13, value: 13, benchmark: 13, soldLast12Bps: 0 });
    expect(at(13)?.holdings).toHaveLength(13);

    // The fourteenth: TA is sold, its dollar buys one new stock and the month's dollar another.
    const fourteenth = at(14);
    expect(fourteenth?.holdings).toHaveLength(14);
    expect(fourteenth?.holdings.some((h) => h.ticker === 'TA')).toBe(false);
    // $1 sold of $14.
    expect(fourteenth?.soldLast12Bps).toBe(714);

    // The fifteenth fills the last place; the sixteenth tops up the smallest holding still in
    // the top half, the first by name among equals.
    expect(at(15)?.holdings).toHaveLength(15);
    const sixteenth = at(16);
    expect(sixteenth).toMatchObject({ deposits: 16, value: 16, cashBps: 0 });
    expect(sixteenth?.holdings).toHaveLength(15);
    expect(sixteenth?.holdings[0]).toMatchObject({ shareBps: 1250, growth: 1 });
  });

  it('applies the stop rules only after five live years', () => {
    // VOO up 1% a month and every stock flat, for 61 month-ends.
    const tweaks: Tweak[] = Array.from({ length: 61 }, () => ({ fund: [0.01, 0.01] }));
    const snaps = run('2026-11', tweaks);
    const short = paperRecord(snaps.slice(0, 60), '2032-06-01');
    expect(short?.months).toBe(59);
    expect(short?.stop).toMatchObject({ applies: false, broken: [] });
    expect(short?.stop.gapPoints).toBeLessThan(-15);

    const r = paperRecord(snaps, '2032-06-01');
    expect(r?.months).toBe(60);
    // 1.01 to the 60th is 1.8167: design M, flat, trails by 81.67 points.
    expect(r?.stop).toEqual({ applies: true, gapPoints: -81.67, turnoverBps: 0, broken: ['gap'] });
    expect(r?.designM.reviews.map((x) => x.month)).toEqual([
      '2026-11',
      '2027-09',
      '2028-09',
      '2029-09',
      '2030-09',
      '2031-09',
    ]);
    expect(paperRecordSchema.safeParse(r).success).toBe(true);
  });
});
