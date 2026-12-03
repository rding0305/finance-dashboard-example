/**
 * Shares: the lots you own (typed in, or worked out from an ASPP contribution), the stocks you
 * watch, and the latest published numbers for each. Facts only: nothing here scores, ranks or
 * judges a stock (docs/SHARES_SPEC.md). Pure; shared by the API and the browser.
 *
 * Share counts are whole ten-thousandths (4.1832 shares is 41_832) and money is whole cents, so
 * no float ever stands for an amount that's stored.
 */
import { z } from 'zod';
import {
  centsSchema,
  isoDateSchema,
  monthSchema,
  ownerSchema,
  type Owner,
} from './commonSchemas.js';
import { daysInMonth } from './dates.js';

/** Share counts are stored in ten-thousandths of a share. */
export const SHARE_SCALE = 10_000;

/**
 * Most stocks on the watchlist. Each refresh takes one Tiingo request a stock, inside a shared
 * allowance of 45 an hour (PRICE_REQUESTS_PER_HOUR in api/_lib/quotes.ts), so a full list plus
 * what you hold takes about four goes; refreshes take what you hold first and then the oldest
 * prices, so every stock gets its turn. The nightly sync alone covers about 45 a day.
 */
export const MAX_WATCH = 150;

/** A ticker as typed ("brk.b" becomes "BRK.B"): a letter, then letters, digits, dots or dashes. */
export const tickerSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9.-]{0,9}$/, 'Type a ticker like BNKA or BRK.B');

const sharesE4Schema = z.number().int().positive().max(1_000_000_000_000);
const nonNegativeCents = centsSchema.refine((c) => c >= 0, 'Out of range');

export const saleSchema = z.object({
  date: isoDateSchema,
  sharesE4: sharesE4Schema,
  /** What the shares sold for, in total, before any fees you'd rather leave out. */
  proceedsCents: nonNegativeCents,
});
export type Sale = z.infer<typeof saleSchema>;

/** The kinds of account a lot can be held in. */
export const LOT_ACCOUNTS = ['taxable', 'roth'] as const;
export type LotAccount = (typeof LOT_ACCOUNTS)[number];
export const ACCOUNT_NAMES: Record<LotAccount, string> = {
  taxable: 'Taxable account',
  roth: 'Roth IRA',
};

const lotFields = z.object({
  ticker: tickerSchema,
  owner: ownerSchema,
  /** The day the shares were bought. */
  date: isoDateSchema,
  sharesE4: sharesE4Schema,
  /** What was paid in total. */
  costCents: nonNegativeCents,
  /** What the shares were worth at market that day, in total (ASPP lots: shows the discount). */
  marketCents: nonNegativeCents.optional(),
  /** Bought through the employee stock purchase plan. */
  aspp: z.boolean(),
  /**
   * The kind of account that holds it; left out for a taxable one. A sale inside a Roth IRA isn't
   * taxed, so the one-year wait, the tax on a gain and the larger-gain lines don't apply to it.
   */
  account: z.enum(LOT_ACCOUNTS).optional(),
  sales: z.array(saleSchema).max(100),
});

/** The account a lot is in. */
export const accountOf = (lot: { account?: LotAccount | undefined }): LotAccount =>
  lot.account ?? 'taxable';
/** Whether a sale from the lot is taxed. */
export const isTaxed = (lot: { account?: LotAccount | undefined }): boolean =>
  accountOf(lot) === 'taxable';

const soldWithin = (l: z.infer<typeof lotFields>) =>
  l.sales.reduce((n, s) => n + s.sharesE4, 0) <= l.sharesE4;
const salesAfterBuying = (l: z.infer<typeof lotFields>) => l.sales.every((s) => s.date >= l.date);
/** The plan's shares arrive in a taxable account. */
const planLotIsTaxable = (l: z.infer<typeof lotFields>) => !(l.aspp && l.account === 'roth');
const PLAN_IN_ROTH = {
  message: "A stock purchase plan lot can't be in a Roth IRA.",
  path: ['account'],
};

