/**
 * Design M's four figures for one stock (docs/PREREGISTRATION.md sections 2 and 10, and
 * docs/SATELLITE_SPEC.md): cash profitability, cash value, net payout yield and residual
 * momentum, with the parts each is worked out from so a figure can be checked by hand.
 *
 * This is the app's copy of scripts/design_signals.py, held to the same numbers by the shared
 * cases in designM.fixture.json (both sides are tested against that file). Every rule here is the
 * research script's:
 *
 * - Filings count when they were filed at least two business days before the date, and a period
 *   that ended more than 200 days before it is too old to use.
 * - Cash profit over 12 months is operating income + R&D - accruals where an operating income
 *   line is filed; else revenue - cost of revenue - SG&A - accruals; else gross profit (and then
 *   there is no cash value). Accruals are the year's change in receivables and inventory, less
 *   the change in payables and deferred revenue.
 * - A 12-month figure joins the periods of all a concept's labels, since companies change label.
 * - Net payout yield is the year's dividends per share over the close, less the change in the
 *   share count over the year, both counts under one label and in the date's share terms. A count
 *   more than 500 times above or below the label's middle count is a filing error and set aside.
 * - Residual momentum regresses 36 months of the stock's return above the Treasury-bill rate on
 *   the three Fama-French factors, and divides the sum of the leftovers over the 11 months
 *   before the latest by their standard deviation.
 *
 * One thing differs from the test, and only on the day. The factor file comes out some weeks
 * after a month ends, so the latest month or two are missing when a month-end is ranked. Those
 * months' leftovers are then estimated from the market's own return (residualMomentum says how),
 * and the figure records how many months were. The research script has the same estimate
 * (residual_momentum_live) and the shared cases cover it.
 *
 * Pure. Dates are YYYY-MM-DD, months YYYY-MM, money in dollars as filed.
 */
import { addMonths, daysInMonth } from './dates.js';
import { trailingTwelveMonths, type FilingFacts, type SecFact } from './fundamentals.js';
import type { MarketFactors } from './marketFactors.js';
import { addYears, type DesignMFigures } from './shares.js';

/** A period that ended more than this many days before the date is too old to use. */
export const STALE_DAYS = 200;
/** A share count this many times above or below the label's middle count is set aside. */
export const MISCOUNT = 500;
export const REGRESSION_MONTHS = 36;
/** The months summed: the 11 before the latest one. */
export const MOMENTUM_MONTHS = 11;
/** How many months missing from the factor file may be filled in from the market's return. */
export const MAX_FACTOR_GAP = 3;

export const FROM_OPERATING = 'operating income';
export const FROM_LINES = 'revenue, cost and SG&A';
export const FROM_GROSS = 'gross profit';
export type CashProfitSource = typeof FROM_OPERATING | typeof FROM_LINES | typeof FROM_GROSS;

/** The XBRL labels each concept is read from, in the research script's order of preference. */
const TAGS = {
  operatingIncome: ['OperatingIncomeLoss'],
  rnd: ['ResearchAndDevelopmentExpense'],
  rndOther: [
    'ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost',
    'ResearchAndDevelopmentExpenseSoftwareExcludingAcquiredInProcessCost',
  ],
  revenue: ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet'],
  cogs: ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold'],
  sga: ['SellingGeneralAndAdministrativeExpense'],
  grossProfit: ['GrossProfit'],
  assets: ['Assets'],
  equity: [
    'StockholdersEquity',
    'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
  ],
  cash: [
    'CashAndCashEquivalentsAtCarryingValue',
    'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents',
  ],
  receivables: ['AccountsReceivableNetCurrent'],
  inventory: ['InventoryNet'],
  payables: ['AccountsPayableCurrent'],
  deferredRevenue: ['ContractWithCustomerLiabilityCurrent', 'DeferredRevenueCurrent'],
  shares: [
    'dei:EntityCommonStockSharesOutstanding',
    'CommonStockSharesOutstanding',
    'WeightedAverageNumberOfDilutedSharesOutstanding',
  ],
} as const;
type Concept = keyof typeof TAGS;

