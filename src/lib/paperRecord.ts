/**
 * The live record on paper (docs/SATELLITE_SPEC.md section 9 and step 4b), worked out from the
 * saved month-ends alone. Nothing here is real money.
 *
 * - **Design M as tested.** At the first month-end with a ranking it buys the 15 highest-ranked
 *   stocks in equal amounts, at most 4 a sector. Each September month-end it sells a holding
 *   whose rank is outside the top half, that has become a financial company, has no score, or is
 *   no longer on the list, and buys the highest-ranked stocks not held with what that brings, in
 *   equal amounts, until 15 are held. Holdings kept are left alone. These are the registered
 *   rules (docs/PREREGISTRATION.md section 4), as scripts/design_test.py runs them.
 * - **The plan as traded.** One dollar at every month-end buys the highest-ranked stock not
 *   held, at most 4 a sector, until 15 are held; after that it tops up the smallest holding still
 *   in the top half. Each holding is reviewed 13 month-ends after it was bought and every 12
 *   after that, and sold when it is outside the top half or has no rank; the proceeds buy the
 *   next stock. As scripts/plan_simulation.py runs it, with no tax.
 * - **VOO** over the same months, and with the same deposits for the plan.
 * - **The ranking's quarterly rank correlation** across every scored stock, and where each
 *   registered stop rule stands.
 *
 * After tax (design M and VOO only): a gain is taxed when sold, with losses carried forward, a
 * dividend is taxed in the month paid, and both are sold and taxed at the end.
 *
 * A month counts once its month-end has settled (`settled`). A holding with no return for a
 * month stays at its last value, as cash, and is listed. Pure; shared by the API and the browser.
 */
import { z } from 'zod';
import { MAX_STOCKS, SECTOR_CAP, UNKNOWN_SECTOR } from './buyRule.js';
import { isoDateSchema, monthSchema } from './commonSchemas.js';
import { addMonths, monthOf } from './dates.js';
import { DEFAULT_FACTOR_SETTINGS, factorScores } from './factorScore.js';
import { spearman } from './regression.js';
import { keptTo, SELL_LINE } from './reviewRule.js';
import { tickerSchema } from './shares.js';
import type { SnapshotRecord, SnapshotStock } from './snapshots.js';

/** The first month-end the app ranked by design M. */
export const PAPER_START = '2026-11';
/** The registered tax rate on long-term gains and dividends. */
export const PAPER_TAX = 0.15;
/** Design M as tested is reviewed at this month's end. */
export const REVIEW_MONTH = '09';
/** The plan's first review of a holding, in month-ends after it was bought, and the gap after. */
export const PLAN_FIRST_REVIEW = 13;
export const PLAN_REVIEW_EVERY = 12;
/** A rank correlation needs at least this many stocks. */
export const IC_MIN_STOCKS = 20;
/** The registered stop rules apply after this many live months. */
export const STOP_AFTER_MONTHS = 60;
export const STOP_IC = 0.01;
export const STOP_GAP_POINTS = 15;
export const STOP_TURNOVER_BPS = 4500;
/** A month-end is taken as settled this many days into the next month, whatever is still behind. */
const SETTLED_BY_DAY = 6;

const growth = z.number().nonnegative();
const bps = z.number().int();

const holdingSchema = z.object({
  ticker: tickerSchema,
  sector: z.string().max(60),
  /** The month-end it was bought at. */
  bought: monthSchema,
  /** Its share of the portfolio now, in hundredths of a percent. */
  shareBps: bps,
  /** Its growth since it was bought (1.08 is up 8%); the plan's includes later top-ups. */
  growth: growth.nullable(),
});

