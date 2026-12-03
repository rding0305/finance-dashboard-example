import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  snapshotBasis,
  snapshotRecordSchema,
  snapshotMonth,
  snapshotMonthsSent,
  upgradeSnapshot,
  type SnapshotRecord,
} from '../../src/lib/snapshots.js';
import { loadKeyring, recordId } from './crypto.js';
import { MemoryBackend } from './memoryBackend.js';
import type { QuoteRecord } from './quotes.js';
import { FACTORS_ID } from './factors.js';
import { saveSnapshot, upgradeMonthEnds } from './snapshots.js';
import { RecordStore } from './store.js';

const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});

function quote(ticker: string, extra: Partial<QuoteRecord> = {}): QuoteRecord {
  return {
    ticker,
    name: `${ticker} Co`,
    fetchedAt: '2026-11-30T08:00:00.000Z',
    asOf: '2026-11-27',
    closeCents: 10_000,
    yearLowCents: 8_000,
    yearHighCents: 12_000,
    returnBps: { y1: null, y3: null, y5: null },
    dividend12mCents: 0,
    pe: { now: null, avg5y: null, note: null },
    history: { prior11m: 1200, vol1y: 2500, maxDrawdown1y: -1500 },
    fundamentals: {
      asOf: '2026-09-30',
      latestBalance: '2026-09-30',
      earningsYield: 400,
      bookToMarket: 1500,
      fcfYield: 300,
      grossProfitability: 3000,
      assetGrowth: 500,
    },
    cik: 1,
    ...extra,
  };
}

function setUp(now: Date) {
  const store = new RecordStore(new MemoryBackend(), ring, () => now);
  const deps = {
    store,
    now: () => now,
    snapshotId: (month: string) => recordId(ring, 'snapshot', month),
  };
  return { store, deps };
}

describe('snapshotMonth', () => {
  it("is the month of the day before the run in New York: December 1's run saves November", () => {
    expect(snapshotMonth(new Date('2026-12-01T08:00:00Z'))).toBe('2026-11');
    expect(snapshotMonth(new Date('2026-11-30T08:00:00Z'))).toBe('2026-11');
    expect(snapshotMonth(new Date('2026-11-01T08:00:00Z'))).toBe('2026-10');
    expect(snapshotMonth(new Date('2027-01-01T08:00:00Z'))).toBe('2026-12');
  });

  it('sends this month and the 12 before it', () => {
    const months = snapshotMonthsSent(new Date('2026-11-29T12:00:00Z'));
    expect(months).toHaveLength(13);
    expect(months[0]).toBe('2025-11');
    expect(months[12]).toBe('2026-11');
  });
});

