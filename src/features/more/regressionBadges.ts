/**
 * Threshold badges for the Regression Explorer's row table: rules on a row's fitted value or
 * residual ("top 10% of fitted", "residual ≤ −5") that put a short label, in Pine or Mulberry,
 * beside the rows that match. Generic: the label and colour are whatever the person picks.
 * Saved with setups; a snapshot keeps the rules and each row's badges. Pure.
 */
import { z } from 'zod';
import type { FittedRow } from '../../lib/regression';

export const MAX_BADGE_RULES = 10;
export const MAX_BADGE_LABEL = 30;

export const badgeRuleSchema = z
  .object({
    column: z.enum(['fitted', 'residual']),
    /** top / bottom: the highest or lowest N% of rows; gte / lte: at or past a cutoff. */
    kind: z.enum(['top', 'bottom', 'gte', 'lte']),
    /** N for top and bottom (above 0, at most 100), else the cutoff. */
    value: z.number(),
    label: z.string().trim().min(1).max(MAX_BADGE_LABEL),
    tone: z.enum(['pine', 'mulberry']),
  })
  .refine((r) => (r.kind === 'top' || r.kind === 'bottom' ? r.value > 0 && r.value <= 100 : true), {
    message: 'The percentage must be above 0 and at most 100.',
  });
export type BadgeRule = z.infer<typeof badgeRuleSchema>;

export const badgeRulesSchema = z.array(badgeRuleSchema).max(MAX_BADGE_RULES);

/** Why a rule can't be added, or null when it's fine. */
export function badgeRuleProblem(rule: BadgeRule): string | null {
  if (!rule.label.trim()) return 'Give the badge a label.';
  if (rule.label.trim().length > MAX_BADGE_LABEL) {
    return `Keep the label to ${String(MAX_BADGE_LABEL)} characters.`;
  }
  if (!Number.isFinite(rule.value)) return 'Type a number for the rule.';
  if ((rule.kind === 'top' || rule.kind === 'bottom') && !(rule.value > 0 && rule.value <= 100)) {
    return 'The percentage must be above 0 and at most 100.';
  }
  return null;
}

/** A rule in words: "Top 10% of fitted", "Residual ≤ −5". */
export function ruleText(rule: BadgeRule, format: (v: number) => string = String): string {
  const column = rule.column === 'fitted' ? 'fitted' : 'residual';
  if (rule.kind === 'top') return `Top ${String(rule.value)}% of ${column}`;
  if (rule.kind === 'bottom') return `Bottom ${String(rule.value)}% of ${column}`;
  const name = column.charAt(0).toUpperCase() + column.slice(1);
  return `${name} ${rule.kind === 'gte' ? '≥' : '≤'} ${format(rule.value)}`;
}

export interface Badge {
  label: string;
  tone: BadgeRule['tone'];
}

/**
 * Each row's badges, in the order of the rules. Top and bottom N% take the first
 * ceil(n × N / 100) rows by that column (highest first for top, lowest for bottom), ties broken
 * by row order, so the same rows always get the same badges.
 */
export function badgesFor(
  rows: readonly Pick<FittedRow, 'fitted' | 'residual'>[],
  rules: readonly BadgeRule[],
): Badge[][] {
  const out: Badge[][] = rows.map(() => []);
  for (const rule of rules) {
    const value = (i: number) => rows[i]?.[rule.column] ?? Number.NaN;
    let hits: number[];
    if (rule.kind === 'top' || rule.kind === 'bottom') {
      const k = Math.min(rows.length, Math.ceil((rows.length * rule.value) / 100));
      const sign = rule.kind === 'top' ? -1 : 1;
      hits = rows
        .map((_, i) => i)
        .sort((a, b) => sign * (value(a) - value(b)) || a - b)
        .slice(0, k);
    } else {
      hits = rows
        .map((_, i) => i)
        .filter((i) => (rule.kind === 'gte' ? value(i) >= rule.value : value(i) <= rule.value));
    }
    for (const i of hits) out[i]?.push({ label: rule.label.trim(), tone: rule.tone });
  }
  return out;
}

/** Ranks by fitted value, 1 for the highest, ties broken by row order. */
export function fittedRanks(rows: readonly Pick<FittedRow, 'fitted'>[]): number[] {
  const order = rows
    .map((_, i) => i)
    .sort((a, b) => (rows[b]?.fitted ?? 0) - (rows[a]?.fitted ?? 0) || a - b);
  const ranks = new Array<number>(rows.length).fill(0);
  order.forEach((row, k) => (ranks[row] = k + 1));
  return ranks;
}