export const paperRecordSchema = z.object({
  /** The month-end both portfolios began at. */
  start: monthSchema,
  /** The latest month-end the values run to. */
  through: monthSchema,
  /** Whole months of returns counted. */
  months: z.number().int().nonnegative(),
  /** A month-end that has passed but hasn't settled yet. */
  settling: monthSchema.nullable(),
  /** VOO from the start: growth of one dollar, before tax and after. */
  benchmark: z.object({ growth, afterTax: growth }),
  designM: z.object({
    growth,
    afterTax: growth,
    holdings: z.array(holdingSchema).max(MAX_STOCKS),
    cashBps: bps,
    /** The start and each September review since, oldest first. */
    reviews: z
      .array(
        z.object({
          month: monthSchema,
          /** What was sold, as a share of the portfolio then. */
          soldBps: bps,
          sold: z.array(z.object({ ticker: tickerSchema, why: z.string().max(60) })).max(50),
          bought: z.array(tickerSchema).max(50),
        }),
      )
      .max(100),
    /** Holdings that had no return for a month and were counted as cash from then. */
    asCash: z.array(z.object({ ticker: tickerSchema, from: monthSchema })).max(100),
  }),
  plan: z.object({
    /** Dollars put in: one at every month-end from the start. */
    deposits: z.number().int().nonnegative(),
    value: growth,
    /** The same deposits in VOO. */
    benchmark: growth,
    holdings: z.array(holdingSchema).max(MAX_STOCKS),
    cashBps: bps,
    /** Sold over the last 12 month-ends, as a share of the portfolio now. */
    soldLast12Bps: bps,
  }),
  ic: z.object({
    /** Each quarter-end whose next three months are in, oldest first. */
    quarters: z
      .array(
        z.object({
          month: monthSchema,
          /** Null with fewer than IC_MIN_STOCKS stocks. */
          ic: z.number().nullable(),
          stocks: z.number().int().nonnegative(),
        }),
      )
      .max(400),
    average: z.number().nullable(),
  }),
  stop: z.object({
    /** Whether five live years have passed: only then do the rules apply. */
    applies: z.boolean(),
    /** Design M's total return less VOO's, before tax, in percentage points. */
    gapPoints: z.number(),
    /** What the latest September review sold; null before the first one. */
    turnoverBps: bps.nullable(),
    /** The rules that are broken, once they apply. */
    broken: z.array(z.enum(['ic', 'gap', 'turnover'])).max(3),
  }),
});
export type PaperRecord = z.infer<typeof paperRecordSchema>;

/** The stored record: the summary and when it was worked out. */
export const paperRecordStoredSchema = z.object({
  computedAt: z.iso.datetime(),
  asOf: isoDateSchema,
  record: paperRecordSchema.nullable(),
});

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const toBps = (share: number) => Math.round(share * 10_000);

/**
 * Whether a month-end can be counted: the month is over, and every stock in it is at the month's
 * last close, or enough days of the next month have passed for the stragglers to be left behind.
 */
export function settled(snapshot: SnapshotRecord, today: string): boolean {
  if (snapshot.month >= monthOf(today)) return false;
  const latest = snapshot.stocks.reduce((d, s) => (s.asOf > d ? s.asOf : d), '');
  const allThere =
    latest.slice(0, 7) === snapshot.month && snapshot.stocks.every((s) => s.asOf === latest);
  const cutOff = `${addMonths(snapshot.month, 1)}-${String(SETTLED_BY_DAY).padStart(2, '0')}`;
  return allThere || today >= cutOff;
}

/** A month-end ranked by design M. */
interface Ranked {
  month: string;
  /** Tickers with a score, best first. */
  order: string[];
  place: ReadonlyMap<string, number>;
  score: ReadonlyMap<string, number>;
  /** The lowest rank still in the top half. */
  keepTo: number;
  sector: (ticker: string) => string;
  /** Every stock in the month-end. */
  stocks: ReadonlyMap<string, SnapshotStock>;
  financial: ReadonlySet<string>;
}

function rank(snapshot: SnapshotRecord): Ranked {
  const { byTicker } = factorScores(
    snapshot.stocks.map((s) => ({ ticker: s.ticker, figures: s })),
    DEFAULT_FACTOR_SETTINGS,
  );
  const scored = [...byTicker]
    .flatMap(([ticker, f]) =>
      f.rank === null || f.score === null ? [] : [{ ticker, rank: f.rank, score: f.score }],
    )
    .sort((a, b) => a.rank - b.rank);
  return {
    month: snapshot.month,
    order: scored.map((s) => s.ticker),
    place: new Map(scored.map((s) => [s.ticker, s.rank])),
    score: new Map(scored.map((s) => [s.ticker, s.score])),
    keepTo: keptTo(scored.length, SELL_LINE),
    sector: (ticker) => byTicker.get(ticker)?.sector ?? UNKNOWN_SECTOR,
    stocks: new Map(snapshot.stocks.map((s) => [s.ticker, s])),
    financial: new Set([...byTicker].filter(([, f]) => f.financial).map(([t]) => t)),
  };
}

/** A month's total return and its price part; null when the stock has none for the month. */
type Return = { total: number; price: number } | null;

