/**
 * Month-end ranks and the yearly review (docs/SATELLITE_SPEC.md sections 4 and 13, lines A2 to
 * A4). Each saved month-end (src/lib/snapshots.ts) is ranked by design M's score
 * (src/lib/factorScore.ts). A stock you hold is reviewed once a year:
 *
 * - **When.** Its review month is the month after the anniversary of its first purchase, and the
 *   same month every year after. The review reads the month-end just before that month. Nothing
 *   is checked in between. With a stock bought each month, the reviews spread out by themselves.
 * - **Flagged** when, at that month-end, its rank has fallen far enough for the gain on its
 *   long-term lots, or it has no score:
 *
 *     a loss, or a gain up to 35%   outside the top half
 *     a gain of 35% to 75%          in the bottom 30%
 *     a gain above 75%              in the bottom 10%
 *
 *   The top half is the test's line (design M sold what had fallen out of it). The two lower
 *   lines are from the research report: tax on a sale takes more of a larger gain, so the rank
 *   has to have fallen further before a swap is worth it. The test did not use them.
 * - **Only long-term lots** are ever listed to sell. The first review comes after the first lot
 *   is long-term, so there always is one.
 * - **A financial company is not ranked,** so it is never reviewed here (BNKA has its own rule).
 *
 * Your Hold flag overrides a flag (that's for the screens to show; nothing here reads it). Pure.
 */
import { addMonths } from './dates.js';
import { factorScores, type FactorSettings } from './factorScore.js';
import { monthName } from './headline.js';
import { addYears } from './shares.js';
import type { SnapshotRecord } from './snapshots.js';

/** The test's sell line: a holding is kept while it is in this share of the ranked stocks. */
export const SELL_LINE = 0.5;

/**
 * How far a holding's rank must fall before it is flagged, by the gain on its long-term lots:
 * it is kept while inside `keep` of the ranked stocks, counted from the top.
 */
export const GAIN_TIERS = [
  { upTo: 0.35, keep: SELL_LINE, line: 'the top half', gain: 'a loss, or a gain up to 35%' },
  { upTo: 0.75, keep: 0.7, line: 'the bottom 30%', gain: 'a gain of 35% to 75%' },
  { upTo: Infinity, keep: 0.9, line: 'the bottom 10%', gain: 'a gain above 75%' },
] as const;
export type GainTier = (typeof GAIN_TIERS)[number];

/** The tier for a gain (a ratio: 0.5 is 50%); the first tier without one. */
export function tierFor(gain: number | null): GainTier {
  return GAIN_TIERS.find((t) => gain === null || gain <= t.upTo) ?? GAIN_TIERS[0];
}

/**
 * The lowest rank still inside a share of the ranked stocks, counted from the top: the test's
 * count (half of 111 ranked stocks keeps ranks 1 to 56).
 */
export const keptTo = (scored: number, share: number) => Math.ceil(share * scored);

/** One stock at one month-end. */
export interface MonthEnd {
  month: string;
  /** Null when it had no score that month (a figure missing, or a financial company). */
  score: number | null;
  rank: number | null;
  /** How many stocks had a score that month. */
  scored: number;
  /** Outside the top half that month. Null without a rank. */
  below: boolean | null;
  /** The close this stock's figures are from in that month-end. */
  asOf?: string;
}

/**
 * Every stock's month-ends, newest first, for months before `currentMonth` (a month still under
 * way isn't a month-end yet). A month with no snapshot, or one the stock wasn't in, is absent.
 */
export function monthEnds(
  snapshots: readonly SnapshotRecord[],
  settings: FactorSettings,
  currentMonth: string,
): Map<string, MonthEnd[]> {
  const out = new Map<string, MonthEnd[]>();
  const past = snapshots
    .filter((s) => s.month < currentMonth)
    .sort((a, b) => b.month.localeCompare(a.month));
  for (const snap of past) {
    const { byTicker, scored } = factorScores(
      snap.stocks.map((s) => ({ ticker: s.ticker, figures: s })),
      settings,
    );
    const closeOf = new Map(snap.stocks.map((s) => [s.ticker, s.asOf]));
    for (const [ticker, f] of byTicker) {
      const asOf = closeOf.get(ticker);
      const entry: MonthEnd = {
        month: snap.month,
        score: f.score,
        rank: f.rank,
        scored,
        below: f.rank === null ? null : f.rank > keptTo(scored, SELL_LINE),
        ...(asOf === undefined ? {} : { asOf }),
      };
      out.set(ticker, [...(out.get(ticker) ?? []), entry]);
    }
  }
  return out;
}

/** The first month a stock bought on a date is reviewed: the month after its anniversary. */
export const firstReviewMonth = (firstBought: string) =>
  addMonths(addYears(firstBought, 1).slice(0, 7), 1);

