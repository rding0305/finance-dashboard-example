/**
 * The two places the Regression Explorer knows a column by name (everywhere else no column is
 * special to it): a starter setup for the historical panel that
 * scripts/build_historical_panel.py writes, and a note when the target is a past return.
 */
import type { Dataset } from '../../lib/regression';
import { DEFAULT_ADVANCED, type Advanced } from './regressionAdvanced';

/** The panel's target, period column and ten features (scripts/build_historical_panel.py). */
export const PANEL_TARGET = 'Target_Fwd_1Q_VolScaled';
export const PANEL_PERIOD = 'Period';
export const PANEL_FEATURES: readonly string[] = [
  'FCF_EV',
  'EP_Pos',
  'Neg_E_Flag',
  'BM',
  'CBOP',
  'Neg_Accruals',
  'Neg_AssetGrowth',
  'Mom_12_1_Vol',
  'Neg_Vol252',
  'Neg_MaxDD12m',
];
/** The quarters scripts/evaluate_panel.py holds back unless told otherwise (--held-out). */
export const PANEL_HELD_OUT = 8;

export interface Starter {
  target: string;
  /** In the data's column order. */
  features: string[];
  advanced: Advanced;
  /** Where the penalty starts; auto-tune then sets both. */
  alpha: number;
  l1Ratio: number;
}

/**
 * The research report's setup for the historical panel, or null when this data isn't one (it
 * lacks the target, the period column or any of the ten features). Each feature is ranked within
 * its quarter with blanks at the median rank, and auto-tune scores by Spearman on blocked
 * quarters with a one-quarter gap and the 1-SE rule: what scripts/evaluate_panel.py does, except
 * that it fits every quarter in the file (the script holds the last ones back) and auto-tune
 * tries its own grid (L1 ratios up to 1, where the script stops at 0.3).
 */
export function panelStarter(dataset: Dataset): Starter | null {
  const numeric = dataset.columns.map((c) => c.name);
  const hasPeriod =
    numeric.includes(PANEL_PERIOD) || (dataset.text ?? []).some((t) => t.name === PANEL_PERIOD);
  if (!hasPeriod || !numeric.includes(PANEL_TARGET)) return null;
  if (!PANEL_FEATURES.every((f) => numeric.includes(f))) return null;
  return {
    target: PANEL_TARGET,
    features: numeric.filter((n) => PANEL_FEATURES.includes(n)),
    advanced: {
      ...DEFAULT_ADVANCED,
      scaling: 'rank',
      group: PANEL_PERIOD,
      impute: true,
      cv: 'blocked',
      purgeGap: 1,
      metric: 'spearman',
      oneSe: true,
    },
    alpha: 0.001,
    l1Ratio: 0.15,
  };
}

/**
 * Columns that are a stock's own return over a stretch that has already happened: the watchlist
 * table's and the watchlist CSV's (src/lib/appTables.ts, src/lib/csv.ts), and the panel's.
 */
const PAST_RETURNS: readonly string[] = [
  'Total return 1 year (%)',
  'Total return 3 years (%)',
  'Total return 5 years (%)',
  'Return 12 to 1 months ago (%)',
  'Change since added (%)',
  'Mom_12_1_Vol',
];

/** Columns worked out, wholly or partly, from the prices behind those returns. */
const FROM_PAST_PRICES: readonly string[] = [
  ...PAST_RETURNS,
  '52-week range position (%)',
  'Volatility 1 year (%)',
  'Max drawdown 1 year (%)',
  'Neg_Vol252',
  'Neg_MaxDD12m',
  'Factor score',
  'Factor rank',
];

/**
 * What to say when the target is a past return, or null when it isn't one. With features worked
 * out from the same past prices, the fit largely matches past returns to themselves; without, it
 * still describes what has already happened. Known columns only: a file's own column names
 * aren't guessed at.
 */
export function pastTargetNote(target: string, features: readonly string[]): string | null {
  if (!PAST_RETURNS.includes(target)) return null;
  const shared = features.filter((f) => FROM_PAST_PRICES.includes(f));
  const instead = `To test figures against returns that came afterwards, fit the historical panel's ${PANEL_TARGET}.`;
  if (shared.length === 0) {
    return `${target} is a return that has already happened, so this fit shows which figures went with stocks that have already risen, not which will rise next. ${instead}`;
  }
  return `${target} is a return that has already happened, and ${shared.join(', ')} ${
    shared.length === 1 ? 'is' : 'are'
  } worked out from the same past prices. The fit largely matches past returns to themselves, so a high R² here says nothing about what comes next. ${instead}`;
}