function returnOf(stock: SnapshotStock | undefined): Return {
  const total = stock?.totalReturn;
  if (total === null || total === undefined) return null;
  return { total, price: stock?.priceReturn ?? total };
}

/** A month's growth of a value and its cost: the dividend is taxed, and what is left adds to cost. */
function grow(value: number, basis: number, r: Return, tax: number): [number, number] {
  if (!r) return [value, basis];
  if (tax === 0) return [value * (1 + r.total), basis];
  const kept = value * (r.total - r.price) * (1 - tax);
  return [value * (1 + r.price) + kept, basis + kept];
}

/** Why design M sells a holding at a review; null when it is kept. */
function sellReason(ticker: string, at: Ranked): string | null {
  if (!at.stocks.has(ticker)) return 'no longer on the list';
  if (at.financial.has(ticker)) return 'now a financial company';
  const place = at.place.get(ticker);
  if (place === undefined) return 'no score';
  return place > at.keepTo ? 'out of the top half' : null;
}

interface Position {
  ticker: string;
  sector: string;
  bought: string;
  value: number;
  basis: number;
  startValue: number;
  /** The plan's: the month-end it was bought at, counted from the start. */
  boughtAt: number;
}

type Review = PaperRecord['designM']['reviews'][number];

interface DesignRun {
  value: number;
  afterSelling: number;
  held: Position[];
  cash: number;
  reviews: Review[];
  asCash: { ticker: string; from: string }[];
}

/** Design M as tested, from the first month-end to the last, at a tax rate. */
function runDesign(months: readonly Ranked[], tax: number): DesignRun {
  const held = new Map<string, Position>();
  let cash = 1;
  let carry = 0;
  const reviews: Review[] = [];
  const asCash: { ticker: string; from: string }[] = [];
  months.forEach((at, i) => {
    if (i === 0 || at.month.slice(5) === REVIEW_MONTH) {
      const sold: Review['sold'] = [];
      let realized = 0;
      let soldValue = 0;
      for (const [ticker, pos] of [...held]) {
        const why = sellReason(ticker, at);
        if (!why) continue;
        realized += pos.value - pos.basis;
        cash += pos.value;
        soldValue += pos.value;
        sold.push({ ticker, why });
        held.delete(ticker);
      }
      const total = cash + [...held.values()].reduce((n, p) => n + p.value, 0);
      // Tax on the net gain, after losses carried forward.
      const taxable = realized - carry;
      carry = Math.max(0, -taxable);
      cash -= tax * Math.max(0, taxable);

      const perSector = new Map<string, number>();
      for (const p of held.values()) perSector.set(p.sector, (perSector.get(p.sector) ?? 0) + 1);
      const wanted: string[] = [];
      for (const ticker of at.order) {
        if (held.size + wanted.length >= MAX_STOCKS) break;
        if (held.has(ticker)) continue;
        const sector = at.sector(ticker);
        if ((perSector.get(sector) ?? 0) >= SECTOR_CAP) continue;
        perSector.set(sector, (perSector.get(sector) ?? 0) + 1);
        wanted.push(ticker);
      }
      const buying = wanted.length > 0 && cash > 0;
      if (buying) {
        const each = cash / wanted.length;
        for (const ticker of wanted) {
          held.set(ticker, {
            ticker,
            sector: at.sector(ticker),
            bought: at.month,
            value: each,
            basis: each,
            startValue: each,
            boughtAt: i,
          });
        }
        cash = 0;
      }
      reviews.push({
        month: at.month,
        soldBps: total > 0 ? toBps(soldValue / total) : 0,
        sold,
        bought: buying ? wanted : [],
      });
    }
    const next = months[i + 1];
    if (!next) return;
    for (const pos of held.values()) {
      const r = returnOf(next.stocks.get(pos.ticker));
      if (!r && !asCash.some((c) => c.ticker === pos.ticker && c.from > pos.bought)) {
        asCash.push({ ticker: pos.ticker, from: next.month });
      }
      [pos.value, pos.basis] = grow(pos.value, pos.basis, r, tax);
    }
  });
  const positions = [...held.values()];
  const value = cash + positions.reduce((n, p) => n + p.value, 0);
  const unrealized = positions.reduce((n, p) => n + p.value - p.basis, 0);
  return {
    value,
    afterSelling: value - tax * Math.max(0, unrealized - carry),
    held: positions,
    cash,
    reviews,
    asCash,
  };
}