describe('saveSnapshot', () => {
  it("saves every watched stock's figures under the month, with the month in the clear", async () => {
    const now = new Date('2026-12-01T08:00:30Z');
    const { store, deps } = setUp(now);
    const watch = (ticker: string) => ({
      id: `watch${ticker.padEnd(18, 'A')}`,
      data: {
        ticker,
        addedOn: '2026-11-01',
        addedCloseCents: 40_000,
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    });
    await store.putMany('watch', [watch('MSFT'), watch('BNKA')]);
    // Held but not watched: not on the list the live score ranks, so not in the month-end.
    await store.put('lot', {
      id: 'lotAAAAAAAAAAAAAAAAAAAA',
      data: {
        ticker: 'HELD',
        owner: 'p1',
        date: '2026-03-31',
        sharesE4: 10_000,
        costCents: 15_000,
        aspp: false,
        sales: [],
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    });
    await store.putMany('quote', [
      { id: 'q1', data: quote('MSFT', { sic: 7372 }) },
      { id: 'q2', data: quote('BNKA', { sic: 6021 }) },
      { id: 'q4', data: quote('HELD') },
      // Left over from a stock no longer held or watched.
      { id: 'q3', data: quote('OLD') },
    ]);

    expect(await saveSnapshot(deps)).toEqual({ stocks: 2 });
    const saved = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.id).toBe(recordId(ring, 'snapshot', '2026-11'));
    expect(saved[0]?.data).toEqual({
      month: '2026-11',
      takenAt: '2026-12-01T08:00:30.000Z',
      stocks: [
        {
          ticker: 'BNKA',
          sic: 6021,
          asOf: '2026-11-27',
          history: quote('BNKA').history,
          fundamentals: quote('BNKA').fundamentals,
        },
        {
          ticker: 'MSFT',
          sic: 7372,
          asOf: '2026-11-27',
          history: quote('MSFT').history,
          fundamentals: quote('MSFT').fundamentals,
        },
      ],
    });
  });

  it("replaces the month's snapshot each night, and keeps an industry code not looked up as blank", async () => {
    const first = setUp(new Date('2026-11-29T08:00:00Z'));
    await first.store.put('watch', {
      id: 'watchAAAAAAAAAAAAAAAAAA',
      data: {
        ticker: 'MSFT',
        addedOn: '2026-11-01',
        addedCloseCents: 40_000,
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    });
    await first.store.put('quote', { id: 'q1', data: quote('MSFT') });
    await saveSnapshot(first.deps);
    await first.store.put('quote', {
      id: 'q1',
      data: quote('MSFT', { asOf: '2026-11-28', history: { ...quote('MSFT').history, vol1y: 9 } }),
    });
    await saveSnapshot({ ...first.deps, now: () => new Date('2026-11-30T08:00:00Z') });
    const saved = await first.store.list('snapshot', snapshotRecordSchema);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.data.takenAt).toBe('2026-11-30T08:00:00.000Z');
    expect(saved[0]?.data.stocks[0]).toMatchObject({ asOf: '2026-11-28', sic: null });
    expect(saved[0]?.data.stocks[0]?.history.vol1y).toBe(9);
  });

  it('saves nothing when no held or watched stock has a quote yet', async () => {
    const { store, deps } = setUp(new Date('2026-11-29T08:00:00Z'));
    expect(await saveSnapshot(deps)).toEqual({ stocks: 0 });
    expect(await store.list('snapshot', snapshotRecordSchema)).toEqual([]);
  });
});

describe('a month-end settling at its last close', () => {
  const NOV_END = {
    month: '2026-11',
    asOf: '2026-11-30',
    history: { prior11m: 900, vol1y: 2600, maxDrawdown1y: -1700 },
    fundamentals: quote('X').fundamentals,
  };
  const entry = (ticker: string, asOf: string) => ({
    ticker,
    sic: null,
    asOf,
    history: quote(ticker).history,
    fundamentals: quote(ticker).fundamentals,
  });
  const november: SnapshotRecord = {
    month: '2026-11',
    takenAt: '2026-12-01T08:00:30.000Z',
    // AAA was fetched on the month's last night; BBB and CCC were a close or two behind.
    stocks: [entry('AAA', '2026-11-30'), entry('BBB', '2026-11-27'), entry('CCC', '2026-11-25')],
  };

  it('says how many stocks are at the latest close', () => {
    expect(snapshotBasis(november)).toEqual({
      month: '2026-11',
      latestClose: '2026-11-30',
      atLatest: 1,
      total: 3,
    });
    expect(snapshotBasis({ ...november, stocks: [] })).toBeNull();
  });

  it("takes a stock's figures as of the month's last close once its quote has them", () => {
    const next = upgradeSnapshot(november, [
      // Fetched since, so it carries November's month-end figures.
      { ticker: 'BBB', sic: 6021, monthEnd: NOV_END },
      // Not fetched since: its month-end figures are still October's.
      { ticker: 'CCC', sic: null, monthEnd: { ...NOV_END, month: '2026-10', asOf: '2026-10-30' } },
      // Not in the snapshot: the list is the watchlist as it stood then.
      { ticker: 'NEW', sic: null, monthEnd: NOV_END },
    ]);
    expect(next?.stocks.map((s) => [s.ticker, s.asOf])).toEqual([
      ['AAA', '2026-11-30'],
      ['BBB', '2026-11-30'],
      ['CCC', '2026-11-25'],
    ]);
    expect(next?.stocks[1]).toMatchObject({ sic: 6021, history: NOV_END.history });
    expect(next && snapshotBasis(next)?.atLatest).toBe(2);
    // Nothing more to do the second time.
    expect(
      next && upgradeSnapshot(next, [{ ticker: 'BBB', sic: 6021, monthEnd: NOV_END }]),
    ).toBeNull();
  });

  it('never moves a stock back to an earlier close', () => {
    const early = { ...NOV_END, asOf: '2026-11-25' };
    expect(upgradeSnapshot(november, [{ ticker: 'AAA', sic: null, monthEnd: early }])).toBeNull();
  });

  it('is applied to the saved month-end after prices come in', async () => {
    const now = new Date('2026-12-02T08:00:30Z');
    const { store, deps } = setUp(now);
    await store.put('snapshot', {
      id: deps.snapshotId('2026-11'),
      data: november,
      month: '2026-11',
    });
    await store.putMany('quote', [
      { id: 'q1', data: quote('AAA', { asOf: '2026-11-30' }) },
      { id: 'q2', data: quote('BBB', { asOf: '2026-12-01', monthEnd: NOV_END }) },
      { id: 'q3', data: quote('CCC', { asOf: '2026-11-25' }) },
    ]);
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 1 });
    const [saved] = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(saved?.data.stocks.map((s) => s.asOf)).toEqual([
      '2026-11-30',
      '2026-11-30',
      '2026-11-25',
    ]);
    expect(saved?.data.takenAt).toBe(november.takenAt);
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 0 });
  });

  it("keeps each stock's return for the month, and adds one that arrives after its close did", async () => {
    const { store, deps } = setUp(new Date('2026-12-02T08:00:30Z'));
    await store.put('snapshot', {
      id: deps.snapshotId('2026-11'),
      data: november,
      month: '2026-11',
    });
    // AAA is already at the month's last close, but its return wasn't kept when it was saved.
    await store.putMany('quote', [
      { id: 'q1', data: quote('AAA', { monthEnd: { ...NOV_END, totalReturn: 0.0312 } }) },
      { id: 'q2', data: quote('BBB', { monthEnd: { ...NOV_END, totalReturn: null } }) },
    ]);
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 2 });
    const [saved] = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(saved?.data.stocks.map((s) => [s.ticker, s.totalReturn])).toEqual([
      ['AAA', 0.0312],
      ['BBB', null],
      ['CCC', undefined],
    ]);
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 0 });
  });

  it("gives a finished month VOO's return once the market data has it", async () => {
    const { store, deps } = setUp(new Date('2026-12-02T08:00:30Z'));
    await store.put('snapshot', {
      id: deps.snapshotId('2026-11'),
      data: november,
      month: '2026-11',
    });
    await store.put('quote', { id: 'q1', data: quote('AAA', { monthEnd: NOV_END }) });
    const market = (returns: Record<string, number>) =>
      store.put('settings', {
        id: FACTORS_ID,
        data: {
          fetchedAt: '2026-12-02T08:00:00.000Z',
          factors: { '2026-09': [1.2, -0.4, 0.3, 0.38] },
          market: returns,
        },
      });
    // The market data doesn't reach November yet: nothing to add.
    await market({ '2026-10': 0.021 });
    await upgradeMonthEnds(deps);
    const before = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(before[0]?.data.benchmarkReturn).toBeUndefined();
    await market({ '2026-10': 0.021, '2026-11': -0.0134 });
    // No stock changes, and the month still gets its benchmark.
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 0 });
    const after = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(after[0]?.data.benchmarkReturn).toBe(-0.0134);
    expect(after[0]?.data.stocks).toEqual(before[0]?.data.stocks);
  });

  it("keeps each stock's month on price alone, and VOO's from its own quote", async () => {
    const { store, deps } = setUp(new Date('2026-12-02T08:00:30Z'));
    await store.put('snapshot', {
      id: deps.snapshotId('2026-11'),
      data: november,
      month: '2026-11',
    });
    await store.putMany('quote', [
      {
        id: 'q1',
        data: quote('AAA', { monthEnd: { ...NOV_END, totalReturn: 0.0312, priceReturn: 0.0271 } }),
      },
      // The benchmark isn't watched, so it isn't in the month-end, but its quote has the month.
      {
        id: 'q2',
        data: quote('VOO', {
          monthEnd: { ...NOV_END, totalReturn: -0.0134, priceReturn: -0.0161 },
        }),
      },
    ]);
    await upgradeMonthEnds(deps);
    const [saved] = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(saved?.data.stocks.map((s) => [s.ticker, s.totalReturn, s.priceReturn])).toEqual([
      ['AAA', 0.0312, 0.0271],
      ['BBB', undefined, undefined],
      ['CCC', undefined, undefined],
    ]);
    expect(saved?.data.benchmarkPriceReturn).toBe(-0.0161);
    // A quote that has moved on to the next month doesn't touch this one.
    await store.put('quote', {
      id: 'q2',
      data: quote('VOO', { monthEnd: { ...NOV_END, month: '2026-12', priceReturn: 0.05 } }),
    });
    await upgradeMonthEnds(deps);
    const [later] = await store.list('snapshot', snapshotRecordSchema, { months: ['2026-11'] });
    expect(later?.data.benchmarkPriceReturn).toBe(-0.0161);
  });

  it('does nothing when no month-end is saved for the month, or no quote has figures for one', async () => {
    const { store, deps } = setUp(new Date('2026-12-02T08:00:30Z'));
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 0 });
    await store.put('quote', { id: 'q2', data: quote('BBB', { monthEnd: NOV_END }) });
    expect(await upgradeMonthEnds(deps)).toEqual({ upgraded: 0 });
  });
});

