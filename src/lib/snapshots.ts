/**
 * Month-end snapshots: the figures behind the factor score for every stock on the watchlist (the
 * list the live score ranks), as they stood at the end of each month. The nightly sync saves one
 * record per month, replacing it each night, so the run early on the 1st leaves the month that
 * just ended (docs/SHARES_SPEC.md, "Month-end ranks and the Review rule"). Only figures are saved, never scores: the browser
 * ranks each month again under your current settings. Pure; shared by the API and the browser.
 */
import { z } from 'zod';
import { isoDateSchema, monthSchema } from './commonSchemas.js';
import { addMonths, monthOf, todayIn } from './dates.js';
import {
  designMValuesSchema,
  quoteSummarySchema,
  tickerSchema,
  type DesignMValues,
  type QuoteSummary,
} from './shares.js';

/** Months of snapshots the read API sends: the current one and the 12 before it. */
export const SNAPSHOT_MONTHS_SENT = 13;

/** One stock's figures at a month's end: what factorScores reads, and the close they run to. */
export const snapshotStockSchema = z.object({
  ticker: tickerSchema,
  sic: quoteSummarySchema.shape.sic,
  /** The trading day of the close behind the price figures. */
  asOf: isoDateSchema,
  history: quoteSummarySchema.shape.history,
  fundamentals: quoteSummarySchema.shape.fundamentals,
  /** Design M's four figures; absent on month-ends saved before these existed. */
  designM: designMValuesSchema.optional(),
  /**
   * The stock's total return over the month (0.021 is 2.1%). It arrives once the month is over
   * and the stock's prices are next fetched; absent until then, and on month-ends saved before
   * these existed.
   */
  totalReturn: z.number().nullable().optional(),
  /** The month on price alone; with `totalReturn`, it gives the dividend. Arrives the same way. */
  priceReturn: z.number().nullable().optional(),
});
export type SnapshotStock = z.infer<typeof snapshotStockSchema>;

export const snapshotRecordSchema = z.object({
  month: monthSchema,
  /** When the nightly run saved it: once the month is over, its last run's time. */
  takenAt: z.iso.datetime(),
  stocks: z.array(snapshotStockSchema).max(1000),
  /** VOO's total return over the month, once the month is over: what the live record compares with. */
  benchmarkReturn: z.number().optional(),
  /** VOO's return over the month on price alone, once its own quote has the month's figures. */
  benchmarkPriceReturn: z.number().optional(),
});
export type SnapshotRecord = z.infer<typeof snapshotRecordSchema>;

/**
 * The month a nightly run saves under: that of the day before the run in New York time. The run
 * starts at 08:00 UTC (3 or 4 a.m. in New York), after the last close it can see, so the run early
 * on December 1 saves November's month-end.
 */
export function snapshotMonth(now: Date): string {
  return monthOf(todayIn(new Date(now.getTime() - 24 * 60 * 60 * 1000)));
}

/** The months the read API sends, oldest first. */
export function snapshotMonthsSent(now: Date): string[] {
  const current = monthOf(todayIn(now));
  return Array.from({ length: SNAPSHOT_MONTHS_SENT }, (_, i) =>
    addMonths(current, i - SNAPSHOT_MONTHS_SENT + 1),
  );
}

/**
 * A month-end with each stock brought to the month's last close where its quote now has that
 * (QuoteSummary.monthEnd): prices arrive for only some stocks each night, so on the night a month
 * ends most of the list is a close or two behind, and catches up here as it's fetched over the
 * next few nights. Only stocks already in the snapshot are touched: the list is the watchlist as
 * it stood at the month's end. Null when nothing changes.
 */
export function upgradeSnapshot(
  record: SnapshotRecord,
  quotes: readonly Pick<QuoteSummary, 'ticker' | 'sic' | 'monthEnd'>[],
): SnapshotRecord | null {
  const byTicker = new Map(quotes.map((q) => [q.ticker, q]));
  const stocks = record.stocks.map((s): SnapshotStock => {
    const q = byTicker.get(s.ticker);
    const m = q?.monthEnd;
    if (m?.month !== record.month || m.asOf < s.asOf) return s;
    const next: SnapshotStock = {
      ticker: s.ticker,
      sic: q?.sic ?? s.sic,
      asOf: m.asOf,
      history: m.history,
      fundamentals: m.fundamentals,
      ...(m.designM ? { designM: m.designM } : {}),
      ...(m.totalReturn === undefined ? {} : { totalReturn: m.totalReturn }),
      ...(m.priceReturn === undefined ? {} : { priceReturn: m.priceReturn }),
    };
    return JSON.stringify(next) === JSON.stringify(s) ? s : next;
  });
  return stocks.some((s, i) => s !== record.stocks[i]) ? { ...record, stocks } : null;
}

/** What a month-end's ranks stand on: its latest close, and how many stocks are at it. */
export interface SnapshotBasis {
  month: string;
  /** The latest close any stock in it is at: the month's last trading day once one is fetched. */
  latestClose: string;
  atLatest: number;
  total: number;
}

export function snapshotBasis(record: SnapshotRecord): SnapshotBasis | null {
  const latestClose = record.stocks.reduce((d, s) => (s.asOf > d ? s.asOf : d), '');
  if (!latestClose) return null;
  return {
    month: record.month,
    latestClose,
    atLatest: record.stocks.filter((s) => s.asOf === latestClose).length,
    total: record.stocks.length,
  };
}

/** The four figures without their workings: what a month-end keeps. */
export function designMValues(f: DesignMValues): DesignMValues {
  return {
    asOf: f.asOf,
    cashProfitability: f.cashProfitability,
    cashValue: f.cashValue,
    netPayoutYield: f.netPayoutYield,
    residualMomentum: f.residualMomentum,
    momentumMonth: f.momentumMonth,
    momentumEstimatedMonths: f.momentumEstimatedMonths,
  };
}

/** A stored quote's figures as a snapshot keeps them. */
export function snapshotStock(
  q: Pick<QuoteSummary, 'ticker' | 'sic' | 'asOf' | 'history' | 'fundamentals' | 'designM'>,
): SnapshotStock {
  return {
    ticker: q.ticker,
    sic: q.sic ?? null,
    asOf: q.asOf,
    history: q.history,
    fundamentals: q.fundamentals,
    ...(q.designM ? { designM: designMValues(q.designM) } : {}),
  };
}