interface PlanRun {
  deposits: number;
  value: number;
  benchmark: number;
  held: Position[];
  cash: number;
  soldLast12: number;
}

/** The plan as traded: a dollar at every month-end. `fund` gives VOO's return into a month. */
function runPlan(months: readonly Ranked[], fund: (month: string) => number): PlanRun {
  const held = new Map<string, Position>();
  let cash = 0;
  let benchmark = 0;
  const sales: { at: number; value: number }[] = [];
  months.forEach((at, i) => {
    // Each holding's yearly review.
    const proceeds: number[] = [];
    for (const [ticker, pos] of [...held]) {
      const age = i - pos.boughtAt;
      if (age < PLAN_FIRST_REVIEW || (age - PLAN_FIRST_REVIEW) % PLAN_REVIEW_EVERY !== 0) continue;
      const place = at.place.get(ticker);
      if (place !== undefined && place <= at.keepTo) continue;
      proceeds.push(pos.value);
      sales.push({ at: i, value: pos.value });
      held.delete(ticker);
    }
    const nextNew = (): string | null => {
      if (held.size >= MAX_STOCKS) return null;
      const perSector = new Map<string, number>();
      for (const p of held.values()) perSector.set(p.sector, (perSector.get(p.sector) ?? 0) + 1);
      return (
        at.order.find((t) => !held.has(t) && (perSector.get(at.sector(t)) ?? 0) < SECTOR_CAP) ??
        null
      );
    };
    const put = (ticker: string, amount: number) => {
      const pos = held.get(ticker);
      if (pos) {
        pos.value += amount;
        pos.startValue += amount;
      } else {
        held.set(ticker, {
          ticker,
          sector: at.sector(ticker),
          bought: at.month,
          value: amount,
          basis: amount,
          startValue: amount,
          boughtAt: i,
        });
      }
    };
    cash += 1;
    benchmark += 1;
    // Each sale's proceeds buy one replacement; what finds none waits as cash.
    for (const amount of proceeds) {
      const ticker = nextNew();
      if (ticker === null) cash += amount;
      else put(ticker, amount);
    }
    let target = nextNew();
    if (target === null && held.size > 0) {
      // Fifteen held: the month's dollar tops up the smallest holding still in the top half.
      const inTop = [...held.values()]
        .filter((p) => (at.place.get(p.ticker) ?? Infinity) <= at.keepTo)
        .sort((a, b) => a.value - b.value || a.ticker.localeCompare(b.ticker));
      target = inTop[0]?.ticker ?? null;
    }
    if (target !== null) {
      put(target, cash);
      cash = 0;
    }
    const next = months[i + 1];
    if (!next) return;
    for (const pos of held.values()) {
      const r = returnOf(next.stocks.get(pos.ticker));
      if (r) pos.value *= 1 + r.total;
    }
    benchmark *= 1 + fund(next.month);
  });
  const last = months.length - 1;
  const positions = [...held.values()];
  return {
    deposits: months.length,
    value: cash + positions.reduce((n, p) => n + p.value, 0),
    benchmark,
    held: positions,
    cash,
    soldLast12: sales.filter((s) => last - s.at < 12).reduce((n, s) => n + s.value, 0),
  };
}

function holdingsOf(held: readonly Position[], total: number): PaperRecord['designM']['holdings'] {
  return [...held]
    .sort((a, b) => b.value - a.value || a.ticker.localeCompare(b.ticker))
    .map((p) => ({
      ticker: p.ticker,
      sector: p.sector,
      bought: p.bought,
      shareBps: total > 0 ? toBps(p.value / total) : 0,
      growth: p.startValue > 0 ? round6(p.value / p.startValue) : null,
    }));
}

/** The rank correlation at each quarter-end whose next three months are counted. */
function quarterlyIc(months: readonly Ranked[]): PaperRecord['ic'] {
  const quarters: PaperRecord['ic']['quarters'] = [];
  months.forEach((at, i) => {
    if (!['03', '06', '09', '12'].includes(at.month.slice(5))) return;
    const ahead = months.slice(i + 1, i + 4);
    if (ahead.length < 3) return;
    const scores: number[] = [];
    const returns: number[] = [];
    for (const ticker of at.order) {
      let grown = 1;
      let complete = true;
      for (const m of ahead) {
        const r = returnOf(m.stocks.get(ticker));
        if (!r) complete = false;
        else grown *= 1 + r.total;
      }
      if (!complete) continue;
      scores.push(at.score.get(ticker) ?? 0);
      returns.push(grown - 1);
    }
    const ic = scores.length >= IC_MIN_STOCKS ? spearman(scores, returns) : null;
    quarters.push({
      month: at.month,
      ic: ic === null ? null : round6(ic),
      stocks: scores.length,
    });
  });
  const known = quarters.flatMap((q) => (q.ic === null ? [] : [q.ic]));
  return {
    quarters,
    average: known.length > 0 ? round6(known.reduce((a, b) => a + b, 0) / known.length) : null,
  };
}

