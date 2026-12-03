/**
 * The score that ranks the watchlist: design M's, exactly as registered and tested
 * (docs/PREREGISTRATION.md sections 1 to 3, docs/SATELLITE_SPEC.md). Four figures, each turned
 * into a percentile across the ranked stocks, then averaged at fixed weights:
 *
 *   cash profitability 45, cash value 15, net payout yield 15, residual momentum 25
 *
 * The rules are the test's (scripts/design_test.py), and the shared cases in
 * designM.fixture.json hold this file and that script to the same ranks:
 *
 * - Financial companies (SEC industry codes 6000 to 6799) are not ranked at all.
 * - A figure's percentile is 0 (lowest) to 100 (highest) among the ranked stocks that have that
 *   figure; ties share their average place. Nothing is ranked within sectors.
 * - A stock has a score only with all four figures.
 * - Rank 1 is the highest score; ties go by ticker.
 *
 * The weights are fixed: changing one would make it a different design from the one tested. The
 * labels (Buy, Trim) are the person's own cutoffs by rank. Every score carries its workings:
 * each figure, its percentile and how many it was ranked among. Pure.
 *
 * The figures themselves come from src/lib/designM.ts. The score that came before this one
 * (Value, Quality, Momentum and Low volatility pillars) is retired; its figures are still shown
 * on a stock's page as published numbers, and rank nothing.
 */
import { z } from 'zod';
import { isFinancial } from './fundamentals.js';
import { sectorOf, type Sector } from './sectors.js';
import type { DesignMValues } from './shares.js';

export const SIGNALS = [
  'cashProfitability',
  'cashValue',
  'netPayoutYield',
  'residualMomentum',
] as const;
export type Signal = (typeof SIGNALS)[number];

export const SIGNAL_NAMES: Record<Signal, string> = {
  cashProfitability: 'Cash profitability',
  cashValue: 'Cash value',
  netPayoutYield: 'Net payout yield',
  residualMomentum: 'Residual momentum',
};

/** Design M's weights, as registered. They add up to 100. */
export const SIGNAL_WEIGHTS: Record<Signal, number> = {
  cashProfitability: 45,
  cashValue: 15,
  netPayoutYield: 15,
  residualMomentum: 25,
};

/** What a stock is ranked from: its industry code and its four figures. */
export interface Figures {
  sic?: number | null | undefined;
  designM?: DesignMValues | undefined;
}

/** One figure in a score's workings. */
export interface SignalWorking {
  signal: Signal;
  /** The figure (a ratio; residual momentum a plain number); null when there is none. */
  value: number | null;
  /** 0 to 100 among `among` figures; null without a figure, or for a financial company. */
  percentile: number | null;
  /** How many ranked stocks have this figure. */
  among: number;
}

export const labelRuleSchema = z.object({
  label: z.string().trim().min(1).max(20),
  /** The best N% of scored stocks, or the worst N%. */
  kind: z.enum(['top', 'bottom']),
  percent: z.number().gt(0).max(100),
  tone: z.enum(['pine', 'mulberry']),
});
export type LabelRule = z.infer<typeof labelRuleSchema>;

/**
 * The person's own settings: labels by rank. Settings saved before the score changed also held
 * pillar weights and a review rule; those are dropped when read.
 */
export const factorSettingsSchema = z.object({
  labels: z.array(labelRuleSchema).max(4),
});
export type FactorSettings = z.infer<typeof factorSettingsSchema>;

export const DEFAULT_FACTOR_SETTINGS: FactorSettings = {
  labels: [
    { label: 'Buy', kind: 'top', percent: 12, tone: 'pine' },
    { label: 'Trim', kind: 'bottom', percent: 50, tone: 'mulberry' },
  ],
};

/**
 * Percentile ranks 0–100 among the values present (ties share the average); one value alone is
 * 50. Blank stays blank.
 */
