import { afterEach, describe, expect, it } from 'vitest';
import type { Bucket } from '../../lib/allocation';
import type { FactorScore } from '../../lib/factorScore';
import { GAIN_TIERS } from '../../lib/reviewRule';
import type { LotRecord, StockTotals } from '../../lib/shares';
import {
  cashFromText,
  checkIn,
  readCashText,
  readTicks,
  writeCashText,
  writeTicks,
  type CheckInInput,
} from './checkInSteps';
import type { StockReview } from './sharesModel';

afterEach(() => {
  localStorage.clear();
});

const bucket = (id: string, tickers: string[], catchAll = false): Bucket => ({
  id,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  targetBps: 5000,
  tickers,
  catchAll,
});

const total = (ticker: string, worthCents: number): StockTotals => ({
  ticker,
  lots: 1,
  sharesE4: 10_000,
  costCents: worthCents,
  worthCents,
  gainCents: 0,
  longTermLots: 0,
  untaxedLots: 0,
  next: null,
});

const lot = (
  ticker: string,
  date: string,
  sales: LotRecord['sales'] = [],
): { id: string; data: LotRecord } => ({
  id: `${ticker}-${date}`,
  data: {
    ticker,
    owner: 'p1',
    date,
    sharesE4: 20_000,
    costCents: 10_000,
    aspp: false,
    sales,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
});

const score = (rank: number, top: boolean): FactorScore =>
  ({
    score: 100 - rank,
    rank,
    missing: [],
    labels: top ? [{ label: 'Buy', tone: 'pine', kind: 'top' }] : [],
  }) as unknown as FactorScore;

const review = (fires: boolean): StockReview => ({
  status: {
    reviewMonth: '2026-11',
    due: true,
    readMonth: '2026-10',
    check: null,
    gain: null,
    tier: GAIN_TIERS[0],
    review: fires,
    why: fires ? 'rank' : null,
    financial: false,
  },
  text: fires ? 'Review: fired.' : 'Not flagged.',
});

function input(over: Partial<CheckInInput> = {}): CheckInInput {
  return {
    buckets: [bucket('core', ['VOO']), bucket('stocks', [], true)],
    totals: [total('VOO', 40_000), total('AAA', 60_000)],
    lots: [lot('VOO', '2026-06-30'), lot('AAA', '2026-06-30')],
    today: '2026-11-23',
    currentMonth: '2026-11',
    priceOf: () => 10_000,
    held: new Set(['VOO', 'AAA']),
    scores: new Map([
      ['AAA', score(3, false)],
      ['BBB', score(1, true)],
      ['CCC', score(2, true)],
    ]),
    reviewOf: () => review(false),
    holds: {},
    ...over,
  };
}

describe('checkIn', () => {
  it('sends new cash to the bucket furthest below its target', () => {
    const r = checkIn(input());
    expect(r.cash).toEqual({
      kind: 'bucket',
      name: 'Core',
      currentBps: 4000,
      targetBps: 5000,
      forStocks: false,
      empty: false,
      rule: 'furthest',
    });
    // Core names one fund: that is what the cash buys.
    expect(r.buy).toEqual({ kind: 'fund', bucket: 'Core', tickers: ['VOO'] });
    expect(r.apart).toBeNull();
    expect(r.headline).toBe('New cash goes to Core. No held stock is flagged.');
    // Not the stock bucket's month and nothing sold: the top list stays folded.
    expect(r.topOpen).toBe(false);
    expect(r.top.map((t) => t.ticker)).toEqual(['BBB', 'CCC']);
  });

  it('opens the top list when the cash goes to the bucket for individual stocks', () => {
    const r = checkIn(input({ totals: [total('VOO', 70_000), total('AAA', 30_000)] }));
    expect(r.cash).toMatchObject({ kind: 'bucket', name: 'Stocks', forStocks: true });
    expect(r.topOpen).toBe(true);
  });

  it('gives the stock the buy rule picks when the cash goes to individual stocks', () => {
    const r = checkIn(input({ totals: [total('VOO', 70_000), total('AAA', 30_000)] }));
    // AAA is the one stock held; BBB is the best-ranked stock that isn't.
    expect(r.buy).toMatchObject({ kind: 'stocks', bucket: 'Stocks', heldStocks: 1 });
    const plan = r.buy.kind === 'stocks' ? r.buy.plan : null;
    expect(plan).toMatchObject({ kind: 'buy', mode: 'new', wanted: 1, capCents: null });
    expect(plan?.kind === 'buy' && plan.picks.map((p) => p.ticker)).toEqual(['BBB']);
  });

  it("puts the whole month's cash into one stock, however large beside your holdings", () => {
    // $100 into $1,000 of holdings would be four stocks if split at 2.5%.
    const r = checkIn(
      input({ totals: [total('VOO', 70_000), total('AAA', 30_000)], amountCents: 10_000 }),
    );
    const plan = r.buy.kind === 'stocks' ? r.buy.plan : null;
    expect(plan).toMatchObject({ wanted: 1 });
    expect(plan?.kind === 'buy' && plan.picks.map((p) => [p.ticker, p.amountCents])).toEqual([
      ['BBB', 10_000],
    ]);
  });

  it('never picks a fund you hold in another bucket', () => {
    // VOO has a rank here, and is held in Core: the rule still picks from what you don't hold.
    const scores = new Map([
      ['VOO', score(1, true)],
      ['BBB', score(2, false)],
    ]);
    const r = checkIn(input({ totals: [total('VOO', 70_000), total('AAA', 30_000)], scores }));
    const plan = r.buy.kind === 'stocks' ? r.buy.plan : null;
    expect(plan?.kind === 'buy' && plan.picks.map((p) => p.ticker)).toEqual(['BBB']);
  });

  it('keeps a stock held apart out of every bucket share', () => {
    // Only BNKA is held, apart: nothing is in a bucket, so the largest target is furthest below.
    const buckets = [
      { ...bucket('core', ['VOO']), targetBps: 6000 },
      { ...bucket('stocks', [], true), targetBps: 4000 },
    ];
    const r = checkIn(
      input({
        buckets,
        apart: ['BNKA'],
        totals: [total('BNKA', 1_213_248)],
        lots: [lot('BNKA', '2026-06-30')],
        held: new Set(['BNKA']),
      }),
    );
    expect(r.cash).toEqual({
      kind: 'bucket',
      name: 'Core',
      currentBps: 0,
      targetBps: 6000,
      forStocks: false,
      empty: true,
      rule: 'furthest',
    });
    expect(r.apart).toEqual({ tickers: ['BNKA'], valueCents: 1_213_248 });
    expect(r.buy).toEqual({ kind: 'fund', bucket: 'Core', tickers: ['VOO'] });
    // Not held apart, BNKA would fill the stock bucket and Core would still be the answer; with
    // the stock bucket's month it would be counted as one of your 15.
    const counted = checkIn(
      input({
        buckets: [buckets[1] ?? bucket('stocks', [], true), buckets[0] ?? bucket('core', ['VOO'])],
        totals: [total('BNKA', 1_213_248), total('VOO', 5_000_000)],
        held: new Set(['BNKA', 'VOO']),
      }),
    );
    expect(counted.buy).toMatchObject({ kind: 'stocks', heldStocks: 1 });
    const apart = checkIn(
      input({
        buckets: [buckets[1] ?? bucket('stocks', [], true), buckets[0] ?? bucket('core', ['VOO'])],
        apart: ['BNKA'],
        totals: [total('BNKA', 1_213_248), total('VOO', 5_000_000)],
        held: new Set(['BNKA', 'VOO']),
      }),
    );
    expect(apart.buy).toMatchObject({ kind: 'stocks', heldStocks: 0 });
  });

  it('opens the top list after a sale this month, and not after an older one', () => {
    const sale = (date: string) => [{ date, sharesE4: 5_000, proceedsCents: 6_000 }];
    const sold = (date: string) =>
      checkIn(input({ lots: [lot('VOO', '2026-06-30'), lot('AAA', '2026-06-30', sale(date))] }));
    expect(sold('2026-11-03')).toMatchObject({
      topOpen: true,
      topWhy: 'You recorded a sale this month.',
    });
    expect(sold('2026-10-28').topOpen).toBe(false);
  });

  it('says so when there are no buckets, or none is below target', () => {
    const none = checkIn(input({ buckets: [] }));
    expect(none.cash).toEqual({ kind: 'no-buckets' });
    expect(none.topOpen).toBe(true);
    expect(none.headline).toBe('No held stock is flagged.');
    const even = checkIn(input({ totals: [total('VOO', 50_000), total('AAA', 50_000)] }));
    expect(even.cash).toEqual({ kind: 'on-target' });
    expect(even.headline).toBe('No bucket is below its target. No held stock is flagged.');
  });

  it('lists held stocks the rule fires on, a Hold flag last and not counted', () => {
    const r = checkIn(
      input({
        held: new Set(['VOO', 'AAA', 'ZZZ']),
        reviewOf: (t) => review(t !== 'VOO'),
        holds: { AAA: { note: 'LTCG lock' } },
      }),
    );
    expect(r.flagged.map((f) => [f.ticker, f.hold?.note])).toEqual([
      ['ZZZ', undefined],
      ['AAA', 'LTCG lock'],
    ]);
    expect(r.headline).toBe('New cash goes to Core. 1 held stock to look at.');
  });

  it('lists lots turning long-term within 90 days, soonest first, and leaves out the rest', () => {
    const r = checkIn(
      input({
        lots: [
          lot('AAA', '2026-02-20'), // long-term from Feb 21, 2027: exactly 90 days away
          lot('AAA', '2026-02-21'), // 91 days: not yet
          lot('VOO', '2025-12-31'), // 39 days
          lot('VOO', '2025-06-30'), // already long-term
          lot('BBB', '2025-12-01', [{ date: '2026-01-05', sharesE4: 20_000, proceedsCents: 1 }]),
        ],
      }),
    );
    expect(r.soon.map((l) => [l.ticker, l.date, l.days])).toEqual([
      ['VOO', '2025-12-31', 39],
      ['AAA', '2026-02-20', 90],
    ]);
    expect(r.headline).toContain('2 lots turn long-term within 90 days.');
  });

  it('leaves held stocks out of the top list', () => {
    const r = checkIn(input({ held: new Set(['VOO', 'AAA', 'BBB']) }));
    expect(r.top.map((t) => t.ticker)).toEqual(['CCC']);
  });

  it('has a line for an empty start', () => {
    const r = checkIn(
      input({ buckets: [], totals: [], lots: [], held: new Set(), scores: new Map() }),
    );
    expect(r.headline).toBe('Nothing to check yet: add a lot or watch a stock.');
  });
});

describe('ticks', () => {
  it('keeps the month’s ticks and starts a new month empty', () => {
    expect(writeTicks('2026-11', ['held', 'cash'])).toBe(true);
    // Read back in the steps' own order.
    expect(readTicks('2026-11')).toEqual(['held', 'cash']);
    expect(readTicks('2026-12')).toEqual([]);
  });

  it('reads nothing from a damaged entry', () => {
    localStorage.setItem('shares-check-in', '{"month":"2026-11","done":"all"}');
    expect(readTicks('2026-11')).toEqual([]);
    localStorage.setItem('shares-check-in', 'not json');
    expect(readTicks('2026-11')).toEqual([]);
  });
});

describe('the cash to invest', () => {
  it('reads dollars as cents, and nothing else as an amount', () => {
    expect(cashFromText('1446.31')).toBe(144_631);
    expect(cashFromText(' $2,169.40 ')).toBe(216_940);
    expect(cashFromText('')).toBeNull();
    expect(cashFromText('0')).toBeNull();
    expect(cashFromText('-5')).toBeNull();
    expect(cashFromText('lots')).toBeNull();
  });

  it('starts at the default and keeps what you last typed', () => {
    expect(readCashText()).toBe('1400');
    writeCashText('1446.31');
    expect(readCashText()).toBe('1446.31');
    // Something that isn't an amount is not kept as the starting value.
    writeCashText('abc');
    expect(readCashText()).toBe('1400');
  });
});

describe('the account the cash is in', () => {
  // Core (VOO) is at 40% of a 50% target and Stocks at 60% of 50%: Core is furthest below.
  const coreLow = { totals: [total('VOO', 40_000), total('AAA', 60_000)] };
  // Stocks at 30% of 50%: the stock bucket is the one below.
  const stocksLow = { totals: [total('VOO', 70_000), total('AAA', 30_000)] };

  it('sends Roth IRA cash to stocks while their bucket is below its target', () => {
    const r = checkIn(input({ ...stocksLow, cashIn: 'roth' }));
    expect(r.cash).toMatchObject({ name: 'Stocks', forStocks: true, rule: 'stocks-first' });
    expect(r.buy).toMatchObject({ kind: 'stocks' });
  });

  it('sends Roth IRA cash to the fund furthest below once the stocks are at their target', () => {
    const r = checkIn(input({ ...coreLow, cashIn: 'roth' }));
    expect(r.cash).toMatchObject({ name: 'Core', forStocks: false, rule: 'roth-funds' });
    expect(r.buy).toEqual({ kind: 'fund', bucket: 'Core', tickers: ['VOO'] });
  });

  it('puts Roth IRA cash into stocks first when nothing is in a bucket yet', () => {
    // Core has the larger target, but the Roth IRA is where the stocks are bought.
    const buckets = [
      { ...bucket('core', ['VOO']), targetBps: 7000 },
      { ...bucket('stocks', [], true), targetBps: 3000 },
    ];
    const none = { buckets, totals: [], lots: [], held: new Set<string>() };
    const r = checkIn(input({ ...none, cashIn: 'roth' }));
    expect(r.cash).toMatchObject({ name: 'Stocks', rule: 'stocks-first', empty: true });
    const plan = r.buy.kind === 'stocks' ? r.buy.plan : null;
    expect(plan?.kind === 'buy' && plan.picks[0]?.ticker).toBe('BBB');
    // The same cash in a taxable account buys the fund.
    const taxable = checkIn(input({ ...none, cashIn: 'taxable' }));
    expect(taxable.cash).toMatchObject({ name: 'Core', rule: 'funds-only' });
  });

  it('never sends taxable cash to stocks', () => {
    const below = checkIn(input({ ...coreLow, cashIn: 'taxable' }));
    expect(below.cash).toMatchObject({ name: 'Core', rule: 'funds-only' });
    // Only the stock bucket is below target: the taxable cash has no fund to go to.
    const r = checkIn(input({ ...stocksLow, cashIn: 'taxable' }));
    expect(r.cash).toEqual({ kind: 'funds-on-target', stockBucket: 'Stocks' });
    expect(r.buy).toEqual({ kind: 'none' });
    expect(r.headline).toBe('No fund bucket is below its target. No held stock is flagged.');
    expect(r.topOpen).toBe(false);
  });

  it('keeps the plain rule when no account is given, or no bucket is for stocks', () => {
    expect(checkIn(input(stocksLow)).cash).toMatchObject({ name: 'Stocks', rule: 'furthest' });
    const r = checkIn(
      input({
        buckets: [bucket('core', ['VOO']), bucket('tilt', ['AVUV'])],
        totals: [total('VOO', 70_000), total('AVUV', 30_000)],
        cashIn: 'roth',
      }),
    );
    expect(r.cash).toMatchObject({ name: 'Tilt', rule: 'furthest' });
  });
});

describe('lots in a Roth IRA', () => {
  it('are never listed as turning long-term', () => {
    const taxable = lot('AAA', '2026-01-15');
    const roth = lot('BBB', '2026-01-15');
    const r = checkIn(
      input({
        today: '2026-12-01',
        currentMonth: '2026-12',
        lots: [taxable, { ...roth, data: { ...roth.data, account: 'roth' } }],
      }),
    );
    expect(r.soon.map((l) => l.ticker)).toEqual(['AAA']);
  });
});