/**
 * The record from every saved month-end, as of a day. Null until the first month-end with enough
 * ranked stocks has settled.
 */
export function paperRecord(
  snapshots: readonly SnapshotRecord[],
  today: string,
): PaperRecord | null {
  const byMonth = new Map(snapshots.map((s) => [s.month, s]));
  const usable = (month: string) => {
    const s = byMonth.get(month);
    return s && settled(s, today) ? s : undefined;
  };
  // The first settled month-end, from the start month on, with fifteen stocks to buy.
  const first = snapshots
    .filter((s) => s.month >= PAPER_START && settled(s, today))
    .sort((a, b) => a.month.localeCompare(b.month))
    .find((s) => rank(s).order.length >= MAX_STOCKS);
  if (!first) return null;

  // Every month-end after it, in a row, that has settled with VOO's return in.
  const chain: SnapshotRecord[] = [first];
  for (let m = addMonths(first.month, 1); ; m = addMonths(m, 1)) {
    const next = usable(m);
    if (next?.benchmarkReturn === undefined) break;
    chain.push(next);
  }
  const months = chain.map(rank);
  const last = chain.at(-1) ?? first;
  const after = byMonth.get(addMonths(last.month, 1));
  const settling = after && after.month < monthOf(today) ? after.month : null;

  // VOO over the same months, before tax and after.
  let fundValue = 1;
  let fundTaxed = 1;
  let fundBasis = 1;
  for (const s of chain.slice(1)) {
    const r = {
      total: s.benchmarkReturn ?? 0,
      price: s.benchmarkPriceReturn ?? s.benchmarkReturn ?? 0,
    };
    [fundValue] = grow(fundValue, 1, r, 0);
    [fundTaxed, fundBasis] = grow(fundTaxed, fundBasis, r, PAPER_TAX);
  }
  const fundAfterTax = fundTaxed - PAPER_TAX * Math.max(0, fundTaxed - fundBasis);

  const design = runDesign(months, 0);
  const taxed = runDesign(months, PAPER_TAX);
  const plan = runPlan(months, (month) => byMonth.get(month)?.benchmarkReturn ?? 0);
  const ic = quarterlyIc(months);

  const liveMonths = months.length - 1;
  const applies = liveMonths >= STOP_AFTER_MONTHS;
  // Adding 0 turns a negative zero into zero.
  const gapPoints = Math.round((design.value - fundValue) * 10_000) / 100 + 0;
  const turnoverBps = design.reviews.length > 1 ? (design.reviews.at(-1)?.soldBps ?? null) : null;
  const broken: PaperRecord['stop']['broken'] = [];
  if (applies) {
    if (ic.average !== null && ic.average <= STOP_IC) broken.push('ic');
    if (gapPoints < -STOP_GAP_POINTS) broken.push('gap');
    if (turnoverBps !== null && turnoverBps > STOP_TURNOVER_BPS) broken.push('turnover');
  }

  return {
    start: first.month,
    through: last.month,
    months: liveMonths,
    settling,
    benchmark: { growth: round6(fundValue), afterTax: round6(fundAfterTax) },
    designM: {
      growth: round6(design.value),
      afterTax: round6(taxed.afterSelling),
      holdings: holdingsOf(design.held, design.value),
      cashBps: design.value > 0 ? toBps(design.cash / design.value) : 0,
      reviews: design.reviews,
      asCash: design.asCash,
    },
    plan: {
      deposits: plan.deposits,
      value: round6(plan.value),
      benchmark: round6(plan.benchmark),
      holdings: holdingsOf(plan.held, plan.value),
      cashBps: plan.value > 0 ? toBps(plan.cash / plan.value) : 0,
      soldLast12Bps: plan.value > 0 ? toBps(plan.soldLast12 / plan.value) : 0,
    },
    ic,
    stop: { applies, gapPoints, turnoverBps, broken },
  };
}
