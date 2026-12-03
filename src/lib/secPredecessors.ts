/**
 * Companies that re-registered with the SEC under a new company number (a new holding company, a
 * merger) keep their ticker, but the ticker's number then holds filings only from that day on.
 * For up to a year the app would have no twelve-month figures and no balance sheet a year back.
 * These are the numbers the same ticker filed under before, and the join that puts the earlier
 * filings in front of the current ones. scripts/build_historical_panel.py keeps the same list
 * (PREDECESSOR_CIKS) and the same rule. Pure.
 */
import type { FilingFacts, SecFact } from './fundamentals.js';
import type { EpsFact } from './quoteStats.js';

/** Ticker (class shares with a dash) to the SEC numbers it filed under before, as checked on
 * data.sec.gov/submissions on 2026-11-29. */
export const PREDECESSOR_CIKS: Readonly<Record<string, readonly number[]>> = {
  // Exxon Mobil Corp, until ExxonMobil Holdings Corp took the ticker in 2026.
  XOM: [34088],
  // BlackRock Inc. until October 2024 (now BlackRock Finance, Inc.).
  BLK: [1364742],
  // Apollo Global Management until January 2022 (now Apollo Asset Management).
  APO: [1411494],
};

/** What the SEC has for one company number: filed diluted EPS and the other tags the app reads. */
export interface FiledFigures {
  eps: EpsFact[];
  facts: FilingFacts;
}

const fromReports = (f: SecFact) => f.form === undefined || /^10-[KQ]/.test(f.form);

/**
 * The current registrant's figures with the earlier registrants' in front. The earlier one often
 * keeps filing as a subsidiary, with numbers that are no longer the listed company's, so only
 * what it filed before the current registrant's first 10-K or 10-Q is taken (a prospectus from
 * the new registrant doesn't end the earlier one's run). Until the current registrant has
 * reported at all, the earlier one's filings are the company's. Null when nobody has any.
 */
export function joinPredecessors(
  current: FiledFigures | null,
  earlier: readonly (FiledFigures | null)[],
): FiledFigures | null {
  const before = earlier.filter((e): e is FiledFigures => e !== null);
  if (before.length === 0) return current;
  const reportDates = [
    ...(current?.eps ?? []).map((e) => e.filed),
    ...Object.values(current?.facts ?? {}).flatMap((facts) =>
      (facts ?? []).filter(fromReports).map((f) => f.filed),
    ),
  ];
  const first = reportDates.reduce<string | null>((a, d) => (a === null || d < a ? d : a), null);
  const kept = <T extends { filed: string }>(list: readonly T[]) =>
    list.filter((f) => first === null || f.filed < first);

  const facts: Record<string, readonly SecFact[]> = {};
  for (const [tag, list] of Object.entries(current?.facts ?? {})) facts[tag] = list ?? [];
  let eps = current?.eps ?? [];
  // Listed nearest first, so each one lands in front of those after it.
  for (const e of before) {
    for (const [tag, list] of Object.entries(e.facts)) {
      const mine = kept(list ?? []);
      if (mine.length > 0) facts[tag] = [...mine, ...(facts[tag] ?? [])];
    }
    eps = [...kept(e.eps), ...eps];
  }
  return { eps, facts };
}