/** Whether `month` is one of the yearly review months of a stock first bought on a date. */
export function isReviewMonth(firstBought: string, month: string): boolean {
  const first = firstReviewMonth(firstBought);
  return month >= first && month.slice(5) === first.slice(5);
}

/** The review month at or after `month`. */
export function nextReviewMonth(firstBought: string, month: string): string {
  const first = firstReviewMonth(firstBought);
  if (month <= first) return first;
  const thisYear = `${month.slice(0, 4)}-${first.slice(5)}`;
  return thisYear >= month ? thisYear : addMonths(thisYear, 12);
}

export interface ReviewInput {
  /** The date of the earliest lot of it still held. */
  firstBought: string;
  /** A financial company: never ranked, so never reviewed. */
  financial: boolean;
  /** The gain on its long-term lots as a ratio (0.5 is 50%); null without a price or such a lot. */
  longTermGain: number | null;
}

export interface ReviewStatus {
  /** The review month at or after this one. */
  reviewMonth: string;
  /** Whether this month is its review month. */
  due: boolean;
  /** The month-end the review reads: the month before the review month. */
  readMonth: string;
  /** That month-end for this stock; null when none was saved, or it isn't due. */
  check: MonthEnd | null;
  /** The gain on its long-term lots, and the tier that sets its line. */
  gain: number | null;
  tier: GainTier;
  /** Flagged to sell this month. */
  review: boolean;
  /** Why: its rank is past its line, or it had no score. Null when not flagged. */
  why: 'rank' | 'no-score' | null;
  /** A financial company: not reviewed. */
  financial: boolean;
}

/** A held stock's yearly review as it stands in `currentMonth`. */
export function reviewStatus(
  history: readonly MonthEnd[] | undefined,
  input: ReviewInput,
  currentMonth: string,
): ReviewStatus {
  const reviewMonth = nextReviewMonth(input.firstBought, currentMonth);
  const due = !input.financial && isReviewMonth(input.firstBought, currentMonth);
  const readMonth = addMonths(reviewMonth, -1);
  const check = due ? (history?.find((h) => h.month === readMonth) ?? null) : null;
  const tier = tierFor(input.longTermGain);
  const why =
    !due || !check
      ? null
      : check.rank === null
        ? 'no-score'
        : check.rank > keptTo(check.scored, tier.keep)
          ? 'rank'
          : null;
  return {
    reviewMonth,
    due,
    readMonth,
    check,
    gain: input.longTermGain,
    tier,
    review: why !== null,
    why,
    financial: input.financial,
  };
}

/** "Nov 2026" */
export const shortMonth = (month: string) => `${monthName(month).slice(0, 3)} ${month.slice(0, 4)}`;
/** "November 2026" */
const longMonth = (month: string) => `${monthName(month)} ${month.slice(0, 4)}`;

const rankText = (m: MonthEnd) => `#${String(m.rank)} of ${String(m.scored)}`;
const gainText = (gain: number | null) =>
  gain === null
    ? ''
    : gain < 0
      ? `a loss of ${String(Math.round(-gain * 100))}%`
      : `a gain of ${String(Math.round(gain * 100))}%`;

/** The review's working in a sentence or two, for a held stock's row and its page. */
export function reviewText(status: ReviewStatus): string {
  if (status.financial) {
    return "Financial companies aren't ranked, so it has no yearly review.";
  }
  const each = `Reviewed each ${monthName(status.reviewMonth)}`;
  if (!status.due) return `${each}. Next: ${longMonth(status.reviewMonth)}.`;
  const at = `the ${shortMonth(status.readMonth)} month-end`;
  const { check, tier } = status;
  if (!check) {
    return `Its yearly review is this month, but no month-end rank was saved for ${longMonth(status.readMonth)}.`;
  }
  if (check.rank === null) return `Review: no score at ${at}.`;
  const line = keptTo(check.scored, tier.keep);
  // The first tier is the plain rule; the others say which gain moved the line.
  const basis =
    tier === GAIN_TIERS[0]
      ? ''
      : ` Its long-term lots show ${gainText(status.gain)}, and ${tier.gain} is flagged only in ${tier.line}.`;
  const where =
    tier === GAIN_TIERS[0]
      ? status.review
        ? `outside the top half (the top ${String(line)})`
        : `inside the top half (the top ${String(line)})`
      : status.review
        ? `in ${tier.line} (below #${String(line)})`
        : `above ${tier.line} (which starts below #${String(line)})`;
  return status.review
    ? `Review: ${rankText(check)} at ${at}, ${where}.${basis}`
    : `Reviewed this month: ${rankText(check)} at ${at}, ${where}, so it stays.${basis} ${each}.`;
}
