/**
 * The Shares part of the monthly facts bundle: each lot held (what it cost, what it's worth at
 * the last close, its gain and when it turns long-term), the lots turning long-term in the next
 * three months, sales in the month, and the watchlist's published numbers. Facts only: the
 * report describes them and never says what to buy, sell or hold (docs/reports/README.md).
 *
 * Shares are plain numbers (7.928), percentages are percents (12.3) and price-to-earnings is the
 * ratio itself (24.5), so the report's number check finds them as written.
 */
import {
  accountOf,
  addDays,
  formatShares,
  lotNow,
  realizedSales,
  SHARE_SCALE,
  sharesLeft,
  totalsByStock,
  type LotRecord,
  type QuoteSummary,
  type WatchRecord,
} from './shares.js';

export interface SharesInput {
  lots: readonly { id: string; data: LotRecord }[];
  watchlist: readonly { id: string; data: WatchRecord }[];
  quotes: readonly QuoteSummary[];
}

/** Days ahead the "turning long-term soon" list looks. */
export const LONG_TERM_SOON_DAYS = 92;

const shares = (e4: number) => e4 / SHARE_SCALE;
const pct = (bps: number | null) => (bps === null ? null : Math.round(bps) / 100);
const ratio = (hundredths: number | null) => (hundredths === null ? null : hundredths / 100);

export function sharesFacts(
  input: SharesInput | undefined,
  today: string,
  period: { from: string; to: string },
  whose: (owner: LotRecord['owner']) => string,
) {
  if (!input || (input.lots.length === 0 && input.watchlist.length === 0)) return null;
  const quotes = new Map(input.quotes.map((q) => [q.ticker, q]));
  const priceOf = (t: string) => quotes.get(t)?.closeCents ?? null;
  const held = input.lots.filter((l) => sharesLeft(l.data) > 0);
  const lots = held
    .map((l) => {
      const now = lotNow(l.data, today, priceOf(l.data.ticker));
      return {
        ticker: l.data.ticker,
        whose: whose(l.data.owner),
        bought: l.data.date,
        throughStockPurchasePlan: l.data.aspp,
        account: accountOf(l.data),
        shares: shares(now.sharesE4),
        sharesText: formatShares(now.sharesE4),
        costCents: now.costCents,
        worthCents: now.worthCents,
        gainCents: now.gainCents,
        gainPct: pct(now.gainBps),
        longTermFrom: now.longTermFrom,
        longTerm: now.longTerm,
        daysToLongTerm: now.daysToLongTerm,
      };
    })
    .sort((a, b) => a.bought.localeCompare(b.bought));
  const soon = addDays(today, LONG_TERM_SOON_DAYS);

  return {
    rule: 'Describe these numbers only. Never say what to buy, sell or hold, or rank stocks.',
    pricesAsOf:
      input.quotes
        .map((q) => q.asOf)
        .sort()
        .at(-1) ?? null,
    stocks: totalsByStock(
      held.map((l) => l.data),
      today,
      priceOf,
    ).map((t) => ({
      ticker: t.ticker,
      name: quotes.get(t.ticker)?.name ?? null,
      lots: t.lots,
      shares: shares(t.sharesE4),
      costCents: t.costCents,
      worthCents: t.worthCents,
      gainCents: t.gainCents,
      longTermLots: t.longTermLots,
    })),
    lots,
    turningLongTermWithin3Months: lots.filter(
      (l) => l.account === 'taxable' && !l.longTerm && l.longTermFrom <= soon,
    ),
    soldInPeriod: input.lots.flatMap((l) =>
      realizedSales(l.data)
        .filter((s) => s.date >= period.from && s.date <= period.to)
        .map((s) => ({
          ticker: l.data.ticker,
          bought: l.data.date,
          sold: s.date,
          shares: shares(s.sharesE4),
          proceedsCents: s.proceedsCents,
          gainCents: s.gainCents,
          longTerm: s.longTerm,
          taxed: s.taxed,
        })),
    ),
    watchlist: input.watchlist.map((w) => {
      const q = quotes.get(w.data.ticker);
      return {
        ticker: w.data.ticker,
        name: q?.name ?? null,
        addedOn: w.data.addedOn,
        closeCents: q?.closeCents ?? null,
        sinceAddedPct:
          q && w.data.addedCloseCents
            ? Math.round(
                ((q.closeCents - w.data.addedCloseCents) / w.data.addedCloseCents) * 1000,
              ) / 10
            : null,
        yearLowCents: q?.yearLowCents ?? null,
        yearHighCents: q?.yearHighCents ?? null,
        totalReturnPct: q
          ? {
              oneYear: pct(q.returnBps.y1),
              threeYears: pct(q.returnBps.y3),
              fiveYears: pct(q.returnBps.y5),
            }
          : null,
        dividendsLast12MonthsCents: q?.dividend12mCents ?? null,
        priceToEarnings: q ? ratio(q.pe.now) : null,
        priceToEarnings5YearAverage: q ? ratio(q.pe.avg5y) : null,
        priceToEarningsNote: q?.pe.note ?? null,
      };
    }),
  };
}
