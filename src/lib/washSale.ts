/**
 * A warning, not a tax calculation (docs/SATELLITE_SPEC.md, amendment line B2). Under the
 * wash-sale rule a loss on shares can't be claimed now to the extent the same stock is bought
 * within 30 days before or after the sale; it is added to the cost of the shares bought. This
 * says when a lot sold today at a loss would fall inside that window: another lot of the stock
 * was bought in the last 30 days, or the stock purchase plan has been buying it and will again.
 * It states the dates and leaves the tax to you and your records. Pure.
 */
import { addDays, isTaxed, lotNow, sharesLeft, type LotRecord } from './shares.js';

/** The window on each side of a sale. */
export const WASH_DAYS = 30;
/** A plan lot bought within this many days means the plan is still buying each month. */
const PLAN_ACTIVE_DAYS = 45;

export interface WashSaleNote {
  /** The latest other purchase of the stock inside the last 30 days, if any. */
  boughtOn: string | null;
  /** That purchase was in a Roth IRA, where the loss isn't added to any cost: it is lost. */
  boughtInRoth: boolean;
  /** The stock purchase plan has bought it lately, so it buys again inside the next 30 days. */
  planBuysAgain: boolean;
}

/**
 * The note for a lot if it were sold today at the price given; null when there is nothing to
 * warn about (the lot isn't taxable, isn't at a loss, or no purchase falls in the window).
 * `all` is every lot in the household: anyone's purchase of the stock counts.
 */
export function washSaleNote(
  lot: { id: string; data: LotRecord },
  all: readonly { id: string; data: LotRecord }[],
  today: string,
  priceCents: number | null,
): WashSaleNote | null {
  if (!isTaxed(lot.data) || sharesLeft(lot.data) <= 0) return null;
  const gain = lotNow(lot.data, today, priceCents).gainCents;
  if (gain === null || gain >= 0) return null;
  const same = all.filter((l) => l.data.ticker === lot.data.ticker);
  const windowStart = addDays(today, -WASH_DAYS);
  const recent = same
    .filter((l) => l.id !== lot.id && l.data.date >= windowStart && l.data.date <= today)
    .sort((a, b) => b.data.date.localeCompare(a.data.date))[0];
  const planFrom = addDays(today, -PLAN_ACTIVE_DAYS);
  const planBuysAgain = same.some((l) => l.data.aspp && l.data.date >= planFrom);
  if (!recent && !planBuysAgain) return null;
  return {
    boughtOn: recent?.data.date ?? null,
    boughtInRoth: recent ? !isTaxed(recent.data) : false,
    planBuysAgain,
  };
}

/** The note in words; `dateText` formats a day. */
export function washSaleText(
  ticker: string,
  note: WashSaleNote,
  dateText: (date: string) => string,
): string {
  const reasons = [
    note.boughtOn === null
      ? null
      : `${ticker} was bought on ${dateText(note.boughtOn)}${note.boughtInRoth ? ', in a Roth IRA' : ''}`,
    note.planBuysAgain ? 'the stock purchase plan buys it again within 30 days' : null,
  ].filter((r): r is string => r !== null);
  const effect = note.boughtInRoth
    ? 'the loss on as many shares as were bought there can be lost for good'
    : 'the loss on as many shares as are bought is put off until those shares are sold';
  return `A sale at a loss now may fall under the wash-sale rule: ${reasons.join(', and ')}. If so, ${effect}.`;
}
