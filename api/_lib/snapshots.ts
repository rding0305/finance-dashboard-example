/**
 * The nightly month-end snapshot (src/lib/snapshots.ts): every watched stock's stored figures,
 * saved as one encrypted `snapshot` record for the month, replaced each night. Its month is also
 * stored in the clear so the read API can fetch only the last few.
 *
 * Watched stocks only: they're the list the live factor score ranks, so a month-end's "#k of N"
 * means the same as today's. A stock you hold stays on the watchlist while you hold it.
 */
import { BENCHMARK } from '../../src/lib/record.js';
import { watchRecordSchema } from '../../src/lib/shares.js';
import {
  snapshotMonth,
  snapshotRecordSchema,
  snapshotStock,
  upgradeSnapshot,
  type SnapshotRecord,
} from '../../src/lib/snapshots.js';
import { readMarketData } from './factors.js';
import { quoteRecordSchema } from './quotes.js';
import type { RecordStore } from './store.js';

export interface SnapshotDeps {
  store: RecordStore;
  now: () => Date;
  /** The record id for a month (HMAC, like every other id). */
  snapshotId: (month: string) => string;
}

/** Saves this month's snapshot; nothing when no watched stock has a quote yet. */
export async function saveSnapshot(deps: SnapshotDeps): Promise<{ stocks: number }> {
  const [watches, quotes] = await Promise.all([
    deps.store.list('watch', watchRecordSchema),
    deps.store.list('quote', quoteRecordSchema),
  ]);
  const watched = new Set(watches.map((w) => w.data.ticker));
  const stocks = quotes
    .map((q) => q.data)
    .filter((q) => watched.has(q.ticker))
    .sort((a, b) => a.ticker.localeCompare(b.ticker))
    .map(snapshotStock);
  if (stocks.length === 0) return { stocks: 0 };
  const now = deps.now();
  const month = snapshotMonth(now);
  const data: SnapshotRecord = { month, takenAt: now.toISOString(), stocks };
  await deps.store.put('snapshot', { id: deps.snapshotId(month), data, month });
  return { stocks: stocks.length };
}

/**
 * Brings saved month-ends up to their month's last close, for every stock whose stored quote now
 * has figures as of that close (upgradeSnapshot). Run after each nightly save and after a manual
 * refresh, so a month-end settles as prices come in over the nights after it. The same pass
 * gives a finished month VOO's return for it, from the stored market data, once that is in.
 */
export async function upgradeMonthEnds(deps: SnapshotDeps): Promise<{ upgraded: number }> {
  const quotes = (await deps.store.list('quote', quoteRecordSchema)).map((q) => q.data);
  const months = [...new Set(quotes.flatMap((q) => (q.monthEnd ? [q.monthEnd.month] : [])))];
  if (months.length === 0) return { upgraded: 0 };
  const saved = await deps.store.list('snapshot', snapshotRecordSchema, { months });
  const market = await readMarketData(deps.store).catch(() => null);
  let upgraded = 0;
  for (const { data } of saved) {
    const settled = upgradeSnapshot(data, quotes) ?? data;
    const benchmark = market?.market[data.month];
    const withTotal =
      benchmark !== undefined && settled.benchmarkReturn !== benchmark
        ? { ...settled, benchmarkReturn: benchmark }
        : settled;
    // The benchmark's own quote gives the month on price alone (the after-tax record taxes the
    // rest as dividends).
    const fund = quotes.find((q) => q.ticker === BENCHMARK)?.monthEnd;
    const price = fund?.month === data.month ? (fund.priceReturn ?? undefined) : undefined;
    const next =
      price !== undefined && withTotal.benchmarkPriceReturn !== price
        ? { ...withTotal, benchmarkPriceReturn: price }
        : withTotal;
    if (next === data) continue;
    upgraded += next.stocks.filter((s, i) => s !== data.stocks[i]).length;
    await deps.store.put('snapshot', {
      id: deps.snapshotId(next.month),
      data: next,
      month: next.month,
    });
  }
  return { upgraded };
}
