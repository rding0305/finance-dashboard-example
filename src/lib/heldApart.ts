/**
 * The rule for a stock you hold apart from the buckets, such as company stock
 * (docs/SATELLITE_SPEC.md, amendment line B1): a lot is listed to sell only when it is long-term
 * and worth at least what it cost, and a new stock purchase plan lot is sold at once. For each
 * listed lot it works out the gain, the tax at your long-term rate and what you'd keep. It
 * reports what the rule gives; whether to sell is yours. Pure.
 */
import { addDays, lotNow, sharesLeft, type LotRecord } from './shares.js';

/** A stock purchase plan lot bought within this many days is "new": your rule sells it at once. */
export const NEW_PLAN_LOT_DAYS = 35;
/** The tax rate on a long-term gain, in hundredths of a percent: the 15% the test used. */
export const DEFAULT_TAX_BPS = 1500;

export interface ApartLot {
  id: string;
  date: string;
  sharesE4: number;
  costCents: number;
  /** Null without a price. */
  worthCents: number | null;
  gainCents: number | null;
  longTermFrom: string;
  /** False for a lot in a Roth IRA. */
  taxed: boolean;
}

export interface SellableLot extends ApartLot {
  worthCents: number;
  gainCents: number;
  /** Tax on the gain at the long-term rate; 0 for a lot in a Roth IRA. */
  taxCents: number;
  /** What the sale leaves after that tax. */
  keepCents: number;
}

export interface ApartStock {
  ticker: string;
  /** What you hold of it at the last close; null without a price. */
  worthCents: number | null;
  /** New stock purchase plan lots, newest first. */
  newPlanLots: ApartLot[];
  /** Lots that are long-term and worth at least their cost, highest cost a share first. */
  toSell: SellableLot[];
  /** The lots the rule keeps for now. */
  waiting: {
    lots: number;
    /** How many of them aren't long-term yet, and the first day one will be. */
    notLongTerm: number;
    nextLongTerm: string | null;
    /** How many of them are worth less than they cost. */
    belowCost: number;
    /** How many have no price, so the rule can't say. */
    unpriced: number;
  };
}

/** Tax on a gain at a rate in hundredths of a percent; a loss owes none. */
export const taxOn = (gainCents: number, taxBps: number): number =>
  gainCents > 0 ? Math.round((gainCents * taxBps) / 10_000) : 0;

export function apartStocks(
  lots: readonly { id: string; data: LotRecord }[],
  apart: readonly string[],
  today: string,
  priceOf: (ticker: string) => number | null,
  taxBps: number = DEFAULT_TAX_BPS,
): ApartStock[] {
  const newFrom = addDays(today, -NEW_PLAN_LOT_DAYS);
  return [...new Set(apart)].sort().flatMap((ticker): ApartStock[] => {
    const held = lots.filter((l) => l.data.ticker === ticker && sharesLeft(l.data) > 0);
    if (held.length === 0) return [];
    const price = priceOf(ticker);
    const newPlanLots: ApartLot[] = [];
    const toSell: SellableLot[] = [];
    const waiting: ApartStock['waiting'] = {
      lots: 0,
      notLongTerm: 0,
      nextLongTerm: null,
      belowCost: 0,
      unpriced: 0,
    };
    let worth: number | null = 0;
    for (const l of held) {
      const now = lotNow(l.data, today, price);
      worth = worth === null || now.worthCents === null ? null : worth + now.worthCents;
      const lot: ApartLot = {
        id: l.id,
        date: l.data.date,
        sharesE4: now.sharesE4,
        costCents: now.costCents,
        worthCents: now.worthCents,
        gainCents: now.gainCents,
        longTermFrom: now.longTermFrom,
        taxed: now.taxed,
      };
      if (l.data.aspp && l.data.date >= newFrom) {
        newPlanLots.push(lot);
        continue;
      }
      // In a Roth IRA there is no one-year wait: only the cost line applies.
      const waited = !now.taxed || now.longTerm;
      if (waited && now.worthCents !== null && now.gainCents !== null && now.gainCents >= 0) {
        const taxCents = now.taxed ? taxOn(now.gainCents, taxBps) : 0;
        toSell.push({
          ...lot,
          worthCents: now.worthCents,
          gainCents: now.gainCents,
          taxCents,
          keepCents: now.worthCents - taxCents,
        });
        continue;
      }
      waiting.lots++;
      if (!waited) {
        waiting.notLongTerm++;
        if (waiting.nextLongTerm === null || now.longTermFrom < waiting.nextLongTerm) {
          waiting.nextLongTerm = now.longTermFrom;
        }
      }
      if (now.gainCents === null) waiting.unpriced++;
      else if (now.gainCents < 0) waiting.belowCost++;
    }
    const perShare = (l: ApartLot) => l.costCents / l.sharesE4;
    return [
      {
        ticker,
        worthCents: worth,
        newPlanLots: newPlanLots.sort((a, b) => b.date.localeCompare(a.date)),
        toSell: toSell.sort((a, b) => perShare(b) - perShare(a) || a.date.localeCompare(b.date)),
        waiting,
      },
    ];
  });
}
