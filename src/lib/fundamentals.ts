/**
 * More published facts for a stock, each a plain figure, never combined into a score:
 *
 * - From the daily price history (Tiingo's adjusted closes, dividends reinvested): the return from
 *   about 12 months to 1 month ago, the last year's annualized volatility, and its largest
 *   peak-to-trough drop.
 * - From the company's own filings (SEC XBRL, 10-K and 10-Q only): earnings yield, book-to-market,
 *   free-cash-flow yield on enterprise value, gross profit to assets, and asset growth over a year.
 *   A figure is blank when the company doesn't report what it needs.
 *
 * Pure; the server calls it after fetching. Definitions are in docs/SHARES_SPEC.md.
 */
import { addDays, addYears } from './shares.js';

/** Trading days in a year, and in a month, for the price-history figures. */
export const TRADING_YEAR = 252;
export const TRADING_MONTH = 21;

const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;
const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);
const bps = (r: number) => (Number.isFinite(r) ? Math.round(r * 10_000) : null);

export interface PriceHistoryStats {
  /** Return from 252 to 21 trading days ago, in hundredths of a percent. */
  prior11m: number | null;
  /** Standard deviation of the last 252 daily returns × √252, in hundredths of a percent. */
  vol1y: number | null;
  /** Largest fall from a high over the last 252 trading days, as a negative return (or 0). */
  maxDrawdown1y: number | null;
}

/** The price-history figures from adjusted closes, oldest first; null without a year of history. */
export function priceHistoryStats(adjCloses: readonly number[]): PriceHistoryStats {
  const n = adjCloses.length;
  const last = n - 1;
  const at = (i: number) => adjCloses[i] ?? Number.NaN;
  const prior11m =
    n > TRADING_YEAR && at(last - TRADING_YEAR) > 0
      ? bps(at(last - TRADING_MONTH) / at(last - TRADING_YEAR) - 1)
      : null;

  let vol1y: number | null = null;
  if (n > TRADING_YEAR) {
    const r: number[] = [];
    for (let i = last - TRADING_YEAR + 1; i <= last; i++) r.push(at(i) / at(i - 1) - 1);
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    const variance = r.reduce((s, x) => s + (x - mean) ** 2, 0) / (r.length - 1);
    vol1y = bps(Math.sqrt(variance) * Math.sqrt(TRADING_YEAR));
  }

  let maxDrawdown1y: number | null = null;
  if (n >= TRADING_YEAR) {
    let peak = -Infinity;
    let worst = 0;
    for (let i = n - TRADING_YEAR; i <= last; i++) {
      peak = Math.max(peak, at(i));
      worst = Math.min(worst, at(i) / peak - 1);
    }
    maxDrawdown1y = bps(worst);
  }
  return { prior11m, vol1y, maxDrawdown1y };
}

// ---------------------------------------------------------------------------------------------
// Filings

/** One reported value from the SEC's XBRL data. Instants (balances) have no start. */
export interface SecFact {
  start?: string;
  end: string;
  val: number;
  filed: string;
  /** The form it came from (10-K, 10-Q, 8-K, …); only 10-K and 10-Q figures are used. */
  form?: string;
}

/**
 * The XBRL tags each figure is read from, in order of preference (companies differ, and some
 * switch tags over the years: the one with the most recent figure is used).
 */
export const CONCEPTS = {
  netIncome: ['NetIncomeLoss', 'ProfitLoss'],
  equity: [
    'StockholdersEquity',
    'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
  ],
  operatingCash: [
    'NetCashProvidedByUsedInOperatingActivities',
    'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations',
  ],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  grossProfit: ['GrossProfit'],
  /** Revenue and its direct cost: gross profit for companies that don't file it as one line. */
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'],
  costOfRevenue: ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
  assets: ['Assets'],
  longTermDebt: ['LongTermDebt'],
  longTermDebtNoncurrent: ['LongTermDebtNoncurrent'],
  longTermDebtCurrent: ['LongTermDebtCurrent'],
  shortTermBorrowings: ['ShortTermBorrowings'],
  commercialPaper: ['CommercialPaper'],
  cash: [
    'CashAndCashEquivalentsAtCarryingValue',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  ],
  /**
   * Shares outstanding: the cover page's count (dei), else the balance sheet's, else the diluted
   * weighted-average count for the latest period (companies with several share classes often
   * file the first two only per class, which this data leaves out).
   */
  shares: [
    'dei:EntityCommonStockSharesOutstanding',
    'CommonStockSharesOutstanding',
    'WeightedAverageNumberOfDilutedSharesOutstanding',
  ],
} as const;
export type Concept = keyof typeof CONCEPTS;

/** Facts by XBRL tag ("dei:" in front for the cover-page taxonomy, else us-gaap). */
export type FilingFacts = Partial<Record<string, readonly SecFact[]>>;

/** Every tag fundamentals reads, for the fetcher. */
export const FILING_TAGS: readonly string[] = [...new Set(Object.values(CONCEPTS).flat())];

const fromReports = (f: SecFact) => f.form === undefined || /^10-[KQ]/.test(f.form);

