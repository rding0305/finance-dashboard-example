/**
 * Check-in: the month's routine in order, from your own rules and settings. Where new cash goes
 * (the allocation bucket furthest below its target), what that buys (the bucket's fund, or the
 * stock the buy rule gives: src/lib/buyRule.ts), held stocks their yearly review flags, lots
 * about to turn long-term, and stocks in your top labels that you don't hold. It reports what
 * your rules say; it suggests nothing of its own. Pure.
 */
import { allocate, DEFAULT_CONTRIBUTION_CENTS, type Bucket } from '../../lib/allocation';
import { buyPlan, type BuyPlan, type RankedStock } from '../../lib/buyRule';
import type { FactorScore } from '../../lib/factorScore';
import { apartStocks, type ApartStock } from '../../lib/heldApart';
import {
  LOT_ACCOUNTS,
  lotNow,
  sharesLeft,
  type LotAccount,
  type LotRecord,
  type StockTotals,
} from '../../lib/shares';
import type { StockReview } from './sharesModel';

/** Lots turning long-term within this many days are listed. */
export const SOON_DAYS = 90;

export type CashStep =
  | { kind: 'no-buckets' }
  | { kind: 'on-target' }
  | {
      kind: 'bucket';
      name: string;
      currentBps: number;
      targetBps: number;
      /** The bucket that takes every stock not named in another: where individual stocks go. */
      forStocks: boolean;
      /** Nothing is in any bucket yet, so the largest target is the one furthest below. */
      empty: boolean;
      /**
       * Why this bucket, when the cash's account is known (docs/SATELLITE_SPEC.md, B4):
       * 'stocks-first': the cash is in a Roth IRA and the stock bucket is below its target.
       * 'roth-funds': it is in a Roth IRA and the stock bucket is at its target, so it goes to
       * the fund bucket furthest below. 'funds-only': it is in a taxable account, where stocks
       * aren't bought. 'furthest': no account given, the bucket furthest below of them all.
       */
      rule: 'stocks-first' | 'roth-funds' | 'funds-only' | 'furthest';
    }
  /** Taxable cash and no fund bucket below its target: the stocks are bought in the Roth IRA. */
  | { kind: 'funds-on-target'; stockBucket: string };

/** What the cash buys, once it has a bucket. */
export type BuyStep =
  | { kind: 'none' }
  /** A bucket with named tickers: its fund (or funds). */
  | { kind: 'fund'; bucket: string; tickers: string[] }
  /** The bucket for individual stocks: what the buy rule gives. */
  | { kind: 'stocks'; bucket: string; plan: BuyPlan; heldStocks: number };

/** Stocks held apart from the buckets, with what they are worth. */
export interface ApartStep {
  tickers: string[];
  valueCents: number;
}

export interface FlaggedStock {
  ticker: string;
  review: StockReview;
  /** Your Hold flag: it keeps the stock, so it isn't counted as one to look at. */
  hold: { note: string } | undefined;
}

export interface SoonLot {
  id: string;
  ticker: string;
  date: string;
  longTermFrom: string;
  days: number;
  gainCents: number | null;
}

export interface TopStock {
  ticker: string;
  rank: number;
  score: number;
  label: string;
}

export interface CheckInResult {
  headline: string;
  cash: CashStep;
  buy: BuyStep;
  /** Stocks you hold apart from the buckets; null when there are none. */
  apart: ApartStep | null;
  /** What your rule for those stocks gives: new plan lots to sell, and lots that meet it. */
  apartStocks: ApartStock[];
  /** Held stocks their yearly review flags, those without a Hold flag first. */
  flagged: FlaggedStock[];
  /** How many stocks are held at all. */
  heldCount: number;
  soon: SoonLot[];
  /** Stocks with a top label that nobody in the household holds, best rank first. */
  top: TopStock[];
  /** Whether the top list is worth opening this month, and why (or why not). */
  topOpen: boolean;
  topWhy: string;
}

