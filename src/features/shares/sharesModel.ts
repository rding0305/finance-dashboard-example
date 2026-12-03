/**
 * Everything the Shares views work from, computed once from the app's data and this browser's
 * settings: prices, lots, design M's score and rank of every watched stock, each one's
 * month-ends, the yearly review's working for held stocks, Hold flags and the allocation buckets.
 * Check-in, Holdings, Watchlist and a stock's own page all read this, so they can't disagree.
 */
import { useState } from 'react';
import type { DataResponse } from '../../lib/dataSchemas';
import { monthOf, todayIn } from '../../lib/dates';
import {
  factorScores,
  SIGNAL_NAMES,
  type FactorScore,
  type FactorSettings,
} from '../../lib/factorScore';
import { isFinancial } from '../../lib/fundamentals';
import {
  monthEnds,
  reviewStatus,
  reviewText,
  type MonthEnd,
  type ReviewStatus,
} from '../../lib/reviewRule';
import {
  lotNow,
  lotsInView,
  sharesLeft,
  totalsByStock,
  type LotRecord,
  type QuoteSummary,
  type StockTotals,
  type WatchRecord,
} from '../../lib/shares';
import { snapshotBasis, type SnapshotBasis } from '../../lib/snapshots';
import { useAppData } from '../../app/dataContext';
import { useView } from '../../app/viewContext';
import { readFactorSettings, writeFactorSettings } from './factorSettings';
import { readHolds, withHold, writeHolds, type Holds } from './holds';

export interface StockReview {
  status: ReviewStatus;
  text: string;
}

export interface SharesModel {
  data: DataResponse;
  today: string;
  currentMonth: string;
  quotes: ReadonlyMap<string, QuoteSummary>;
  priceOf: (ticker: string) => number | null;
  /** Lots of the person chosen at the top (everyone's in Combined). */
  lots: readonly { id: string; data: LotRecord }[];
  /** One line per stock held in this view. */
  totals: readonly StockTotals[];
  /** Tickers with shares left in anyone's lots: the watchlist is the household's. */
  held: ReadonlySet<string>;
  /** The household's position in each held stock. */
  positions: ReadonlyMap<string, StockTotals>;
  watchlist: readonly { id: string; data: WatchRecord }[];
  settings: FactorSettings;
  setSettings: (next: FactorSettings) => void;
  scores: ReadonlyMap<string, FactorScore>;
  /** How many watched stocks have a score, for "#4 of 23". */
  scored: number;
  /** Each stock's past month-ends, newest first, ranked under the current settings. */
  history: ReadonlyMap<string, MonthEnd[]>;
  /** The latest month-end saved (a month before this one), if any. */
  latestMonthEnd: string | null;
  /** What that month-end's ranks stand on: its latest close and how many stocks are at it. */
  latestMonthEndBasis: SnapshotBasis | null;
  /** The yearly review's working for a stock you hold; null for one you only watch. */
  reviewOf: (ticker: string) => StockReview | null;
  holds: Holds;
  setHold: (ticker: string, on: boolean, note: string) => void;
  /** The close the latest prices are from. */
  pricesAsOf: string | null;
}

/** Why a watched stock has no score, in a few words. */
export function noScoreReason(
  score: FactorScore | undefined,
  quote: QuoteSummary | undefined,
  notFound: boolean,
): string {
  if (!quote) return notFound ? 'ticker not known' : 'no prices yet';
  if (score?.financial) return "financial companies aren't ranked";
  if (!quote.designM) return "its figures haven't been worked out yet";
  const missing = (score?.missing ?? []).map((s) => SIGNAL_NAMES[s].toLowerCase());
  return missing.length > 0 ? `no ${missing.join(', ')}` : 'no figures to rank';
}

/** The model, or null while the data is loading (see `error` from useAppData for a failure). */
export function useSharesModel(): { model: SharesModel | null; reload: () => void } {
  const { data, reload } = useAppData();
  const { view } = useView();
  const [settings, setSettingsState] = useState<FactorSettings>(() => readFactorSettings());
  const [holds, setHolds] = useState<Holds>(() => readHolds());
  const today = todayIn(new Date());
  const currentMonth = monthOf(today);

  if (!data) return { model: null, reload };

  const quotes = new Map(data.quotes.map((q) => [q.ticker, q]));
  const { byTicker: scores, scored } = factorScores(
    data.watchlist.map((w) => ({
      ticker: w.data.ticker,
      figures: quotes.get(w.data.ticker) ?? null,
    })),
    settings,
  );
  const history = monthEnds(data.snapshots, settings, currentMonth);
  const priceOf = (ticker: string) => quotes.get(ticker)?.closeCents ?? null;
  const lots = lotsInView(data.lots, view);
  const household = totalsByStock(
    data.lots.map((l) => l.data),
    today,
    priceOf,
  );
  const held = new Set(household.map((t) => t.ticker));
  const latestSnapshot = data.snapshots
    .filter((s) => s.month < currentMonth)
    .sort((a, b) => a.month.localeCompare(b.month))
    .at(-1);
  const model: SharesModel = {
    data,
    today,
    currentMonth,
    quotes,
    priceOf,
    lots,
    totals: totalsByStock(
      lots.map((l) => l.data),
      today,
      priceOf,
    ),
    held,
    positions: new Map(household.map((t) => [t.ticker, t])),
    watchlist: data.watchlist,
    settings,
    setSettings: (next) => {
      setSettingsState(next);
      writeFactorSettings(next);
    },
    scores,
    scored,
    history,
    latestMonthEnd: latestSnapshot?.month ?? null,
    latestMonthEndBasis: latestSnapshot ? snapshotBasis(latestSnapshot) : null,
    reviewOf: (ticker) => {
      if (!held.has(ticker)) return null;
      // The household's lots of it still held: the earliest sets its review month, and the
      // long-term taxable ones are what the larger-gain lines weigh. A Roth IRA lot's gain isn't
      // taxed, so it doesn't count: a holding all in a Roth is reviewed on rank alone, as in the
      // test.
      const own = data.lots
        .map((l) => l.data)
        .filter((l) => l.ticker === ticker && sharesLeft(l) > 0);
      const firstBought = own.map((l) => l.date).sort()[0];
      if (!firstBought) return null;
      let cost = 0;
      let worth: number | null = 0;
      for (const l of own) {
        const now = lotNow(l, today, priceOf(ticker));
        if (!now.taxed || !now.longTerm) continue;
        cost += now.costCents;
        worth = worth === null || now.worthCents === null ? null : worth + now.worthCents;
      }
      const status = reviewStatus(
        history.get(ticker),
        {
          firstBought,
          financial: isFinancial(quotes.get(ticker)?.sic),
          longTermGain: worth === null || cost <= 0 ? null : (worth - cost) / cost,
        },
        currentMonth,
      );
      return { status, text: reviewText(status) };
    },
    holds,
    setHold: (ticker, on, note) => {
      const next = withHold(holds, ticker, on, note);
      setHolds(next);
      writeHolds(next);
    },
    pricesAsOf:
      data.quotes
        .map((q) => q.asOf)
        .sort()
        .at(-1) ?? null,
  };
  return { model, reload };
}