/** Only what had been filed by a date: the figures as they were known then. */
export function filedBy(filings: FilingFacts, date: string): FilingFacts {
  const out: Record<string, readonly SecFact[]> = {};
  for (const [tag, facts] of Object.entries(filings)) {
    out[tag] = (facts ?? []).filter((f) => f.filed <= date);
  }
  return out;
}

/** One figure per period: the latest filing of it wins (a later filing may restate it). */
function latestPerPeriod(facts: readonly SecFact[]): SecFact[] {
  const byKey = new Map<string, SecFact>();
  for (const f of facts) {
    if (!fromReports(f)) continue;
    const key = `${f.start ?? ''}/${f.end}`;
    const seen = byKey.get(key);
    if (!seen || f.filed > seen.filed) byKey.set(key, f);
  }
  return [...byKey.values()];
}

/** The concept's facts from whichever of its tags has the most recent period. */
function factsFor(filings: FilingFacts, concept: Concept): SecFact[] {
  let best: SecFact[] = [];
  let bestEnd = '';
  for (const tag of CONCEPTS[concept]) {
    const facts = latestPerPeriod(filings[tag] ?? []);
    const end = facts.reduce((e, f) => (f.end > e ? f.end : e), '');
    if (end > bestEnd) {
      best = facts;
      bestEnd = end;
    }
  }
  return best;
}

const near = (a: string, b: string, days: number) => Math.abs(daysBetween(a, b)) <= days;

/**
 * Banks, insurers, brokers and property trusts (SIC 6000–6799, the SEC's finance division):
 * their debt is the business itself and they report no cost of sales, so free-cash-flow yield on
 * enterprise value and gross profit to assets mean nothing for them and are left blank.
 */
export const isFinancial = (sic: number | null | undefined) =>
  sic !== null && sic !== undefined && sic >= 6000 && sic <= 6799;

/**
 * A flow (income or cash-flow item) over the last twelve months. Filings report year-to-date
 * figures (3, 6 or 9 months in a 10-Q; 12 in a 10-K), so: the latest year-to-date figure, plus
 * the last full year, less the same months a year earlier. Null without all three, or when the
 * latest period ended more than 200 days before `asOf`.
 */
export function trailingTwelveMonths(facts: readonly SecFact[], asOf: string): number | null {
  return ttmWithEnd(facts, asOf)?.value ?? null;
}

/** The twelve-month figure and the date its latest period ends. */
function ttmWithEnd(
  facts: readonly SecFact[],
  asOf: string,
): { value: number; end: string } | null {
  const periods = facts
    .filter((f) => f.start !== undefined && f.end <= asOf)
    .map((f) => ({ ...f, days: daysBetween(f.start ?? f.end, f.end) }))
    .filter((f) => f.days >= 80 && f.days <= 380);
  if (periods.length === 0) return null;
  const end = periods.reduce((e, f) => (f.end > e ? f.end : e), '');
  if (daysBetween(end, asOf) > 200) return null;
  // For the latest end, the longest period: the year-to-date one.
  const latest = periods.filter((f) => f.end === end).reduce((a, b) => (b.days > a.days ? b : a));
  if (latest.days >= 350) return { value: latest.val, end };
  const start = latest.start ?? latest.end;
  const year = periods.find((f) => f.days >= 350 && near(f.end, addDays(start, -1), 7));
  const before = periods.find(
    (f) =>
      Math.abs(f.days - latest.days) <= 15 &&
      near(f.start ?? f.end, addYears(start, -1), 10) &&
      near(f.end, addYears(latest.end, -1), 10),
  );
  return year && before ? { value: year.val + latest.val - before.val, end } : null;
}

/**
 * Gross profit over the last twelve months: the filed line, or revenue less its direct cost
 * over the same twelve months, whichever is more recent (the filed line on a tie).
 */
function grossProfitTtm(filings: FilingFacts, asOf: string): number | null {
  const filed = ttmWithEnd(factsFor(filings, 'grossProfit'), asOf);
  const revenue = ttmWithEnd(factsFor(filings, 'revenue'), asOf);
  const cost = ttmWithEnd(factsFor(filings, 'costOfRevenue'), asOf);
  const worked =
    revenue && revenue.end === cost?.end
      ? { value: revenue.value - cost.value, end: revenue.end }
      : null;
  if (filed && (!worked || filed.end >= worked.end)) return filed.value;
  return worked?.value ?? null;
}

/** A balance on a date (the latest filing of it), or null when none was reported then. */
const balanceOn = (facts: readonly SecFact[], date: string) =>
  facts.find((f) => f.start === undefined && f.end === date)?.val ?? null;

export interface Fundamentals {
  /** The balance-sheet date the figures come from. */
  asOf: string | null;
  /**
   * The latest balance-sheet date in the SEC's data, even when it's too old to use (then asOf
   * and every ratio are blank): says why a company's filing figures are missing.
   */
  latestBalance: string | null;
  /** Ratios in hundredths of a percent (a book-to-market of 0.35 is 3500). */
  earningsYield: number | null;
  bookToMarket: number | null;
  fcfYield: number | null;
  grossProfitability: number | null;
  assetGrowth: number | null;
}