export const lotInputSchema = lotFields
  .refine(soldWithin, { message: 'More shares sold than the lot has.', path: ['sales'] })
  .refine(salesAfterBuying, {
    message: 'A sale is dated before the lot was bought.',
    path: ['sales'],
  })
  .refine(planLotIsTaxable, PLAN_IN_ROTH);
export type LotInput = z.infer<typeof lotInputSchema>;

export const lotRecordSchema = lotFields
  .extend({ createdAt: z.iso.datetime() })
  .refine(soldWithin, { message: 'More shares sold than the lot has.', path: ['sales'] })
  .refine(salesAfterBuying, {
    message: 'A sale is dated before the lot was bought.',
    path: ['sales'],
  })
  .refine(planLotIsTaxable, PLAN_IN_ROTH);
export type LotRecord = z.infer<typeof lotRecordSchema>;

export const watchRecordSchema = z.object({
  ticker: tickerSchema,
  addedOn: isoDateSchema,
  /** The close on the day it was added; null until the first price arrives. */
  addedCloseCents: nonNegativeCents.nullable(),
  createdAt: z.iso.datetime(),
  /** Set when the price source didn't know the ticker on its first fetch (likely mistyped). */
  notFound: z.literal(true).optional(),
});
export type WatchRecord = z.infer<typeof watchRecordSchema>;

/** A ratio or return in hundredths of a percent (12.5% is 1250), or null when it can't be worked out. */
const bps = z.number().int().nullable();

const NO_HISTORY = { prior11m: null, vol1y: null, maxDrawdown1y: null };
const NO_FILING_FIGURES = {
  asOf: null,
  latestBalance: null,
  earningsYield: null,
  bookToMarket: null,
  fcfYield: null,
  grossProfitability: null,
  assetGrowth: null,
};
const historyFigures = z.object({ prior11m: bps, vol1y: bps, maxDrawdown1y: bps });
const filingFigures = z.object({
  asOf: isoDateSchema.nullable(),
  latestBalance: isoDateSchema.nullable().default(null),
  earningsYield: bps,
  bookToMarket: bps,
  fcfYield: bps,
  grossProfitability: bps,
  assetGrowth: bps,
});

/**
 * Design M's four figures for a stock at a date (src/lib/designM.ts), as plain ratios (0.3297 is
 * 32.97%), and the month residual momentum runs to. Null where a figure can't be worked out.
 */
export const designMValuesSchema = z.object({
  /** The close the figures are from. */
  asOf: isoDateSchema,
  cashProfitability: z.number().nullable(),
  cashValue: z.number().nullable(),
  netPayoutYield: z.number().nullable(),
  residualMomentum: z.number().nullable(),
  /** The month residual momentum's window ends with. */
  momentumMonth: monthSchema.nullable(),
  /**
   * How many of the window's last months had no published market factors yet and were estimated
   * from the market's return (0: worked out exactly as in the test).
   */
  momentumEstimatedMonths: z.number().int().min(0).max(3).default(0),
});
export type DesignMValues = z.infer<typeof designMValuesSchema>;

const dollars = z.number();
/** The same figures with the parts they were worked out from, in dollars as filed. */
export const designMFiguresSchema = designMValuesSchema.extend({
  workings: z.object({
    profit: z
      .object({
        source: z.enum(['operating income', 'revenue, cost and SG&A', 'gross profit']),
        balanceDate: isoDateSchema,
        operatingIncome: dollars.optional(),
        rnd: dollars.optional(),
        revenue: dollars.optional(),
        cost: dollars.optional(),
        sga: dollars.optional(),
        grossProfit: dollars.optional(),
        receivablesChange: dollars.optional(),
        inventoryChange: dollars.optional(),
        payablesChange: dollars.optional(),
        deferredRevenueChange: dollars.optional(),
        cashProfit: dollars,
        assets: dollars,
      })
      .optional(),
    marketValue: dollars.optional(),
    /** The close, as traded. */
    close: dollars.optional(),
    /** Dividends per share over the year, in the date's share terms. */
    dividends12m: dollars.optional(),
    /** The share count over the count a year before, less 1. */
    shareChange: z.number().optional(),
    shareCountsSetAside: z.number().int().optional(),
    /** The leftovers summed over 11 months, and their standard deviation. */
    momentum: z.object({ sum: z.number(), spread: z.number() }).optional(),
  }),
});
export type DesignMFigures = z.infer<typeof designMFiguresSchema>;