export interface CheckInInput {
  buckets: readonly Bucket[];
  /** Stocks held apart from the buckets. */
  apart?: readonly string[];
  /** The cash to invest this month; null when not given. */
  amountCents?: number | null;
  /**
   * The account the cash is in. With it, B4 applies: Roth IRA cash buys stocks while their
   * bucket is below target, and taxable cash buys funds only. Without it, the cash goes to the
   * bucket furthest below target, whichever it is.
   */
  cashIn?: LotAccount;
  /** A held stock's sector, for the sector cap; null when not known. */
  sectorOf?: (ticker: string) => string | null;
  /** How many stocks have a score, for the top-half line. */
  scored?: number;
  /** The tax rate on a long-term gain, in hundredths of a percent. */
  taxBps?: number;
  /** This view's holdings, one per stock. */
  totals: readonly StockTotals[];
  /** This view's lots. */
  lots: readonly { id: string; data: LotRecord }[];
  today: string;
  currentMonth: string;
  priceOf: (ticker: string) => number | null;
  /** Tickers anyone in the household holds. */
  held: ReadonlySet<string>;
  scores: ReadonlyMap<string, FactorScore>;
  reviewOf: (ticker: string) => StockReview | null;
  holds: Readonly<Record<string, { note: string }>>;
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

function cashAndBuy(input: CheckInInput): Pick<CheckInResult, 'cash' | 'buy' | 'apart'> {
  const { buckets, totals } = input;
  if (buckets.length === 0)
    return { cash: { kind: 'no-buckets' }, buy: { kind: 'none' }, apart: null };
  const result = allocate(
    buckets,
    totals.map((t) => ({ ticker: t.ticker, worthCents: t.worthCents })),
    input.apart ?? [],
  );
  const apart = result.apart;
  const stockBucket = buckets.find((b) => b.catchAll);
  const stockRow = result.rows.find((r) => r.id === stockBucket?.id);
  /** The row furthest below its target among these, if any is below. */
  const furthestBelow = (rows: typeof result.rows) =>
    rows.reduce<(typeof rows)[number] | undefined>(
      (low, r) => (r.driftBps < 0 && (!low || r.driftBps < low.driftBps) ? r : low),
      undefined,
    );
  const funds = result.rows.filter((r) => r.id !== stockBucket?.id);
  // With nothing in any bucket every share is 0%, so the largest target is furthest below.
  let row: (typeof result.rows)[number] | undefined;
  let rule: Extract<CashStep, { kind: 'bucket' }>['rule'] = 'furthest';
  if (input.cashIn === undefined || !stockRow) {
    row = result.rows.find((r) => r.id === result.underweight);
  } else if (input.cashIn === 'roth') {
    // Stocks first: the Roth IRA is where they are bought. Funds fill the room they leave.
    if (stockRow.driftBps < 0) [row, rule] = [stockRow, 'stocks-first'];
    else [row, rule] = [furthestBelow(funds), 'roth-funds'];
  } else {
    [row, rule] = [furthestBelow(funds), 'funds-only'];
    if (!row && stockRow.driftBps < 0) {
      return {
        cash: { kind: 'funds-on-target', stockBucket: stockRow.name },
        buy: { kind: 'none' },
        apart,
      };
    }
  }
  if (!row) return { cash: { kind: 'on-target' }, buy: { kind: 'none' }, apart };
  const bucket = buckets.find((b) => b.id === row.id);
  const forStocks = bucket?.catchAll ?? false;
  const cash: CashStep = {
    kind: 'bucket',
    name: row.name,
    currentBps: row.currentBps,
    targetBps: row.targetBps,
    forStocks,
    empty: result.totalCents === 0,
    rule,
  };
  if (!forStocks) {
    return { cash, buy: { kind: 'fund', bucket: row.name, tickers: bucket?.tickers ?? [] }, apart };
  }
  // The individual stocks you hold: what sits in this bucket and isn't one of its named tickers
  // (a fund you put here by name isn't a stock the rule ranks).
  const named = new Set(bucket?.tickers ?? []);
  const worth = new Map(totals.map((t) => [t.ticker, t.worthCents]));
  const stocks = row.tickers.filter((t) => !named.has(t));
  const own = new Set(stocks);
  const ranked = [...input.scores].flatMap(([ticker, s]): RankedStock[] =>
    s.rank !== null && s.score !== null
      ? [{ ticker, rank: s.rank, score: s.score, sector: s.sector }]
      : [],
  );
  const plan = buyPlan({
    ranked,
    held: stocks.map((ticker) => ({
      ticker,
      sector: input.sectorOf?.(ticker) ?? input.scores.get(ticker)?.sector ?? null,
      worthCents: worth.get(ticker) ?? null,
    })),
    // Anything else you hold (a fund named in a bucket, a stock held apart) is never picked.
    heldElsewhere: new Set([...input.held].filter((t) => !own.has(t))),
    scored: input.scored ?? ranked.length,
    amountCents: input.amountCents ?? null,
    // Everything you hold in this view, stocks held apart included.
    holdingsCents: totals.reduce((n, t) => n + (t.worthCents ?? 0), 0),
    // The month's cash buys one stock; only a larger amount is split (B3).
    split: false,
  });
  return {
    cash,
    buy: { kind: 'stocks', bucket: row.name, plan, heldStocks: stocks.length },
    apart,
  };
}

export function checkIn(input: CheckInInput): CheckInResult {
  const { lots, today, currentMonth, priceOf, held, scores, holds } = input;
  const { cash, buy, apart } = cashAndBuy(input);
  const apartList = apartStocks(lots, input.apart ?? [], today, priceOf, input.taxBps);
  const newPlanLots = apartList.reduce((n, s) => n + s.newPlanLots.length, 0);
  const sellable = apartList.reduce((n, s) => n + s.toSell.length, 0);

  const flagged = [...held]
    .sort()
    .flatMap((ticker): FlaggedStock[] => {
      const review = input.reviewOf(ticker);
      return review?.status.review ? [{ ticker, review, hold: holds[ticker] }] : [];
    })
    .sort((a, b) => Number(a.hold !== undefined) - Number(b.hold !== undefined));
  const toLookAt = flagged.filter((f) => !f.hold).length;

  const soon = lots
    .filter((l) => sharesLeft(l.data) > 0)
    .flatMap((l): SoonLot[] => {
      const now = lotNow(l.data, today, priceOf(l.data.ticker));
      // A Roth IRA lot has no one-year wait, so it never "turns long-term".
      return !now.taxed || now.longTerm || now.daysToLongTerm > SOON_DAYS
        ? []
        : [
            {
              id: l.id,
              ticker: l.data.ticker,
              date: l.data.date,
              longTermFrom: now.longTermFrom,
              days: now.daysToLongTerm,
              gainCents: now.gainCents,
            },
          ];
    })
    .sort((a, b) => a.days - b.days || a.ticker.localeCompare(b.ticker));

  const top = [...scores]
    .flatMap(([ticker, s]): TopStock[] => {
      const label = s.labels.find((l) => l.kind === 'top');
      return label && s.rank !== null && s.score !== null && !held.has(ticker)
        ? [{ ticker, rank: s.rank, score: s.score, label: label.label }]
        : [];
    })
    .sort((a, b) => a.rank - b.rank);

  const soldThisMonth = lots.some((l) => l.data.sales.some((s) => s.date.startsWith(currentMonth)));
  const [topOpen, topWhy] =
    cash.kind === 'bucket' && cash.forStocks
      ? [true, `New cash goes to ${cash.name}, your bucket for individual stocks.`]
      : soldThisMonth
        ? [true, 'You recorded a sale this month.']
        : cash.kind === 'bucket'
          ? [
              false,
              `New cash goes to ${cash.name} this month, so there may be nothing to buy here.`,
            ]
          : cash.kind === 'no-buckets'
            ? [true, '']
            : cash.kind === 'funds-on-target'
              ? [false, 'The stocks are bought in the Roth IRA, so there is nothing to buy here.']
              : [false, 'No bucket is below its target, so there may be nothing to buy here.'];

  const parts = [
    newPlanLots > 0 ? `${plural(newPlanLots, 'new plan lot', 'new plan lots')} to sell.` : '',
    sellable > 0
      ? `${plural(sellable, 'lot held apart meets', 'lots held apart meet')} your sell rule.`
      : '',
    cash.kind === 'bucket'
      ? `New cash goes to ${cash.name}.`
      : cash.kind === 'on-target'
        ? 'No bucket is below its target.'
        : cash.kind === 'funds-on-target'
          ? 'No fund bucket is below its target.'
          : '',
    toLookAt > 0
      ? `${plural(toLookAt, 'held stock', 'held stocks')} to look at.`
      : held.size > 0
        ? 'No held stock is flagged.'
        : '',
    soon.length > 0
      ? `${plural(soon.length, 'lot turns', 'lots turn')} long-term within ${String(SOON_DAYS)} days.`
      : '',
  ].filter(Boolean);

  return {
    headline:
      parts.length > 0 ? parts.join(' ') : 'Nothing to check yet: add a lot or watch a stock.',
    cash,
    buy,
    apart,
    apartStocks: apartList,
    flagged,
    heldCount: held.size,
    soon,
    top,
    topOpen,
    topWhy,
  };
}

// ---------------------------------------------------------------------------------------------
// Ticks: which steps you've done this month, kept in this browser

export const CHECK_IN_KEY = 'shares-check-in';
export const STEPS = ['apart', 'held', 'soon', 'cash', 'top'] as const;
export type Step = (typeof STEPS)[number];

/** The steps ticked this month; a new month starts empty. */
export function readTicks(month: string): Step[] {
  try {
    const raw = window.localStorage.getItem(CHECK_IN_KEY);
    if (!raw) return [];
    const saved = JSON.parse(raw) as { month?: unknown; done?: unknown };
    if (saved.month !== month || !Array.isArray(saved.done)) return [];
    return STEPS.filter((s) => (saved.done as unknown[]).includes(s));
  } catch {
    return [];
  }
}

export function writeTicks(month: string, done: readonly Step[]): boolean {
  try {
    window.localStorage.setItem(CHECK_IN_KEY, JSON.stringify({ month, done }));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// The cash to invest this month, as last typed, kept in this browser

export const CASH_KEY = 'shares-check-in-cash';

/** Dollars typed into the cash field, as cents; null when it isn't an amount above 0. */
export function cashFromText(text: string): number | null {
  const dollars = Number(text.replace(/[$,\s]/g, ''));
  if (text.trim() === '' || !Number.isFinite(dollars) || dollars <= 0) return null;
  const cents = Math.round(dollars * 100);
  return cents > 0 && cents <= 100_000_000_00 ? cents : null;
}

/** The amount last typed, as text; the default contribution before any was. */
export function readCashText(): string {
  const fallback = String(DEFAULT_CONTRIBUTION_CENTS / 100);
  try {
    const raw = window.localStorage.getItem(CASH_KEY);
    return raw !== null && raw.length <= 20 && cashFromText(raw) !== null ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function writeCashText(text: string): void {
  try {
    window.localStorage.setItem(CASH_KEY, text.slice(0, 20));
  } catch {
    // Storage is blocked or full: the field still works for this visit.
  }
}

export const CASH_ACCOUNT_KEY = 'shares-check-in-account';

/** The account the cash was last said to be in; a taxable account before any was. */
export function readCashAccount(): LotAccount {
  try {
    const raw = window.localStorage.getItem(CASH_ACCOUNT_KEY);
    return LOT_ACCOUNTS.find((a) => a === raw) ?? 'taxable';
  } catch {
    return 'taxable';
  }
}

export function writeCashAccount(account: LotAccount): void {
  try {
    window.localStorage.setItem(CASH_ACCOUNT_KEY, account);
  } catch {
    // Storage is blocked or full: the choice still works for this visit.
  }
}