export const NO_FUNDAMENTALS: Fundamentals = {
  asOf: null,
  latestBalance: null,
  earningsYield: null,
  bookToMarket: null,
  fcfYield: null,
  grossProfitability: null,
  assetGrowth: null,
};

/**
 * The filing ratios on `asOf` (the latest close's date):
 *
 * - Market value = the close × shares outstanding (the latest count, in today's share terms).
 * - Earnings yield = net income over the last twelve months ÷ market value.
 * - Book-to-market = stockholders' equity ÷ market value.
 * - FCF yield = (operating cash flow − capital spending, last twelve months) ÷ (market value +
 *   debt − cash). Debt is long-term debt (or its noncurrent and current parts) plus short-term
 *   borrowings and commercial paper where reported; blank when no debt figure is reported.
 * - Gross profitability = gross profit over the last twelve months ÷ total assets. Gross profit
 *   is the filed line, or revenue less cost of revenue where that's more recent.
 * - Asset growth = total assets ÷ total assets a year before − 1.
 *
 * Balances are from the latest balance-sheet date (within 200 days); a ratio is blank when any
 * part is missing or its denominator isn't above 0. For a financial company (isFinancial) FCF
 * yield and gross profitability are always blank.
 */
export function fundamentals(
  filings: FilingFacts | null,
  input: {
    asOf: string;
    close: number;
    splitsAfter: (date: string) => number;
    /** The SEC industry code, when known. */
    sic?: number | null | undefined;
  },
): Fundamentals {
  if (!filings) return NO_FUNDAMENTALS;
  const f = (c: Concept) => factsFor(filings, c);
  const assets = f('assets');
  const equity = f('equity');
  const cashFacts = f('cash');
  const balanceDates = [...assets, ...equity, ...cashFacts]
    .filter((x) => x.start === undefined && x.end <= input.asOf)
    .map((x) => x.end);
  const date = balanceDates.reduce((e, d) => (d > e ? d : e), '');
  if (!date) return NO_FUNDAMENTALS;
  if (daysBetween(date, input.asOf) > 200) return { ...NO_FUNDAMENTALS, latestBalance: date };
  const financial = isFinancial(input.sic);

  // Shares: the latest count, brought to today's share terms (a later split multiplies it).
  const sharesFacts = f('shares')
    .filter((x) => x.end <= input.asOf && daysBetween(x.end, input.asOf) <= 200)
    .sort((a, b) => a.end.localeCompare(b.end));
  const sharesFact = sharesFacts.at(-1);
  const shares = sharesFact ? sharesFact.val * input.splitsAfter(sharesFact.filed) : null;
  const marketValue = shares !== null && shares > 0 ? input.close * shares : null;

  const ttm = (c: Concept) => trailingTwelveMonths(f(c), input.asOf);
  const netIncome = ttm('netIncome');
  const operatingCash = ttm('operatingCash');
  const capex = ttm('capex');
  const grossProfit = financial ? null : grossProfitTtm(filings, input.asOf);
  const totalAssets = balanceOn(assets, date);
  const equityNow = balanceOn(equity, date);
  const cash = balanceOn(cashFacts, date);
  // The balance nearest a year before (within 20 days).
  const yearAgo = addYears(date, -1);
  const yearBefore = assets
    .filter((x) => x.start === undefined && near(x.end, yearAgo, 20))
    .sort((a, b) => Math.abs(daysBetween(a.end, yearAgo)) - Math.abs(daysBetween(b.end, yearAgo)))
    .at(0)?.val;

  const longTotal = balanceOn(f('longTermDebt'), date);
  const longNoncurrent = balanceOn(f('longTermDebtNoncurrent'), date);
  const longCurrent = balanceOn(f('longTermDebtCurrent'), date);
  const shortBorrowings = balanceOn(f('shortTermBorrowings'), date);
  const paper = balanceOn(f('commercialPaper'), date);
  const longTerm =
    longTotal ?? (longNoncurrent !== null ? longNoncurrent + (longCurrent ?? 0) : longCurrent);
  const debt =
    longTerm === null && shortBorrowings === null && paper === null
      ? null
      : (longTerm ?? 0) + (shortBorrowings ?? 0) + (paper ?? 0);
  const enterpriseValue =
    marketValue !== null && debt !== null && cash !== null ? marketValue + debt - cash : null;

  const over = (a: number | null, b: number | null) =>
    a === null || b === null || !(b > 0) ? null : bps(a / b);
  return {
    asOf: date,
    latestBalance: date,
    earningsYield: over(netIncome, marketValue),
    bookToMarket: over(equityNow, marketValue),
    fcfYield:
      financial || operatingCash === null || capex === null
        ? null
        : over(operatingCash - capex, enterpriseValue),
    grossProfitability: over(grossProfit, totalAssets),
    assetGrowth:
      totalAssets === null || yearBefore === undefined || !(yearBefore > 0)
        ? null
        : bps(totalAssets / yearBefore - 1),
  };
}