/** Growth factors from one day's close to the latest: see `since` on a quote. */
export const sinceMarkSchema = z.object({
  total: z.number().positive(),
  price: z.number().positive(),
});
export type SinceMark = z.infer<typeof sinceMarkSchema>;

/** The published numbers for one stock, worked out from its price history and filings. */
export const quoteSummarySchema = z.object({
  ticker: tickerSchema,
  name: z.string().max(200).nullable(),
  /**
   * The SEC's industry code (SIC) for the company: null when the SEC has none (a fund, a foreign
   * company), left out until it's been looked up. Sets the sector (src/lib/sectors.ts) and
   * marks financial companies (src/lib/fundamentals.ts).
   */
  sic: z.number().int().min(0).max(9999).nullable().optional(),
  fetchedAt: z.iso.datetime(),
  /** The trading day of the latest close. */
  asOf: isoDateSchema,
  closeCents: nonNegativeCents,
  yearLowCents: nonNegativeCents,
  yearHighCents: nonNegativeCents,
  /** Total return (dividends reinvested) over 1, 3 and 5 years. */
  returnBps: z.object({ y1: bps, y3: bps, y5: bps }),
  /** Dividends paid per share over the last 12 months. */
  dividend12mCents: nonNegativeCents,
  /** Price-to-earnings in hundredths (24.5 is 2450). */
  pe: z.object({
    now: bps,
    avg5y: bps,
    /**
     * Why there's no figure: no SEC filings (fund, foreign company), earnings below zero, not set
     * up, or the SEC couldn't be reached on the last fetch.
     */
    note: z.enum(['no-filings', 'losses', 'not-set-up', 'unavailable']).nullable(),
  }),
  /**
   * From the adjusted daily closes: the return from 12 to 1 months ago (252 to 21 trading days),
   * the last year's annualized volatility, and its largest peak-to-trough drop (negative).
   * Quotes stored before these existed read as blank until their next refresh.
   */
  history: historyFigures.default(NO_HISTORY),
  /**
   * From the latest 10-K or 10-Q (src/lib/fundamentals.ts): earnings yield, book-to-market,
   * free-cash-flow yield on enterprise value, gross profit to assets and asset growth over a
   * year, all as ratios in hundredths of a percent; asOf is the balance-sheet date, and
   * latestBalance the latest one in the SEC's data even when it's too old to use.
   */
  fundamentals: filingFigures.default(NO_FILING_FIGURES),
  /**
   * Design M's figures at the latest close, with their workings. Absent on quotes stored before
   * these existed, until the stock's next price fetch. Not used for ranking yet
   * (docs/SATELLITE_SPEC.md, step 1).
   */
  designM: designMFiguresSchema.optional(),
  /**
   * The same figures as they stood at the last close of the month before `asOf`'s month, from
   * the bars up to that close and the filings filed by it. A month-end snapshot takes these, so
   * a stock whose prices weren't fetched on the month's last night is still ranked at the
   * month's last close (src/lib/snapshots.ts). Absent until the stock's next price fetch, or
   * when its prices don't reach back into that month.
   */
  monthEnd: z
    .object({
      month: monthSchema,
      /** The month's last trading day in the price history. */
      asOf: isoDateSchema,
      history: historyFigures,
      fundamentals: filingFigures,
      /** Design M's figures for the month's last calendar day, at that close. */
      designM: designMValuesSchema.optional(),
      /**
       * The stock's total return over that month, dividends included (0.021 is 2.1%): from the
       * last close of the month before to this one. Null when the prices don't reach back that
       * far. The live record is built from these (docs/SATELLITE_SPEC.md, step 4).
       */
      totalReturn: z.number().nullable().optional(),
      /**
       * The same month on price alone, in one set of share terms (a split isn't a fall). What
       * `totalReturn` has above it is the dividend, which the after-tax record taxes.
       */
      priceReturn: z.number().nullable().optional(),
    })
    .optional(),
  /**
   * How far the stock has come since each day a lot of it was bought or sold, from the close on
   * or before that day to the latest close (`asOf`): `total` with dividends reinvested, `price`
   * on price alone, both as growth factors (1.08 is up 8%). Null for a day the price history
   * doesn't reach back to. The benchmark's quote has every lot's days, so the same dollars can
   * be followed in it (src/lib/record.ts). Absent until the stock's next price fetch.
   */
  since: z.record(isoDateSchema, sinceMarkSchema.nullable()).optional(),
});
export type QuoteSummary = z.infer<typeof quoteSummarySchema>;