export function percentiles(values: readonly (number | null)[]): (number | null)[] {
  const present = values
    .map((v, i) => ({ v, i }))
    .filter((x): x is { v: number; i: number } => x.v !== null)
    .sort((a, b) => a.v - b.v);
  const out: (number | null)[] = values.map(() => null);
  const m = present.length;
  let k = 0;
  while (k < m) {
    let j = k;
    while (j + 1 < m && present[j + 1]?.v === present[k]?.v) j++;
    const rank = (k + j) / 2; // 0-based average
    const pct = m === 1 ? 50 : (rank / (m - 1)) * 100;
    for (let t = k; t <= j; t++) {
      const at = present[t];
      if (at) out[at.i] = pct;
    }
    k = j + 1;
  }
  return out;
}

export interface FactorScore {
  /** 0–100; null for a financial company, or until all four figures are there (see missing). */
  score: number | null;
  /** The figures it doesn't have: why there's no score. Empty for a financial company. */
  missing: Signal[];
  /** A financial company: not ranked, whatever figures it has. */
  financial: boolean;
  /** 1 for the highest score; null without a score. */
  rank: number | null;
  /** Each figure with its percentile, in SIGNALS order, for checking the score by hand. */
  workings: SignalWorking[];
  /** The stock's sector, from its SEC industry code; null when not known. */
  sector: Sector | null;
  /** Labels from the settings' cutoffs, by rank. */
  labels: { label: string; tone: LabelRule['tone']; kind: LabelRule['kind'] }[];
}

/** Scores for every stock (keyed by ticker), and how many have one. */
export function factorScores(
  stocks: readonly { ticker: string; figures: Figures | null }[],
  settings: FactorSettings,
): { byTicker: Map<string, FactorScore>; scored: number } {
  const financial = stocks.map((s) => isFinancial(s.figures?.sic));
  const valueOf = (i: number, signal: Signal): number | null =>
    stocks[i]?.figures?.designM?.[signal] ?? null;

  // Each figure's percentile across the ranked stocks that have it.
  const columns = new Map<Signal, { pct: (number | null)[]; among: number }>();
  for (const signal of SIGNALS) {
    const ranked = stocks.map((_, i) => (financial[i] ? null : valueOf(i, signal)));
    columns.set(signal, {
      pct: percentiles(ranked),
      among: ranked.filter((v) => v !== null).length,
    });
  }

  const total = SIGNALS.reduce((n, s) => n + SIGNAL_WEIGHTS[s], 0);
  const missingAt = (i: number) =>
    financial[i] ? [] : SIGNALS.filter((s) => (columns.get(s)?.pct[i] ?? null) === null);
  const scores = stocks.map((_, i) => {
    if (financial[i] || missingAt(i).length > 0) return null;
    return (
      SIGNALS.reduce((sum, s) => sum + SIGNAL_WEIGHTS[s] * (columns.get(s)?.pct[i] ?? 0), 0) / total
    );
  });

  const order = stocks
    .map((s, i) => ({ ticker: s.ticker, score: scores[i] ?? null }))
    .filter((x): x is { ticker: string; score: number } => x.score !== null)
    .sort((a, b) => b.score - a.score || (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0));
  const n = order.length;
  const rankOf = new Map(order.map((x, k) => [x.ticker, k + 1]));

  const byTicker = new Map<string, FactorScore>();
  stocks.forEach((s, i) => {
    const rank = rankOf.get(s.ticker) ?? null;
    const labels =
      rank === null
        ? []
        : settings.labels
            .filter((r) => {
              const k = Math.ceil((n * r.percent) / 100);
              return r.kind === 'top' ? rank <= k : rank > n - k;
            })
            .map((r) => ({ label: r.label, tone: r.tone, kind: r.kind }));
    byTicker.set(s.ticker, {
      score: scores[i] ?? null,
      missing: missingAt(i),
      financial: financial[i] ?? false,
      rank,
      workings: SIGNALS.map((signal) => ({
        signal,
        value: valueOf(i, signal),
        percentile: columns.get(signal)?.pct[i] ?? null,
        among: columns.get(signal)?.among ?? 0,
      })),
      sector: sectorOf(s.figures?.sic),
      labels,
    });
  });
  return { byTicker, scored: n };
}
