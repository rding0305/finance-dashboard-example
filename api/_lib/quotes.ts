/**
 * Stock prices and filed earnings, fetched on the server only and stored as encrypted `quote`
 * records (one per stock, keyed by an HMAC of its ticker so tickers aren't in the clear).
 *
 * - Prices: Tiingo's daily end-of-day history (free Starter plan: 50 requests an hour, 1,000 a
 *   day). The key travels in a header, never in a URL, and is never logged.
 * - Filings: the SEC's company-facts data (no key), one request a company, for earnings per share
 *   and the balance-sheet, income and cash-flow figures the filing ratios need. The SEC asks
 *   automated clients to name themselves with a contact address, sent in the User-Agent header.
 *
 * Both are optional: without TIINGO_API_KEY there are no prices; without SEC_CONTACT_EMAIL there's
 * no price-to-earnings. Logs carry counts only, never tickers (what you hold is private).
 */
import { z } from 'zod';
import { todayIn } from '../../src/lib/dates.js';
import { DESIGN_M_TAGS } from '../../src/lib/designM.js';
import {
  fundamentals,
  FILING_TAGS,
  type FilingFacts,
  type SecFact,
} from '../../src/lib/fundamentals.js';
import { historyStart, quoteStats, type DailyBar, type EpsFact } from '../../src/lib/quoteStats.js';
import { BENCHMARK } from '../../src/lib/record.js';
import { joinPredecessors, PREDECESSOR_CIKS } from '../../src/lib/secPredecessors.js';
import {
  lotRecordSchema,
  quoteSummarySchema,
  sharesLeft,
  watchRecordSchema,
  type LotRecord,
  type QuoteSummary,
  type WatchRecord,
} from '../../src/lib/shares.js';
import { readMarketData, type MarketData } from './factors.js';
import { errorFields, log } from './log.js';
import type { Counters } from './rateLimit.js';
import type { RecordStore } from './store.js';

/** A quote as stored: the summary, plus the SEC company number once it's been looked up. */
export const quoteRecordSchema = quoteSummarySchema.extend({
  /** The SEC's company number; null when the SEC has none (a fund, a foreign company). */
  cik: z.number().int().positive().nullable().optional(),
  /** When the number was last looked up, so a missing or stale one is tried again now and then. */
  cikCheckedAt: z.iso.datetime().optional(),
});
export type QuoteRecord = z.infer<typeof quoteRecordSchema>;

export class QuoteError extends Error {
  constructor(
    message: string,
    /** The ticker doesn't exist at the price source. */
    readonly unknownTicker = false,
    /** The hourly request allowance is used up: nothing else will get through this hour. */
    readonly overBudget = false,
  ) {
    super(message);
    this.name = 'QuoteError';
  }
}

export interface PricesPort {
  /** Daily bars from a date to today, oldest first. Throws QuoteError(unknownTicker) if none. */
  daily(ticker: string, startDate: string): Promise<DailyBar[]>;
  /** The company or fund name. */
  name(ticker: string): Promise<string | null>;
}

export interface CompanyFilings {
  /** Filed diluted EPS (periods only). */
  eps: EpsFact[];
  /** The other tags the filing ratios read (FILING_TAGS), as filed. */
  facts: FilingFacts;
}

export interface EarningsPort {
  /** The SEC company number for a ticker, or null if the SEC has none. */
  cik(ticker: string): Promise<number | null>;
  /** The company's filed figures, or null when the SEC has none for it. */
  filings(cik: number): Promise<CompanyFilings | null>;
  /** The company's SEC industry code (SIC), or null when it has none. */
  sic(cik: number): Promise<number | null>;
}

const TIMEOUT_MS = 10_000;
const TICKER_LIST_TTL_MS = 10 * 60 * 1000;

/** Tiingo and the SEC both write class shares with a dash: BRK.B is BRK-B. */
const dashed = (ticker: string) => ticker.replace(/\./g, '-');

const tiingoBarSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  close: z.number().positive(),
  adjClose: z.number().positive(),
  divCash: z.number().nonnegative(),
  splitFactor: z.number().positive(),
});

/**
 * Tiingo's free plan allows 50 requests an hour. Every request (from Refresh prices, adding a
 * stock, or the nightly sync) takes a slot in one shared hourly counter first, and stops at 45:
 * the counter's hour and Tiingo's needn't line up, so a few are kept spare.
 */