/** Every label these figures read, for the fetcher. */
export const DESIGN_M_TAGS: readonly string[] = [...new Set(Object.values(TAGS).flat())];

/** One day of prices, as the price source sends it. */
export interface Bar {
  date: string;
  /** As traded. */
  close: number;
  /** Adjusted for splits and dividends. */
  adjClose: number;
  /** Dividend per share paid that day, in that day's share terms. */
  divCash: number;
  /** 1 on most days; 10 on the day of a 10-for-1 split. */
  splitFactor: number;
}

const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;
const daysBetween = (a: string, b: string) => dayNumber(b) - dayNumber(a);
const dateOf = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const fromReports = (f: SecFact) => f.form === undefined || /^10-[KQ]/.test(f.form);

/** The last filing date that counts for a date: two business days before it (Monday to Friday). */
export function filingCutoff(t: string): string {
  let day = dayNumber(t);
  // 1970-01-01 was a Thursday: 0 is Sunday.
  const weekday = (d: number) => (((d + 4) % 7) + 7) % 7;
  const business = (d: number) => weekday(d) !== 0 && weekday(d) !== 6;
  while (!business(day)) day--;
  for (let back = 0; back < 2;) {
    day--;
    if (business(day)) back++;
  }
  return dateOf(day);
}

/** The last calendar day of a month. */
export const monthEndDate = (month: string) =>
  `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;

/**
 * Facts for periods ending by `t` that were filed by the cutoff, one per period: the latest
 * filing of it by then (a restatement filed later doesn't count).
 */
export function knownFacts(facts: readonly SecFact[], t: string, cutoff: string): SecFact[] {
  const best = new Map<string, SecFact>();
  for (const f of facts) {
    if (!fromReports(f) || f.end > t || f.filed > cutoff) continue;
    const key = `${f.start ?? ''}/${f.end}`;
    const seen = best.get(key);
    if (!seen || f.filed > seen.filed) best.set(key, f);
  }
  return [...best.values()];
}

/** The concept's known facts from whichever of its labels has the most recent period. */
function pickTag(company: FilingFacts, concept: Concept, t: string, cutoff: string): SecFact[] {
  let chosen: SecFact[] = [];
  let latest = '';
  for (const tag of TAGS[concept]) {
    const facts = knownFacts(company[tag] ?? [], t, cutoff);
    const end = facts.reduce((e, f) => (f.end > e ? f.end : e), '');
    if (end > latest) {
      chosen = facts;
      latest = end;
    }
  }
  return chosen;
}

/**
 * A figure's 12-month total from the periods of all its labels together: where one period is
 * filed under two labels, the first label in the list is used. R&D is read under its plain label
 * and the two that leave out bought-in research.
 */
function twelveMonths(
  company: FilingFacts,
  concept: Concept,
  t: string,
  cutoff: string,
): number | null {
  const tags: readonly string[] =
    concept === 'rnd' ? [...TAGS.rnd, ...TAGS.rndOther] : TAGS[concept];
  const periods = new Map<string, SecFact>();
  for (const tag of tags) {
    for (const f of knownFacts(company[tag] ?? [], t, cutoff)) {
      const key = `${f.start ?? ''}/${f.end}`;
      if (f.start !== undefined && !periods.has(key)) periods.set(key, f);
    }
  }
  return trailingTwelveMonths([...periods.values()], t);
}

/** The latest balance-sheet date known by the cutoff, when it is within 200 days of `t`. */
function balanceDate(company: FilingFacts, t: string, cutoff: string): string | null {
  let latest = '';
  for (const concept of ['assets', 'equity', 'cash'] as const) {
    for (const f of pickTag(company, concept, t, cutoff)) {
      if (f.start === undefined && f.end > latest) latest = f.end;
    }
  }
  return latest && daysBetween(latest, t) <= STALE_DAYS ? latest : null;
}

/** The balance on a date, or the nearest within `tolerance` days of it. */
function balance(facts: readonly SecFact[], on: string, tolerance = 0): number | null {
  let hit: SecFact | undefined;
  for (const f of facts) {
    if (f.start !== undefined) continue;
    const off = Math.abs(daysBetween(f.end, on));
    if (off <= tolerance && (!hit || off < Math.abs(daysBetween(hit.end, on)))) hit = f;
  }
  return hit?.val ?? null;
}

/**
 * The parts cash profit is worked out from, for the stock's page: the lines it came from, the
 * year's change in each balance (a missing balance counts as no change), and total assets. R&D
 * is 0 when no R&D line is filed.
 */
export type CashProfitParts = NonNullable<DesignMFigures['workings']['profit']>;

/** Twelve-month cash operating profit and total assets at `t`, or null without the figures. */
export function cashProfit(company: FilingFacts, t: string): CashProfitParts | null {
  const cutoff = filingCutoff(t);
  const date = balanceDate(company, t, cutoff);
  if (date === null) return null;
  const get = (c: Concept) => pickTag(company, c, t, cutoff);
  const flow = (c: Concept) => twelveMonths(company, c, t, cutoff);
  const assets = balance(get('assets'), date);
  if (assets === null || !(assets > 0)) return null;

  const operating = flow('operatingIncome');
  let beforeAccruals: number;
  let lines: Partial<CashProfitParts>;
  let source: CashProfitSource;
  if (operating !== null) {
    const rnd = flow('rnd') ?? 0;
    beforeAccruals = operating + rnd;
    source = FROM_OPERATING;
    lines = { operatingIncome: operating, rnd };
  } else {
    const revenue = flow('revenue');
    const cost = flow('cogs');
    const sga = flow('sga');
    if (revenue === null || cost === null || sga === null) {
      const filed = flow('grossProfit');
      const gross = filed ?? (revenue !== null && cost !== null ? revenue - cost : null);
      return gross === null
        ? null
        : { source: FROM_GROSS, balanceDate: date, grossProfit: gross, cashProfit: gross, assets };
    }
    beforeAccruals = revenue - cost - sga;
    source = FROM_LINES;
    lines = { revenue, cost, sga };
  }

  const change = (c: Concept) => {
    const facts = get(c);
    const now = balance(facts, date);
    const then = balance(facts, addYears(date, -1), 20);
    return now !== null && then !== null ? now - then : 0;
  };
  const receivablesChange = change('receivables');
  const inventoryChange = change('inventory');
  const payablesChange = change('payables');
  const deferredRevenueChange = change('deferredRevenue');
  const accruals = receivablesChange + inventoryChange - payablesChange - deferredRevenueChange;
  return {
    source,
    balanceDate: date,
    ...lines,
    receivablesChange,
    inventoryChange,
    payablesChange,
    deferredRevenueChange,
    cashProfit: beforeAccruals - accruals,
    assets,
  };
}

/**
 * The company's facts with impossible share counts set aside, and how many were: any count more
 * than MISCOUNT times above or below the middle count under the same label.
 */
export function withoutMiscounts(company: FilingFacts): { facts: FilingFacts; dropped: number } {
  const out: Record<string, readonly SecFact[]> = {};
  for (const [tag, facts] of Object.entries(company)) if (facts) out[tag] = facts;
  let dropped = 0;
  for (const tag of TAGS.shares) {
    const facts = company[tag] ?? [];
    const counts = facts
      .map((f) => f.val)
      .filter((v) => v > 0)
      .sort((a, b) => a - b);
    if (counts.length < 3) continue;
    const middle = counts[Math.floor(counts.length / 2)] ?? 0;
    const wrong = (f: SecFact) =>
      f.val > 0 && !(f.val >= middle / MISCOUNT && f.val <= middle * MISCOUNT);
    const kept = facts.filter((f) => !wrong(f));
    if (kept.length !== facts.length) {
      dropped += facts.length - kept.length;
      out[tag] = kept;
    }
  }
  return { facts: out, dropped };
}

/** Splits after one date up to another, multiplied: the later date's shares per share then. */
export function splitsBetween(bars: readonly Bar[], after: string, through: string): number {
  let factor = 1;
  for (const b of bars) {
    if (b.date > after && b.date <= through && b.splitFactor !== 1) factor *= b.splitFactor;
  }
  return factor;
}

/** The latest count known at `t`: the first of a list's entries with the latest period end. */
function latestCount(facts: readonly SecFact[], t: string): SecFact | undefined {
  let latest: SecFact | undefined;
  for (const f of facts) {
    if (daysBetween(f.end, t) > STALE_DAYS) continue;
    if (!latest || f.end > latest.end) latest = f;
  }
  return latest;
}

/** The latest share count under one label known at `t`, in `t`'s share terms. */
function sharesOn(company: FilingFacts, tag: string, t: string, bars: readonly Bar[]) {
  const latest = latestCount(knownFacts(company[tag] ?? [], t, filingCutoff(t)), t);
  if (!latest) return null;
  const shares = latest.val * splitsBetween(bars, latest.filed, t);
  return shares > 0 ? shares : null;
}

/**
 * Shares outstanding at `t` over shares a year before, less 1, both in `t`'s share terms and both
 * under the same label (the first of the preferred labels that has both).
 */
export function shareChange(company: FilingFacts, t: string, bars: readonly Bar[]): number | null {
  const before = addYears(t, -1);
  for (const tag of TAGS.shares) {
    const now = sharesOn(company, tag, t, bars);
    const then = sharesOn(company, tag, before, bars);
    if (now !== null && then !== null) return now / (then * splitsBetween(bars, before, t)) - 1;
  }
  return null;
}

/** The close times the latest share count of any kind known at `t`, in `t`'s share terms. */
export function marketValue(
  company: FilingFacts,
  t: string,
  close: number,
  bars: readonly Bar[],
): number | null {
  const latest = latestCount(pickTag(company, 'shares', t, filingCutoff(t)), t);
  if (!latest) return null;
  const shares = latest.val * splitsBetween(bars, latest.filed, t);
  return shares > 0 ? close * shares : null;
}

/**
 * Dividends per share paid after one date up to another, in the share terms of the later date (a
 * dividend paid before a split is divided by it).
 */
export function dividendsBetween(bars: readonly Bar[], after: string, through: string): number {
  let total = 0;
  for (const b of bars) {
    if (b.date > after && b.date <= through && b.divCash) {
      total += b.divCash / splitsBetween(bars, b.date, through);
    }
  }
  return total;
}

/** Total return of each month, from adjusted closes at successive month-ends. */
export function monthlyReturns(bars: readonly Bar[]): Map<string, number> {
  const ends = new Map<string, number>();
  for (const b of bars) ends.set(b.date.slice(0, 7), b.adjClose);
  const out = new Map<string, number>();
  for (const [month, adj] of ends) {
    const prev = ends.get(addMonths(month, -1));
    if (prev !== undefined && prev > 0) out.set(month, adj / prev - 1);
  }
  return out;
}

/** Solves a small square system by elimination with pivoting; null when it has no one answer. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i] ?? 0]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r]?.[col] ?? 0) > Math.abs(m[pivot]?.[col] ?? 0)) pivot = r;
    }
    const top = m[pivot];
    if (!top || Math.abs(top[col] ?? 0) < 1e-14) return null;
    m[pivot] = m[col] ?? top;
    m[col] = top;
    for (let r = col + 1; r < n; r++) {
      const row = m[r];
      if (!row) continue;
      const k = (row[col] ?? 0) / (top[col] ?? 1);
      for (let c = col; c <= n; c++) row[c] = (row[c] ?? 0) - k * (top[c] ?? 0);
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    const row = m[r] ?? [];
    let sum = row[n] ?? 0;
    for (let c = r + 1; c < n; c++) sum -= (row[c] ?? 0) * (x[c] ?? 0);
    x[r] = sum / (row[r] ?? 1);
  }
  return x;
}

export interface ResidualMomentum {
  /** The month the window ends with. */
  month: string;
  value: number;
  /** The leftovers summed over the 11 months before `month`, and their standard deviation. */
  sum: number;
  spread: number;
  /** Months at the end whose leftovers were estimated from the market's return (0: none). */
  estimatedMonths: number;
}

/** The regression over the 36 months ending with `month`: its slopes and each month's leftover. */
function regression(returns: ReadonlyMap<string, number>, factors: MarketFactors, month: string) {
  const y: number[] = [];
  const x: number[][] = [];
  for (let k = REGRESSION_MONTHS - 1; k >= 0; k--) {
    const m = addMonths(month, -k);
    const r = returns.get(m);
    const f = factors[m];
    if (r === undefined || !f) return null;
    y.push(r - f[3] / 100);
    x.push([1, f[0] / 100, f[1] / 100, f[2] / 100]);
  }
  // Least squares through the normal equations: four unknowns, 36 months.
  const xtx = [0, 1, 2, 3].map((i) =>
    [0, 1, 2, 3].map((j) => x.reduce((s, row) => s + (row[i] ?? 0) * (row[j] ?? 0), 0)),
  );
  const xty = [0, 1, 2, 3].map((i) => x.reduce((s, row, k) => s + (row[i] ?? 0) * (y[k] ?? 0), 0));
  const beta = solve(xtx, xty);
  if (!beta) return null;
  const leftover = y.map(
    (v, k) => v - (x[k] ?? []).reduce((s, cell, i) => s + cell * (beta[i] ?? 0), 0),
  );
  return { beta, leftover };
}

/** The sum of the leftovers over the 11 months before the last, over their standard deviation. */
function momentumOf(leftover: readonly number[], month: string, estimatedMonths: number) {
  const used = leftover.slice(-(MOMENTUM_MONTHS + 1), -1);
  const sum = used.reduce((s, v) => s + v, 0);
  const mean = sum / used.length;
  const spread = Math.sqrt(used.reduce((s, v) => s + (v - mean) ** 2, 0) / (used.length - 1));
  return spread > 0 ? { month, value: sum / spread, sum, spread, estimatedMonths } : null;
}

/**
 * Residual momentum for the window ending with `month`.
 *
 * With the factors published for all 36 months it is the test's figure. When the latest one to
 * three months aren't published yet and `market` has the market's total return for them: the
 * regression runs over the 36 months ending with the latest published one, and each missing
 * month's leftover is the stock's return above the bill rate, less the regression's constant and
 * its market slope times the market's return above the bill rate (the latest published bill
 * rate; size and value are taken as 0 for those months). Null without the returns it needs.
 */
export function residualMomentum(
  returns: ReadonlyMap<string, number>,
  factors: MarketFactors,
  month: string,
  market?: Readonly<Record<string, number>> | null,
): ResidualMomentum | null {
  const exact = regression(returns, factors, month);
  if (exact) return momentumOf(exact.leftover, month, 0);
  const published = Object.keys(factors)
    .filter((m) => m <= month)
    .sort()
    .at(-1);
  if (!published || !market) return null;
  const missing: string[] = [];
  for (let m = addMonths(published, 1); m <= month; m = addMonths(m, 1)) missing.push(m);
  if (missing.length < 1 || missing.length > MAX_FACTOR_GAP) return null;
  const base = regression(returns, factors, published);
  const bill = (factors[published]?.[3] ?? 0) / 100;
  if (!base) return null;
  const leftover = [...base.leftover];
  for (const m of missing) {
    const r = returns.get(m);
    const mkt = market[m];
    if (r === undefined || mkt === undefined) return null;
    leftover.push(r - bill - (base.beta[0] ?? 0) - (base.beta[1] ?? 0) * (mkt - bill));
  }
  return momentumOf(leftover, month, missing.length);
}

/** The latest whole month at `t`: `t`'s own when `t` is its last day, else the month before. */
export function wholeMonthAt(t: string): string {
  const month = t.slice(0, 7);
  return t === monthEndDate(month) ? month : addMonths(month, -1);
}

/**
 * Residual momentum at `t`: for the latest whole month where it can be worked out or estimated,
 * else as it stood at the latest month the factors are published for.
 */
export function momentumAt(
  t: string,
  returns: ReadonlyMap<string, number>,
  factors: MarketFactors,
  market?: Readonly<Record<string, number>> | null,
): ResidualMomentum | null {
  const month = wholeMonthAt(t);
  const now = residualMomentum(returns, factors, month, market);
  if (now) return now;
  const published = Object.keys(factors)
    .filter((m) => m < month)
    .sort()
    .at(-1);
  return published ? residualMomentum(returns, factors, published) : null;
}

const round = (n: number, places: number) => {
  const scale = 10 ** places;
  const r = Math.round(n * scale) / scale;
  return Number.isFinite(r) ? r : null;
};

/**
 * All four figures at `t`, from the bars up to `t` and everything filed. `t` is the date the
 * figures are for: a month's last calendar day for a month-end, or the latest close's date.
 * Null without a close within a week of `t`.
 */
export function designMFigures(input: {
  t: string;
  /** Daily bars, oldest first; any after `t` are ignored. */
  bars: readonly Bar[];
  filings: FilingFacts | null;
  factors: MarketFactors | null;
  /** The market's total return by month, for months the factors aren't published for yet. */
  market?: Readonly<Record<string, number>> | null;
}): DesignMFigures | null {
  const { t } = input;
  const bars = input.bars.filter((b) => b.date <= t);
  const last = bars.at(-1);
  if (!last || daysBetween(last.date, t) > 7) return null;
  const close = last.close;

  let cashProfitability: number | null = null;
  let cashValue: number | null = null;
  let netPayoutYield: number | null = null;
  let workings: DesignMFigures['workings'] = {};
  if (input.filings) {
    const { facts: company, dropped } = withoutMiscounts(input.filings);
    const worth = marketValue(company, t, close, bars);
    const profit = cashProfit(company, t);
    if (profit) {
      cashProfitability = profit.cashProfit / profit.assets;
      if (profit.source !== FROM_GROSS && worth) cashValue = profit.cashProfit / worth;
    }
    const change = shareChange(company, t, bars);
    const paid = dividendsBetween(bars, addYears(t, -1), last.date);
    if (change !== null && close > 0) netPayoutYield = paid / close - change;
    workings = {
      ...(profit ? { profit } : {}),
      ...(worth === null ? {} : { marketValue: worth }),
      close,
      dividends12m: round(paid, 6) ?? 0,
      ...(change === null ? {} : { shareChange: round(change, 6) ?? 0 }),
      ...(dropped > 0 ? { shareCountsSetAside: dropped } : {}),
    };
  }

  const momentum = input.factors
    ? momentumAt(t, monthlyReturns(bars), input.factors, input.market)
    : null;

  return {
    asOf: last.date,
    cashProfitability: cashProfitability === null ? null : round(cashProfitability, 6),
    cashValue: cashValue === null ? null : round(cashValue, 6),
    netPayoutYield: netPayoutYield === null ? null : round(netPayoutYield, 6),
    residualMomentum: momentum ? round(momentum.value, 6) : null,
    momentumMonth: momentum?.month ?? null,
    momentumEstimatedMonths: momentum?.estimatedMonths ?? 0,
    workings: {
      ...workings,
      ...(momentum
        ? { momentum: { sum: round(momentum.sum, 6) ?? 0, spread: round(momentum.spread, 6) ?? 0 } }
        : {}),
    },
  };
}