describe('design M figures in a month-end', () => {
  const figures = {
    asOf: '2026-11-27',
    cashProfitability: 0.264,
    cashValue: 0.33,
    netPayoutYield: 0.063462,
    residualMomentum: -1.4,
    momentumMonth: '2026-11',
    momentumEstimatedMonths: 2,
  };

  it('keeps the four figures without their workings', async () => {
    const now = new Date('2026-11-28T08:00:00Z');
    const { store, deps } = setUp(now);
    const q = quote('AAA', { designM: { ...figures, workings: { close: 40, marketValue: 4e9 } } });
    await store.put('watch', {
      id: 'watchAAA',
      data: {
        ticker: 'AAA',
        addedOn: '2026-11-01',
        addedCloseCents: null,
        createdAt: '2026-11-01T12:00:00.000Z',
      },
    });
    await store.put('quote', { id: recordId(ring, 'quote', 'AAA'), data: q });
    await saveSnapshot(deps);
    const [saved] = await store.list('snapshot', snapshotRecordSchema);
    expect(saved?.data.stocks[0]?.designM).toEqual(figures);
  });

  it("takes a month-end's figures once the stock's quote has them at the month's last close", () => {
    const record: SnapshotRecord = {
      month: '2026-11',
      takenAt: '2026-12-01T08:00:00.000Z',
      stocks: [
        {
          ticker: 'AAA',
          sic: null,
          asOf: '2026-11-27',
          history: { prior11m: 1, vol1y: 2, maxDrawdown1y: -3 },
          fundamentals: quote('AAA').fundamentals,
        },
      ],
    };
    const atClose = { ...figures, asOf: '2026-11-30' };
    const next = upgradeSnapshot(record, [
      {
        ticker: 'AAA',
        sic: null,
        monthEnd: {
          month: '2026-11',
          asOf: '2026-11-30',
          history: { prior11m: 1, vol1y: 2, maxDrawdown1y: -3 },
          fundamentals: quote('AAA').fundamentals,
          designM: atClose,
        },
      },
    ]);
    expect(next?.stocks[0]).toMatchObject({ asOf: '2026-11-30', designM: atClose });
  });
});