export const PRICE_REQUESTS_PER_HOUR = 45;
const BUDGET_KEY = 'quotes:tiingo';
const HOUR_MS = 60 * 60 * 1000;

/** The same port, but each request first takes a slot in the hourly budget (or throws overBudget). */
export function budgetedPrices(port: PricesPort, counters: Counters, now: () => Date): PricesPort {
  const take = async () => {
    const state = await counters.hit(BUDGET_KEY, HOUR_MS, now());
    if (state.count > PRICE_REQUESTS_PER_HOUR) {
      throw new QuoteError('Hourly price request budget used', false, true);
    }
  };
  return {
    async daily(ticker, startDate) {
      await take();
      return port.daily(ticker, startDate);
    },
    async name(ticker) {
      await take();
      return port.name(ticker);
    },
  };
}

export function tiingoPrices(apiKey: string, fetcher: typeof fetch = fetch): PricesPort {
  const get = async (path: string) => {
    const res = await fetcher(`https://api.tiingo.com/tiingo/daily/${path}`, {
      headers: { authorization: `Token ${apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) throw new QuoteError('Unknown ticker', true);
    if (res.status === 429) throw new QuoteError('Price source hourly limit reached', false, true);
    if (!res.ok) throw new QuoteError(`Price source answered ${String(res.status)}`);
    const body: unknown = await res.json();
    return body;
  };
  return {
    async daily(ticker, startDate) {
      const body = await get(
        `${encodeURIComponent(dashed(ticker).toLowerCase())}/prices?startDate=${startDate}`,
      );
      const bars = z.array(tiingoBarSchema).parse(body);
      if (bars.length === 0) throw new QuoteError('No prices for that ticker', true);
      return bars
        .map((b) => ({ ...b, date: b.date.slice(0, 10) }))
        .sort((a, b) => a.date.localeCompare(b.date));
    },
    async name(ticker) {
      const body = await get(encodeURIComponent(dashed(ticker).toLowerCase()));
      const parsed = z.object({ name: z.string().max(200).nullable() }).safeParse(body);
      return parsed.success ? parsed.data.name : null;
    },
  };
}

const secTickersSchema = z.record(
  z.string(),
  z.object({ cik_str: z.number().int().positive(), ticker: z.string() }),
);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const secFactsSchema = z.array(
  z.object({
    start: isoDay.optional(),
    end: isoDay,
    val: z.number(),
    filed: isoDay,
    form: z.string().max(20).optional(),
  }),
);
/** The submissions file: only the industry code is read ("" when the SEC has none). */
const submissionsSchema = z.object({ sic: z.string().max(4).optional() });

/**
 * Diluted EPS, else the tags companies use when basic and diluted are the same or only basic is
 * filed; whichever has the most recent period.
 */
const EPS_TAGS = [
  'EarningsPerShareDiluted',
  'EarningsPerShareBasicAndDiluted',
  'EarningsPerShareBasic',
] as const;

/** Every tag kept from a company's filings: the filing ratios' and design M's. */
const TAGS_KEPT: readonly string[] = [...new Set([...FILING_TAGS, ...DESIGN_M_TAGS])];

/** The company-facts file: taxonomies of tags. Only the tags read are checked, one by one. */
const companyFactsSchema = z.object({
  facts: z.record(z.string(), z.record(z.string(), z.unknown())),
});
type CompanyFacts = z.infer<typeof companyFactsSchema>['facts'];

/** One tag's facts in one unit, or none when it's missing or malformed. */
function tagFacts(facts: CompanyFacts, taxonomy: string, tag: string, unit: string): SecFact[] {
  const entry = facts[taxonomy]?.[tag];
  const units =
    typeof entry === 'object' && entry !== null && 'units' in entry ? entry.units : undefined;
  const raw =
    typeof units === 'object' && units !== null
      ? (units as Record<string, unknown>)[unit]
      : undefined;
  const parsed = secFactsSchema.safeParse(raw);
  return parsed.success
    ? parsed.data.map((f) => ({
        ...(f.start ? { start: f.start } : {}),
        end: f.end,
        val: f.val,
        filed: f.filed,
        ...(f.form ? { form: f.form } : {}),
      }))
    : [];
}

export function secEarnings(contactEmail: string, fetcher: typeof fetch = fetch): EarningsPort {
  const headers = {
    'user-agent': `Household finance app ${contactEmail}`,
    accept: 'application/json',
  };
  const get = (url: string) => fetcher(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  // The SEC's whole ticker list is one large file: fetched once for a run of lookups.
  let tickers: { at: number; list: Promise<z.infer<typeof secTickersSchema>> } | undefined;
  const tickerList = () => {
    if (!tickers || Date.now() - tickers.at > TICKER_LIST_TTL_MS) {
      const list = (async () => {
        const res = await get('https://www.sec.gov/files/company_tickers.json');
        if (!res.ok) throw new QuoteError(`SEC answered ${String(res.status)}`);
        return secTickersSchema.parse(await res.json());
      })();
      tickers = { at: Date.now(), list };
      // A failed fetch isn't remembered.
      list.catch(() => {
        if (tickers?.list === list) tickers = undefined;
      });
    }
    return tickers.list;
  };
  return {
    async cik(ticker) {
      const all = await tickerList();
      const wanted = dashed(ticker);
      return Object.values(all).find((c) => c.ticker.toUpperCase() === wanted)?.cik_str ?? null;
    },
    async filings(cik) {
      const res = await get(
        `https://data.sec.gov/api/xbrl/companyfacts/CIK${String(cik).padStart(10, '0')}.json`,
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new QuoteError(`SEC answered ${String(res.status)}`);
      const all = companyFactsSchema.parse(await res.json()).facts;
      let eps: EpsFact[] = [];
      let epsEnd = '';
      for (const tag of EPS_TAGS) {
        const list = tagFacts(all, 'us-gaap', tag, 'USD/shares').flatMap((f) =>
          f.start && (f.form === undefined || /^10-[KQ]/.test(f.form))
            ? [{ start: f.start, end: f.end, val: f.val, filed: f.filed }]
            : [],
        );
        const end = list.reduce((e, f) => (f.end > e ? f.end : e), '');
        if (end > epsEnd) {
          eps = list;
          epsEnd = end;
        }
      }
      const facts: FilingFacts = {};
      for (const name of TAGS_KEPT) {
        const dei = name.startsWith('dei:');
        const tag = dei ? name.slice(4) : name;
        const unit = tag.endsWith('SharesOutstanding') ? 'shares' : 'USD';
        const list = tagFacts(all, dei ? 'dei' : 'us-gaap', tag, unit);
        if (list.length > 0) facts[name] = list;
      }
      return { eps, facts };
    },
    async sic(cik) {
      const res = await get(
        `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`,
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new QuoteError(`SEC answered ${String(res.status)}`);
      const raw = submissionsSchema.safeParse(await res.json());
      const code =
        raw.success && raw.data.sic && /^\d{1,4}$/.test(raw.data.sic) ? +raw.data.sic : null;
      return code;
    },
  };
}

export interface QuoteDeps {
  store: RecordStore;
  prices: PricesPort | null;
  earnings: EarningsPort | null;
  /** The record id for a ticker (HMAC, so tickers aren't stored in the clear). */
  quoteId: (ticker: string) => string;
  now: () => Date;
}

/** A missing or stale SEC number is looked up again no more often than this. */
const CIK_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;
/** Filing figures older than this aren't used (src/lib/fundamentals.ts): a sign the number moved. */
const STALE_FILING_DAYS = 200;

/**
 * Whether to ask the SEC for the ticker's company number: always the first time; after that only
 * when there's none, or the filings under it have stopped (a company that re-registers under a
 * new number leaves the old one behind), and then at most once in CIK_RECHECK_MS.
 */
export function cikNeedsLookup(existing: QuoteRecord | null, now: Date): boolean {
  if (existing?.cik === undefined) return true;
  const checked = existing.cikCheckedAt ? Date.parse(existing.cikCheckedAt) : -Infinity;
  if (now.getTime() - checked < CIK_RECHECK_MS) return false;
  if (existing.cik === null) return true;
  const latest = existing.fundamentals.latestBalance;
  if (latest === null) return true;
  const days = (Date.parse(todayIn(now)) - Date.parse(latest)) / 86_400_000;
  return days > STALE_FILING_DAYS;
}

/**
 * The SEC number to use and, when it was just looked up, the time. A lookup that finds nothing
 * keeps a number already held: the list dropping a ticker for a day shouldn't blank its figures.
 */
async function resolveCik(
  earnings: EarningsPort,
  existing: QuoteRecord | null,
  ticker: string,
  now: Date,
): Promise<{ cik: number | null; checkedAt?: string }> {
  if (existing?.cik !== undefined && !cikNeedsLookup(existing, now)) return { cik: existing.cik };
  const found = await earnings.cik(ticker);
  return { cik: found ?? existing?.cik ?? null, checkedAt: now.toISOString() };
}

/**
 * A company's filed figures, with those its ticker filed under an earlier SEC number joined on
 * (src/lib/secPredecessors.ts).
 */
async function companyFilings(
  earnings: EarningsPort,
  ticker: string,
  cik: number,
): Promise<CompanyFilings | null> {
  const current = await earnings.filings(cik);
  const earlier = PREDECESSOR_CIKS[dashed(ticker).toUpperCase()] ?? [];
  if (earlier.length === 0) return current;
  return joinPredecessors(current, await Promise.all(earlier.map((c) => earnings.filings(c))));
}

/**
 * The days to mark on a stock's quote, so the live record can follow each lot
 * (src/lib/record.ts): the days its own lots were bought or sold, and for the benchmark every
 * lot's days.
 */
export function lotDays(lots: readonly LotRecord[]): (ticker: string) => string[] {
  const byTicker = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const l of lots) {
    const days = byTicker.get(l.ticker) ?? new Set<string>();
    for (const d of [l.date, ...l.sales.map((s) => s.date)]) {
      days.add(d);
      all.add(d);
    }
    byTicker.set(l.ticker, days);
  }
  return (ticker) => [...(ticker === BENCHMARK ? all : (byTicker.get(ticker) ?? []))].sort();
}

/** Whether a stored quote lacks the mark for a lot day its prices already reach. */
function missingMarks(quote: QuoteRecord | undefined, days: readonly string[]): boolean {
  if (!quote) return false;
  return days.some((d) => d <= quote.asOf && !(quote.since && Object.hasOwn(quote.since, d)));
}

/**
 * Fetch one stock and store its summary. Reuses the name and SEC number already found (the
 * number is looked up again when cikNeedsLookup says so). Throws QuoteError for a ticker the
 * price source doesn't know.
 */
export async function fetchQuote(
  deps: QuoteDeps,
  ticker: string,
  existing: QuoteRecord | null,
  /**
   * `name`: false to leave a missing name for later (a refresh fetches names last). `market`: the
   * stored market factors when the caller has already read them (null: none stored).
   * `markDates`: the lot days to mark for this stock, when the caller has already read the lots.
   */
  opts: { name?: boolean; market?: MarketData | null; markDates?: readonly string[] } = {},
): Promise<QuoteRecord> {
  if (!deps.prices) throw new QuoteError('Prices are not set up');
  const now = deps.now();
  const markDates =
    opts.markDates ??
    lotDays((await deps.store.list('lot', lotRecordSchema)).map((l) => l.data))(ticker);
  const bars = await deps.prices.daily(ticker, historyStart(todayIn(now)));
  const name =
    existing?.name ??
    (opts.name === false ? null : await deps.prices.name(ticker).catch(() => null));

  let cik: number | null | undefined = existing?.cik;
  let cikCheckedAt = existing?.cikCheckedAt;
  let sic: number | null | undefined = existing?.sic;
  let eps: EpsFact[] | null = null;
  let filings: FilingFacts | null = null;
  let earningsFailed = false;
  if (deps.earnings) {
    try {
      const resolved = await resolveCik(deps.earnings, existing, ticker, now);
      // A different company number: its industry code is looked up afresh.
      if (cik !== undefined && resolved.cik !== cik) sic = undefined;
      cik = resolved.cik;
      cikCheckedAt = resolved.checkedAt ?? cikCheckedAt;
      // The industry code is looked up once; a failed lookup is tried again next time and
      // doesn't hold up the filings.
      if (sic === undefined && cik !== null) {
        sic = await deps.earnings.sic(cik).catch(() => undefined);
      } else if (sic === undefined) sic = null;
      const found = cik === null ? null : await companyFilings(deps.earnings, ticker, cik);
      eps = found && found.eps.length > 0 ? found.eps : null;
      filings = found?.facts ?? null;
    } catch (error) {
      // Earnings are a nice-to-have: prices still update without them.
      earningsFailed = true;
      log.warn('quotes.earnings_failed', errorFields(error));
    }
  }
  // Residual momentum needs the stored market factors; without them it is left blank.
  const market =
    opts.market === undefined ? await readMarketData(deps.store).catch(() => null) : opts.market;
  const summary = quoteStats({
    ticker,
    name,
    bars,
    eps,
    filings,
    sic,
    earningsSetUp: deps.earnings !== null,
    fetchedAt: now.toISOString(),
    factors: market?.factors ?? null,
    market: market?.market ?? null,
    markDates,
  });
  if (!summary) throw new QuoteError('No prices for that ticker', true);
  // A failed SEC fetch says nothing about the company: keep the last figures, or say so.
  if (earningsFailed) {
    summary.pe = existing?.pe ?? { now: null, avg5y: null, note: 'unavailable' };
    if (existing) summary.fundamentals = existing.fundamentals;
    // The filing-based figures would read as blank: keep the last ones worked out.
    if (existing?.designM) summary.designM = existing.designM;
    if (summary.monthEnd && existing?.monthEnd?.month === summary.monthEnd.month) {
      const kept = existing.monthEnd.designM;
      if (kept) summary.monthEnd.designM = kept;
    }
  }
  const record: QuoteRecord = quoteRecordSchema.parse({
    ...summary,
    ...(cik === undefined ? {} : { cik }),
    ...(cikCheckedAt === undefined ? {} : { cikCheckedAt }),
  });
  await deps.store.put('quote', { id: deps.quoteId(ticker), data: record });
  return record;
}

/** Unused quotes younger than this are kept (see refreshQuotes). */
const UNUSED_GRACE_MS = 10 * 60 * 1000;

/** How many stocks are fetched at once (Tiingo allows 50 requests an hour on the free plan). */
const CONCURRENCY = 3;

export interface RefreshTally {
  fetched: number;
  skipped: number;
  failed: number;
  /** Left for later because the hourly request budget ran out. */
  waiting: number;
  /** Names fetched with what was left of the allowance after every price. */
  named: number;
  /** Stocks left waiting whose filing figures were updated anyway, from their last price. */
  filings: number;
}

/**
 * How long a refresh keeps going (prices, then names, then filing figures) before it leaves the
 * rest for next time: well inside the functions' 60-second limit (vercel.json).
 */
export const REFRESH_TIME_BUDGET_MS = 40_000;

/**
 * Filing figures for a stock whose prices can't be fetched now: the latest SEC filings against
 * its last stored close. Prices, price-to-earnings and the price-history figures stay as they
 * were (and so does fetchedAt, so its turn for prices isn't lost). A split since the share count
 * was filed isn't seen until the next price fetch.
 */
export async function updateFilings(deps: QuoteDeps, existing: QuoteRecord): Promise<QuoteRecord> {
  if (!deps.earnings) return existing;
  const { cik, checkedAt } = await resolveCik(deps.earnings, existing, existing.ticker, deps.now());
  const sic =
    existing.sic === undefined || (existing.cik !== undefined && existing.cik !== cik)
      ? cik === null
        ? null
        : await deps.earnings.sic(cik).catch(() => undefined)
      : existing.sic;
  const found = cik === null ? null : await companyFilings(deps.earnings, existing.ticker, cik);
  const record: QuoteRecord = quoteRecordSchema.parse({
    ...existing,
    cik,
    ...(checkedAt === undefined ? {} : { cikCheckedAt: checkedAt }),
    sic,
    fundamentals: fundamentals(found?.facts ?? null, {
      asOf: existing.asOf,
      close: existing.closeCents / 100,
      splitsAfter: () => 1,
      sic,
    }),
  });
  await deps.store.put('quote', { id: deps.quoteId(existing.ticker), data: record });
  return record;
}

/**
 * Bring every stock you hold or watch up to date, skipping any fetched within `minAgeMs`, and
 * drop quotes for stocks no longer held or watched. One stock failing doesn't stop the rest.
 */
export async function refreshQuotes(
  deps: QuoteDeps,
  tickers: readonly string[],
  minAgeMs: number,
  /** Told about each ticker the price source doesn't know (kept out of the tally, which is logged). */
  onUnknown?: (ticker: string) => void,
  /** Stocks you hold: fetched before the rest, so what you own is never the one left waiting. */
  held: ReadonlySet<string> = new Set(),
  /** Stop starting new work after this long (real time), leaving the rest for next time. */
  timeBudgetMs = REFRESH_TIME_BUDGET_MS,
  /** The lot days to mark on each stock's quote (see lotDays). */
  markDates: (ticker: string) => readonly string[] = () => [],
): Promise<RefreshTally> {
  const started = Date.now();
  const inTime = () => Date.now() - started < timeBudgetMs;
  const tally: RefreshTally = {
    fetched: 0,
    skipped: 0,
    failed: 0,
    waiting: 0,
    named: 0,
    filings: 0,
  };
  if (!deps.prices) return tally;
  const wanted = [...new Set(tickers)];
  const ids = new Map(wanted.map((t) => [deps.quoteId(t), t]));
  const stored = await deps.store.list('quote', quoteRecordSchema);
  const byId = new Map(stored.map((q) => [q.id, q.data]));
  // A quote fetched moments ago may belong to a watch or lot being saved right now: keep it.
  const settled = deps.now().getTime() - UNUSED_GRACE_MS;
  const stale = stored
    .filter((q) => !ids.has(q.id) && Date.parse(q.data.fetchedAt) < settled)
    .map((q) => q.id);
  await deps.store.delete('quote', stale);

  const now = deps.now().getTime();
  const fetchedAt = (t: string) => {
    const q = byId.get(deps.quoteId(t));
    return q ? Date.parse(q.fetchedAt) : -Infinity;
  };
  // What you hold first; then oldest first (never fetched before anything), so when the hourly
  // allowance runs out the ones left are the freshest, and the next refresh starts with them.
  const queue = wanted
    .filter((t) => {
      // A lot recorded since the last fetch needs its day marked, however fresh the price.
      const fresh =
        now - fetchedAt(t) < minAgeMs && !missingMarks(byId.get(deps.quoteId(t)), markDates(t));
      if (fresh) tally.skipped++;
      return !fresh;
    })
    .sort((a, b) => Number(held.has(b)) - Number(held.has(a)) || fetchedAt(a) - fetchedAt(b));
  // Fetched in the order above (oldest first after what you hold). Names wait: every price
  // first, then names with whatever is left of the hourly allowance.
  const waiting: string[] = [];
  const budget = { gone: false };
  // Read once for the whole run.
  const market = await readMarketData(deps.store).catch(() => null);
  const worker = async () => {
    for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
      if (!inTime()) {
        waiting.push(t, ...queue.splice(0));
        return;
      }
      try {
        await fetchQuote(deps, t, byId.get(deps.quoteId(t)) ?? null, {
          name: false,
          market,
          markDates: markDates(t),
        });
        tally.fetched++;
      } catch (error) {
        if (error instanceof QuoteError && error.overBudget) {
          // Nothing more gets through this hour: leave this one and the rest for the next refresh.
          budget.gone = true;
          waiting.push(t, ...queue.splice(0));
          return;
        }
        if (error instanceof QuoteError && error.unknownTicker) onUnknown?.(t);
        tally.failed++;
        log.warn('quotes.fetch_failed', errorFields(error));
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  tally.waiting = waiting.length;

  const latest = new Map(
    (await deps.store.list('quote', quoteRecordSchema)).map((q) => [q.id, q.data]),
  );
  const current = (t: string) => latest.get(deps.quoteId(t));

  // Names, with what's left of the allowance.
  if (!budget.gone) {
    const unnamed = wanted.filter((t) => current(t)?.name === null);
    const namer = async () => {
      for (let t = unnamed.shift(); t !== undefined; t = unnamed.shift()) {
        const q = current(t);
        if (!q || !inTime() || !deps.prices) return;
        try {
          const name = await deps.prices.name(t);
          if (name === null) continue;
          await deps.store.put('quote', { id: deps.quoteId(t), data: { ...q, name } });
          tally.named++;
        } catch (error) {
          if (error instanceof QuoteError && error.overBudget) {
            unnamed.length = 0;
            return;
          }
          log.warn('quotes.name_failed', errorFields(error));
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, namer));
  }

  // Stocks left waiting for prices still get this filing figures (the SEC has no hourly limit).
  if (deps.earnings) {
    const filingQueue = waiting.filter((t) => current(t) !== undefined);
    const filer = async () => {
      for (let t = filingQueue.shift(); t !== undefined; t = filingQueue.shift()) {
        const q = current(t);
        if (!q || !inTime()) return;
        try {
          await updateFilings(deps, q);
          tally.filings++;
        } catch (error) {
          log.warn('quotes.filings_failed', errorFields(error));
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, filer));
  }
  return tally;
}

/**
 * The ports from the environment: either may be missing until it's set up. Pass `budget` wherever
 * prices are fetched, so every caller shares Tiingo's hourly allowance.
 */
export function quotePortsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  budget?: { counters: Counters; now: () => Date },
): {
  prices: PricesPort | null;
  earnings: EarningsPort | null;
} {
  const key = env['TIINGO_API_KEY']?.trim();
  const contact = env['SEC_CONTACT_EMAIL']?.trim();
  const tiingo = key && /^[A-Za-z0-9]{20,80}$/.test(key) ? tiingoPrices(key) : null;
  return {
    prices: tiingo && budget ? budgetedPrices(tiingo, budget.counters, budget.now) : tiingo,
    earnings: contact && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) ? secEarnings(contact) : null,
  };
}

export type { QuoteSummary };

/**
 * Refresh every stock held (shares left in any lot) or watched, then give each watched stock
 * still missing its "price when added" the latest close. A watched stock that has never had a
 * price and that the price source doesn't know is marked `notFound` (a mistyped ticker, most
 * likely), so the screen can say so; it isn't removed.
 */
export async function refreshShares(
  deps: QuoteDeps,
  minAgeMs: number,
  /** Stop starting new work after this long (see refreshQuotes). */
  timeBudgetMs = REFRESH_TIME_BUDGET_MS,
): Promise<RefreshTally> {
  const [lots, watches] = await Promise.all([
    deps.store.list('lot', lotRecordSchema),
    deps.store.list('watch', watchRecordSchema),
  ]);
  const heldTickers = lots.filter((l) => sharesLeft(l.data) > 0).map((l) => l.data.ticker);
  // With any lot recorded, the benchmark is kept up to date too: the live record follows each
  // lot's dollars in it.
  const tickers = [
    ...heldTickers,
    ...(lots.length > 0 ? [BENCHMARK] : []),
    ...watches.map((w) => w.data.ticker),
  ];
  const unknown = new Set<string>();
  const tally = await refreshQuotes(
    deps,
    tickers,
    minAgeMs,
    (t) => unknown.add(t),
    new Set(lots.length > 0 ? [...heldTickers, BENCHMARK] : heldTickers),
    timeBudgetMs,
    lotDays(lots.map((l) => l.data)),
  );
  const missing = watches.filter((w) => w.data.addedCloseCents === null);
  if (missing.length > 0) {
    const quotes = await deps.store.getMany(
      'quote',
      missing.map((w) => deps.quoteId(w.data.ticker)),
      quoteRecordSchema,
    );
    await deps.store.putMany(
      'watch',
      missing.flatMap((w): { id: string; data: WatchRecord }[] => {
        const { ticker, addedOn, createdAt } = w.data;
        const q = quotes.get(deps.quoteId(ticker));
        if (q) {
          // Found after all (notFound, if set, is dropped).
          return [
            { id: w.id, data: { ticker, addedOn, createdAt, addedCloseCents: q.closeCents } },
          ];
        }
        if (unknown.has(ticker) && !w.data.notFound) {
          return [{ id: w.id, data: { ...w.data, notFound: true } }];
        }
        return [];
      }),
    );
  }
  return tally;
}

/** Drop a stock's quote once nothing holds or watches it. */
export async function dropQuoteIfUnused(deps: QuoteDeps, ticker: string): Promise<void> {
  const [lots, watches] = await Promise.all([
    deps.store.list('lot', lotRecordSchema),
    deps.store.list('watch', watchRecordSchema),
  ]);
  const used =
    lots.some((l) => l.data.ticker === ticker && sharesLeft(l.data) > 0) ||
    watches.some((w) => w.data.ticker === ticker) ||
    // The live record follows every lot in the benchmark, held or not.
    (ticker === BENCHMARK && lots.length > 0);
  if (!used) await deps.store.delete('quote', [deps.quoteId(ticker)]);
}