/** The close's change since the stock was added, in hundredths of a percent; null without both. */
export function sinceAddedBps(addedCloseCents: number | null, closeCents: number): number | null {
  return addedCloseCents
    ? Math.round(((closeCents - addedCloseCents) / addedCloseCents) * 10_000)
    : null;
}

/** The last 12 months' dividends as a share of the close, in hundredths of a percent. */
export function dividendYieldBps(
  q: Pick<QuoteSummary, 'dividend12mCents' | 'closeCents'>,
): number | null {
  return q.closeCents > 0 ? Math.round((q.dividend12mCents / q.closeCents) * 10_000) : null;
}

/** Why there's no price-to-earnings figure, in words; null when there is one. */
export function peMissingText(pe: QuoteSummary['pe']): string | null {
  if (pe.note === 'not-set-up') return 'Earnings not set up';
  if (pe.note === 'no-filings') return 'No SEC earnings filings (a fund or a foreign company)';
  if (pe.note === 'losses') return 'Earnings below zero over the last year';
  if (pe.note === 'unavailable') return "Couldn't reach the SEC; tried again with the next refresh";
  if (pe.now === null) return 'Not enough filings yet';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Dates

const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;

/** A date n days later (or earlier). */
export function addDays(date: string, n: number): string {
  return new Date((dayNumber(date) + n) * 86_400_000).toISOString().slice(0, 10);
}

/** The same day n years later; February 29 becomes February 28 in a year without one. */
export function addYears(date: string, n: number): string {
  const year = String(Number(date.slice(0, 4)) + n).padStart(4, '0');
  const month = date.slice(5, 7);
  const day = Math.min(Number(date.slice(8, 10)), daysInMonth(`${year}-${month}`));
  return `${year}-${month}-${String(day).padStart(2, '0')}`;
}

/**
 * The first day a sale counts as long-term: shares must be held more than a year, and the holding
 * period starts the day after buying, so it's the day after the one-year anniversary (bought
 * March 1, 2026: long-term from March 2, 2027; bought February 29: from March 1).
 */
export function longTermFrom(bought: string): string {
  return addDays(addYears(bought, 1), 1);
}

export const isLongTerm = (bought: string, on: string) => on >= longTermFrom(bought);

// ---------------------------------------------------------------------------------------------
// Lots

/** Shares × price, rounded to the cent. Price in cents per share. */
export const valueOf = (sharesE4: number, priceCents: number) =>
  Math.round((sharesE4 * priceCents) / SHARE_SCALE);

/** The part of a lot's cost that goes with some of its shares, rounded to the cent. */
export const costOfShares = (lot: Pick<LotRecord, 'sharesE4' | 'costCents'>, sharesE4: number) =>
  Math.round((lot.costCents * sharesE4) / lot.sharesE4);

export const sharesSold = (lot: Pick<LotRecord, 'sales'>) =>
  lot.sales.reduce((n, s) => n + s.sharesE4, 0);

export const sharesLeft = (lot: Pick<LotRecord, 'sharesE4' | 'sales'>) =>
  lot.sharesE4 - sharesSold(lot);

/** Format ten-thousandths of a share: 41_832 is "4.1832"; whole shares drop the decimals. */
export function formatShares(sharesE4: number): string {
  const whole = Math.floor(sharesE4 / SHARE_SCALE);
  const fraction = sharesE4 % SHARE_SCALE;
  const w = whole.toLocaleString('en-US');
  return fraction === 0 ? w : `${w}.${String(fraction).padStart(4, '0').replace(/0+$/, '')}`;
}

/** Parse a typed share count ("4.1832", "10") into ten-thousandths, or null if it isn't one. */
export function parseSharesInput(input: string): number | null {
  const text = input.trim().replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]) * SHARE_SCALE + Number((m[2] ?? '').padEnd(4, '0'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export interface RealizedSale extends Sale {
  costCents: number;
  gainCents: number;
  /** Held more than a year when sold. It only matters when the sale is taxed. */
  longTerm: boolean;
  /** False for a sale inside a Roth IRA. */
  taxed: boolean;
}

/** Each sale with its share of the cost and its gain, long-term or not. */
export function realizedSales(lot: LotRecord): RealizedSale[] {
  return lot.sales.map((s) => {
    const cost = costOfShares(lot, s.sharesE4);
    return {
      ...s,
      costCents: cost,
      gainCents: s.proceedsCents - cost,
      longTerm: isLongTerm(lot.date, s.date),
      taxed: isTaxed(lot),
    };
  });
}

export interface LotNow {
  sharesE4: number;
  costCents: number;
  /** Null without a price. */
  worthCents: number | null;
  gainCents: number | null;
  /** Gain as a share of cost, in hundredths of a percent. */
  gainBps: number | null;
  longTermFrom: string;
  longTerm: boolean;
  /** Days until it turns long-term (0 once it has). */
  daysToLongTerm: number;
  /** False for a lot in a Roth IRA: a sale isn't taxed, so long-term means nothing for it. */
  taxed: boolean;
}

/** What's left of a lot today, at a price per share (cents) when there is one. */
export function lotNow(lot: LotRecord, today: string, priceCents: number | null): LotNow {
  const left = sharesLeft(lot);
  const cost = costOfShares(lot, left);
  const worth = priceCents === null ? null : valueOf(left, priceCents);
  const from = longTermFrom(lot.date);
  return {
    sharesE4: left,
    costCents: cost,
    worthCents: worth,
    gainCents: worth === null ? null : worth - cost,
    gainBps: worth === null || cost === 0 ? null : Math.round(((worth - cost) / cost) * 10_000),
    longTermFrom: from,
    longTerm: today >= from,
    daysToLongTerm: Math.max(0, dayNumber(from) - dayNumber(today)),
    taxed: isTaxed(lot),
  };
}

export interface StockTotals {
  ticker: string;
  lots: number;
  sharesE4: number;
  costCents: number;
  worthCents: number | null;
  gainCents: number | null;
  /** Taxable lots held more than a year. */
  longTermLots: number;
  /** Lots in a Roth IRA, where the one-year wait doesn't apply. */
  untaxedLots: number;
  /** The soonest taxable lot still to turn long-term, if any. */
  next: { date: string; longTermFrom: string } | null;
}

/** One line per stock: lots still held, totals, and the next lot to turn long-term. */
export function totalsByStock(
  lots: readonly LotRecord[],
  today: string,
  priceOf: (ticker: string) => number | null,
): StockTotals[] {
  const byTicker = new Map<string, LotRecord[]>();
  for (const l of lots) {
    if (sharesLeft(l) <= 0) continue;
    byTicker.set(l.ticker, [...(byTicker.get(l.ticker) ?? []), l]);
  }
  return [...byTicker]
    .map(([ticker, held]): StockTotals => {
      const price = priceOf(ticker);
      const now = held.map((l) => ({ lot: l, now: lotNow(l, today, price) }));
      const untaxed = now.filter((x) => !x.now.taxed).length;
      const waiting = now
        .filter((x) => x.now.taxed && !x.now.longTerm)
        .sort((a, b) => a.now.longTermFrom.localeCompare(b.now.longTermFrom));
      const first = waiting[0];
      return {
        ticker,
        lots: held.length,
        sharesE4: now.reduce((n, x) => n + x.now.sharesE4, 0),
        costCents: now.reduce((n, x) => n + x.now.costCents, 0),
        worthCents: price === null ? null : now.reduce((n, x) => n + (x.now.worthCents ?? 0), 0),
        gainCents: price === null ? null : now.reduce((n, x) => n + (x.now.gainCents ?? 0), 0),
        longTermLots: now.length - untaxed - waiting.length,
        untaxedLots: untaxed,
        next: first ? { date: first.lot.date, longTermFrom: first.now.longTermFrom } : null,
      };
    })
    .sort((a, b) => (b.worthCents ?? b.costCents) - (a.worthCents ?? a.costCents));
}

/** Lots in a view: one person's own, or everyone's in Combined (joint lots show there only). */
export const lotsInView = <T extends { data: { owner: Owner } }>(
  lots: readonly T[],
  view: Owner | 'combined',
) => (view === 'combined' ? [...lots] : lots.filter((l) => l.data.owner === view));

// ---------------------------------------------------------------------------------------------
// What if

export interface WhatIfInput {
  /** Lots to sell, with how many of their shares (all that's left when omitted). */
  sell: readonly { lot: LotRecord; sharesE4?: number }[];
  /** Everything you hold now, so the before and after split can be shown. */
  held: readonly LotRecord[];
  /** Where the money goes; null leaves it as cash. */
  into: string | null;
  priceOf: (ticker: string) => number | null;
  today: string;
}

export interface WhatIfResult {
  proceedsCents: number;
  gainLongCents: number;
  gainShortCents: number;
  /** Gain on lots in a Roth IRA, which isn't taxed. */
  gainUntaxedCents: number;
  /** Lots without a price, left out of the sums. */
  unpriced: string[];
  /** Each stock's part of everything held, in hundredths of a percent, before and after. */
  before: { ticker: string; bps: number }[];
  after: { ticker: string; bps: number }[];
}

function split(worth: Map<string, number>): { ticker: string; bps: number }[] {
  const total = [...worth.values()].reduce((a, b) => a + b, 0);
  if (total <= 0) return [];
  return [...worth]
    .filter(([, c]) => c > 0)
    .map(([ticker, c]) => ({ ticker, bps: Math.round((c / total) * 10_000) }))
    .sort((a, b) => b.bps - a.bps || a.ticker.localeCompare(b.ticker));
}

/** The arithmetic of selling some lots and putting the money in another stock: nothing is saved. */
export function whatIf(input: WhatIfInput): WhatIfResult {
  const worth = new Map<string, number>();
  const unpriced: string[] = [];
  for (const l of input.held) {
    const price = input.priceOf(l.ticker);
    const left = sharesLeft(l);
    if (left <= 0) continue;
    if (price === null) {
      if (!unpriced.includes(l.ticker)) unpriced.push(l.ticker);
      continue;
    }
    worth.set(l.ticker, (worth.get(l.ticker) ?? 0) + valueOf(left, price));
  }
  const before = split(worth);

  let proceeds = 0;
  let gainLong = 0;
  let gainShort = 0;
  let gainUntaxed = 0;
  const after = new Map(worth);
  for (const { lot, sharesE4 } of input.sell) {
    const price = input.priceOf(lot.ticker);
    const left = sharesLeft(lot);
    const shares = Math.min(sharesE4 ?? left, left);
    if (price === null || shares <= 0) continue;
    const value = valueOf(shares, price);
    const gain = value - costOfShares(lot, shares);
    proceeds += value;
    if (!isTaxed(lot)) gainUntaxed += gain;
    else if (isLongTerm(lot.date, input.today)) gainLong += gain;
    else gainShort += gain;
    after.set(lot.ticker, (after.get(lot.ticker) ?? 0) - value);
  }
  const target = input.into ?? 'Cash';
  after.set(target, (after.get(target) ?? 0) + proceeds);
  return {
    proceedsCents: proceeds,
    gainLongCents: gainLong,
    gainShortCents: gainShort,
    gainUntaxedCents: gainUntaxed,
    unpriced,
    before,
    after: split(after),
  };
}
