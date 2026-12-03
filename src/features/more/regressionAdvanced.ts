/**
 * The Regression Explorer's advanced settings: preprocessing (scaling, a period or group column,
 * filling blanks), row weights and limits (Huber pass, time decay, non-negative weights), and how
 * auto-tune splits and scores. One shape for the screen, saved setups and snapshots.
 */
import { z } from 'zod';
import { MAX_PURGE_GAP, type ModelOptions } from '../../lib/regression';

export const advancedSchema = z.object({
  scaling: z.enum(['standard', 'rank']),
  group: z.string().max(500).nullable(),
  impute: z.boolean(),
  huber: z.boolean(),
  halfLife: z.number().positive().nullable(),
  nonNegative: z.boolean(),
  cv: z.enum(['random', 'blocked']),
  purgeGap: z.number().int().min(0).max(MAX_PURGE_GAP),
  metric: z.enum(['rmse', 'spearman']),
  oneSe: z.boolean(),
});
export type Advanced = z.infer<typeof advancedSchema>;

export const DEFAULT_ADVANCED: Advanced = {
  scaling: 'standard',
  group: null,
  impute: false,
  huber: false,
  halfLife: null,
  nonNegative: false,
  cv: 'random',
  purgeGap: 0,
  metric: 'rmse',
  oneSe: false,
};

/** As stored: anything left out (a setup saved before a setting existed) takes its default. */
export const storedAdvancedSchema = advancedSchema.partial().transform((a): Advanced => {
  const out: Record<string, unknown> = { ...DEFAULT_ADVANCED };
  for (const [key, value] of Object.entries(a)) if (value !== undefined) out[key] = value;
  return out as Advanced;
});

/** The options the fit itself uses (blanks are only filled under rank scaling). */
export function modelOptions(a: Advanced): ModelOptions {
  return {
    scaling: a.scaling,
    group: a.group,
    impute: a.scaling === 'rank' && a.impute,
    huber: a.huber,
    halfLife: a.halfLife,
    nonNegative: a.nonNegative,
  };
}

/** How many settings differ from the defaults (filling blanks counts only under rank scaling). */
export function changedCount(a: Advanced): number {
  let n = 0;
  for (const key of Object.keys(DEFAULT_ADVANCED) as (keyof Advanced)[]) {
    if (key === 'impute' && a.scaling !== 'rank') continue;
    if (!Object.is(a[key], DEFAULT_ADVANCED[key])) n++;
  }
  return n;
}

/** Longest settings line a snapshot keeps. */
export const MAX_SETTINGS_TEXT = 400;

/** The same settings, compared exactly (an unreadable half-life is NaN, never blank). */
export function sameAdvanced(a: Advanced, b: Advanced): boolean {
  return (Object.keys(DEFAULT_ADVANCED) as (keyof Advanced)[]).every((k) => Object.is(a[k], b[k]));
}

/** The fit's settings in words, for a snapshot; empty when they're all the defaults. */
export function modelText(a: Advanced): string {
  const parts: string[] = [];
  if (a.scaling === 'rank') {
    parts.push(
      `ranks in [-1, 1]${a.group ? ` within ${a.group}` : ''}${a.impute ? ', blanks set to 0' : ''}`,
    );
  } else if (a.group) parts.push(`periods from ${a.group}`);
  if (a.huber) parts.push('Huber pass');
  if (a.halfLife !== null) {
    parts.push(`half-life ${String(a.halfLife)} ${a.group ? 'periods' : 'rows'}`);
  }
  if (a.nonNegative) parts.push('weights ≥ 0');
  if (parts.length === 0) return '';
  const text = parts.join('; ');
  const line = `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  return line.length > MAX_SETTINGS_TEXT ? `${line.slice(0, MAX_SETTINGS_TEXT - 1)}…` : line;
}
