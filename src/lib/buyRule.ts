/**
 * What to buy when the month's cash goes to individual stocks (docs/SATELLITE_SPEC.md, sections 7
 * and A7). It follows the way the test bought (scripts/design_test.py): walk design M's ranked
 * list from the top, pass over what you hold and any stock whose sector already has SECTOR_CAP
 * holdings, and take the first that is left. Two things the test didn't need are added by the
 * spec, since you buy with one month's cash at a time:
 *
 * - With MAX_STOCKS held, the cash tops up the smallest holding still in the top half, which keeps
 *   the positions close to equal, as they were in the test.
 * - A larger amount than a month's cash, such as a sold lot's proceeds, is split so that no
 *   purchase puts more than MAX_PURCHASE_BPS of your holdings into one stock, in equal parts
 *   across the next stocks the rule would pick. An ordinary month's cash buys one stock (B3 of
 *   the spec, decided 2026-12-01), so the caller says whether to split.
 *
 * It reports what these rules give; the rules and the amounts are yours. Pure.
 */
import { keptTo, SELL_LINE } from './reviewRule.js';

/** How many individual stocks the design holds. */
export const MAX_STOCKS = 15;
/** At most this many holdings in one sector: the test's cap. */
export const SECTOR_CAP = 4;
/** The most one purchase may put into one stock, in hundredths of a percent of your holdings. */
export const MAX_PURCHASE_BPS = 250;
/** A stock with no known sector counts towards this group, as in the test. */
export const UNKNOWN_SECTOR = 'Unknown';

export interface RankedStock {
  ticker: string;
  rank: number;
  score: number;
  sector: string | null;
}

/** An individual stock you hold. */
export interface HeldStock {
  ticker: string;
  sector: string | null;
  /** What the position is worth at the last close; null with no price. */
  worthCents: number | null;
}

export interface BuyPick {
  ticker: string;
  rank: number;
  score: number;
  sector: string;
  /** This stock's part of the cash; null when no amount was given. */
  amountCents: number | null;
}

/** A better-ranked stock the rule passed over because its sector is full. */
export interface PassedOver {
  ticker: string;
  rank: number;
  sector: string;
}

export type BuyPlan =
  | {
      kind: 'buy';
      /** 'new': stocks you don't hold. 'top-up': more of the smallest holdings in the top half. */
      mode: 'new' | 'top-up';
      picks: BuyPick[];
      passed: PassedOver[];
      /** The most one purchase may put into one stock, when an amount was given. */
      capCents: number | null;
      /** How many stocks the amount has to be split across to stay under the cap. */
      wanted: number;
    }
  | {
      kind: 'none';
      /** Nothing has a rank; no holding is in the top half; or every ranked stock is held or capped. */
      why: 'no-ranks' | 'none-in-top-half' | 'nothing-fits';
    };

export interface BuyInput {
  /** Every stock with a rank. */
  ranked: readonly RankedStock[];
  /** The individual stocks you hold (not funds, and not anything held apart from the buckets). */
  held: readonly HeldStock[];
  /**
   * Stocks you hold some other way (named in another bucket, or held apart). They are never
   * picked, and they count towards neither the sector cap nor the 15.
   */
  heldElsewhere?: ReadonlySet<string>;
  /** How many stocks have a score, for the top-half line. */
  scored: number;
  /** The cash for stocks this time; null when not given. */
  amountCents: number | null;
  /** What everything you hold is worth before the purchase. */
  holdingsCents: number;
  /**
   * Whether to hold each purchase to MAX_PURCHASE_BPS of your holdings by splitting the amount.
   * True for a larger amount; false for an ordinary month's cash, which buys one stock.
   */
  split: boolean;
}

/** The amount in `n` equal parts, to the cent; the odd cents go to the first parts. */
function split(amountCents: number | null, n: number): (number | null)[] {
  if (amountCents === null) return Array.from({ length: n }, () => null);
  const each = Math.floor(amountCents / n);
  const extra = amountCents - each * n;
  return Array.from({ length: n }, (_, i) => each + (i < extra ? 1 : 0));
}

export function buyPlan(input: BuyInput): BuyPlan {
  const order = [...input.ranked].sort(
    (a, b) => a.rank - b.rank || a.ticker.localeCompare(b.ticker),
  );
  if (order.length === 0) return { kind: 'none', why: 'no-ranks' };
  const amount =
    input.amountCents !== null && input.amountCents > 0 ? Math.round(input.amountCents) : null;
  // The cap is on the stock's share of your holdings once the cash is in.
  const capCents =
    amount === null
      ? null
      : Math.floor(((Math.max(0, input.holdingsCents) + amount) * MAX_PURCHASE_BPS) / 10_000);
  const wanted =
    !input.split || amount === null || capCents === null || capCents <= 0
      ? 1
      : Math.ceil(amount / capCents);
  const heldTickers = new Set(input.held.map((h) => h.ticker));

  if (input.held.length >= MAX_STOCKS) {
    const line = keptTo(input.scored, SELL_LINE);
    const byTicker = new Map(order.map((s) => [s.ticker, s]));
    const inTopHalf = input.held
      .flatMap((h) => {
        const s = byTicker.get(h.ticker);
        return s && s.rank <= line && h.worthCents !== null
          ? [{ stock: s, worthCents: h.worthCents }]
          : [];
      })
      .sort((a, b) => a.worthCents - b.worthCents || a.stock.rank - b.stock.rank);
    if (inTopHalf.length === 0) return { kind: 'none', why: 'none-in-top-half' };
    const chosen = inTopHalf.slice(0, Math.min(wanted, inTopHalf.length));
    const parts = split(amount, chosen.length);
    return {
      kind: 'buy',
      mode: 'top-up',
      picks: chosen.map(({ stock }, i) => ({
        ticker: stock.ticker,
        rank: stock.rank,
        score: stock.score,
        sector: stock.sector ?? UNKNOWN_SECTOR,
        amountCents: parts[i] ?? null,
      })),
      passed: [],
      capCents,
      wanted,
    };
  }

  const perSector = new Map<string, number>();
  for (const h of input.held) {
    const sector = h.sector ?? UNKNOWN_SECTOR;
    perSector.set(sector, (perSector.get(sector) ?? 0) + 1);
  }
  const places = Math.min(wanted, MAX_STOCKS - input.held.length);
  const chosen: RankedStock[] = [];
  const passed: PassedOver[] = [];
  let passedAtLastPick = 0;
  for (const s of order) {
    if (chosen.length >= places) break;
    if (heldTickers.has(s.ticker) || input.heldElsewhere?.has(s.ticker)) continue;
    const sector = s.sector ?? UNKNOWN_SECTOR;
    const count = perSector.get(sector) ?? 0;
    if (count >= SECTOR_CAP) {
      passed.push({ ticker: s.ticker, rank: s.rank, sector });
      continue;
    }
    perSector.set(sector, count + 1);
    chosen.push(s);
    passedAtLastPick = passed.length;
  }
  if (chosen.length === 0) return { kind: 'none', why: 'nothing-fits' };
  const parts = split(amount, chosen.length);
  return {
    kind: 'buy',
    mode: 'new',
    picks: chosen.map((s, i) => ({
      ticker: s.ticker,
      rank: s.rank,
      score: s.score,
      sector: s.sector ?? UNKNOWN_SECTOR,
      amountCents: parts[i] ?? null,
    })),
    // Only the ones passed over on the way to a pick: what ranks below the last pick wasn't reached.
    passed: passed.slice(0, passedAtLastPick),
    capCents,
    wanted,
  };
}
