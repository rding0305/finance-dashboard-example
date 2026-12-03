import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SnapshotRecord } from '../../src/lib/snapshots.js';
import { loadKeyring, recordId } from './crypto.js';
import { MemoryBackend } from './memoryBackend.js';
import { readPaperRecord, savePaperRecord } from './paper.js';
import { RecordStore } from './store.js';

const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});

/** Sixteen ranked stocks, a sector each four, at one month-end. */
function monthEnd(month: string, extra: Partial<SnapshotRecord> = {}): SnapshotRecord {
  const sics = [7372, 1311, 2834, 3500];
  return {
    month,
    takenAt: '2026-12-01T08:00:30.000Z',
    stocks: Array.from({ length: 16 }, (_, i) => {
      const level = (16 - i) / 100;
      return {
        ticker: `S${String.fromCharCode(65 + i)}`,
        sic: sics[i % 4] ?? null,
        asOf: `${month}-28`,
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
        designM: {
          asOf: `${month}-28`,
          cashProfitability: level,
          cashValue: level,
          netPayoutYield: level,
          residualMomentum: level,
          momentumMonth: month,
          momentumEstimatedMonths: 0,
        },
        totalReturn: 0.05,
        priceReturn: 0.05,
      };
    }),
    ...extra,
  };
}

describe('the paper record, stored', () => {
  it('is worked out from every saved month-end, however old, and read back', async () => {
    const clock = { now: new Date('2026-11-30T08:00:30Z') };
    const store = new RecordStore(new MemoryBackend(), ring, () => clock.now);
    const deps = { store, now: () => clock.now };
    const put = (data: SnapshotRecord) =>
      store.put('snapshot', {
        id: recordId(ring, 'snapshot', data.month),
        data,
        month: data.month,
      });

    // Before anything is saved there is nothing to read.
    expect(await readPaperRecord(store)).toBeNull();
    // November isn't over: the run stores that there is no record yet.
    await put(monthEnd('2026-11'));
    expect(await savePaperRecord(deps)).toEqual({ monthEnds: 1, months: null });
    expect(await readPaperRecord(store)).toBeNull();

    // Two years on, every month-end since is read, not only the last 13.
    for (let i = 1; i <= 24; i++) {
      const d = new Date(Date.UTC(2026, 10 + i, 1));
      await put(monthEnd(d.toISOString().slice(0, 7), { benchmarkReturn: 0.01 }));
    }
    clock.now = new Date('2028-12-15T08:00:30Z');
    expect(await savePaperRecord(deps)).toEqual({ monthEnds: 25, months: 24 });
    const record = await readPaperRecord(store);
    expect(record).toMatchObject({ start: '2026-11', through: '2028-11', months: 24 });
    // 5% a month for 24 months against 1%.
    expect(record?.designM.growth).toBeCloseTo(1.05 ** 24, 5);
    expect(record?.benchmark.growth).toBeCloseTo(1.01 ** 24, 5);
    expect(record?.designM.holdings).toHaveLength(15);
  });
});
