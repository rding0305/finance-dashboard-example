/**
 * Saved setups for the Regression Explorer: the data's name, calculated columns, target, features,
 * alpha and L1 ratio under a name, kept in this browser's localStorage on this device. Never the data itself:
 * a file has to be chosen again, and an app table is rebuilt from what the app has loaded.
 *
 * What's read back is checked entry by entry; anything malformed is skipped, and blocked
 * storage means an empty list and a save that reports it didn't stick.
 */
import { z } from 'zod';
import {
  DERIVED_OPS,
  MAX_DERIVED,
  MAX_DERIVED_LABEL,
  type DerivedSpec,
} from '../../lib/regression';
import { DEFAULT_ADVANCED, storedAdvancedSchema, type Advanced } from './regressionAdvanced';
import { badgeRulesSchema, type BadgeRule } from './regressionBadges';

export const PRESETS_KEY = 'regression-presets';
export const MAX_PRESETS = 50;
export const MAX_PRESET_NAME = 60;

const presetSchema = z.object({
  name: z.string().trim().min(1).max(MAX_PRESET_NAME),
  source: z.discriminatedUnion('from', [
    /** The file's name, so the screen can say which file to choose. */
    z.object({ from: z.literal('file'), name: z.string().max(260) }),
    /** Which app table, rebuilt when the setup is loaded. */
    z.object({ from: z.literal('app'), table: z.string().max(40) }),
  ]),
  /** Calculated columns, re-made in order when the setup is loaded. Older setups have none. */
  derived: z
    .array(
      z.object({
        op: z.enum(DERIVED_OPS),
        a: z.string().max(500),
        b: z.string().max(500).nullable(),
        label: z.string().max(MAX_DERIVED_LABEL),
      }),
    )
    .max(MAX_DERIVED)
    .default([]),
  target: z.string().max(500),
  features: z.array(z.string().max(500)).max(100),
  alpha: z.number().min(0),
  l1Ratio: z.number().min(0).max(1),
  /** Advanced modeling settings. Older setups have none, so they take the defaults. */
  advanced: storedAdvancedSchema.default(DEFAULT_ADVANCED),
  /** Badge rules for the row table. Older setups have none. */
  badges: badgeRulesSchema.default([]),
  savedAt: z.iso.datetime(),
});
export type Preset = z.infer<typeof presetSchema>;

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** The saved setups, newest first; empty when there are none or storage can't be read. */
export function readPresets(): Preset[] {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(PRESETS_KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const presets: Preset[] = [];
  for (const item of parsed.slice(0, MAX_PRESETS)) {
    const p = presetSchema.safeParse(item);
    if (p.success && !presets.some((q) => sameName(q.name, p.data.name))) presets.push(p.data);
  }
  return presets;
}

/** Saves the list; false when the browser wouldn't (storage blocked or full). */
export function writePresets(presets: readonly Preset[]): boolean {
  try {
    window.localStorage.setItem(PRESETS_KEY, JSON.stringify(presets.slice(0, MAX_PRESETS)));
    return true;
  } catch {
    return false;
  }
}

/**
 * The list with this setup first. A setup with the same name (ignoring case) is replaced; past
 * the limit, the oldest goes.
 */
export function withPreset(presets: readonly Preset[], preset: Preset): Preset[] {
  return [preset, ...presets.filter((p) => !sameName(p.name, preset.name))].slice(0, MAX_PRESETS);
}

export function withoutPreset(presets: readonly Preset[], name: string): Preset[] {
  return presets.filter((p) => !sameName(p.name, name));
}

export function hasPreset(presets: readonly Preset[], name: string): boolean {
  return presets.some((p) => sameName(p.name, name));
}

/** A checked setup, or why it can't be saved. */
export function makePreset(input: {
  name: string;
  source: Preset['source'];
  target: string;
  features: readonly string[];
  derived: readonly DerivedSpec[];
  alpha: number;
  l1Ratio: number;
  advanced: Advanced;
  badges: readonly BadgeRule[];
  now: Date;
}): { ok: true; preset: Preset } | { ok: false; error: string } {
  const name = input.name.trim();
  if (!name) return { ok: false, error: 'Type a name for this setup.' };
  if (name.length > MAX_PRESET_NAME) {
    return { ok: false, error: `Keep the name to ${String(MAX_PRESET_NAME)} characters.` };
  }
  if (!Number.isFinite(input.alpha) || input.alpha < 0) {
    return { ok: false, error: 'Set alpha to a number of 0 or more first.' };
  }
  if (!Number.isFinite(input.l1Ratio) || input.l1Ratio < 0 || input.l1Ratio > 1) {
    return { ok: false, error: 'Set the L1 ratio between 0 and 1 first.' };
  }
  const { halfLife } = input.advanced;
  if (halfLife !== null && !(Number.isFinite(halfLife) && halfLife > 0)) {
    return { ok: false, error: 'Set the half-life to a number above 0, or leave it blank, first.' };
  }
  const p = presetSchema.safeParse({
    name,
    source: input.source,
    derived: input.derived.map((d) => ({ ...d })),
    target: input.target,
    features: [...input.features],
    alpha: input.alpha,
    l1Ratio: input.l1Ratio,
    advanced: { ...input.advanced },
    badges: input.badges.map((b) => ({ ...b })),
    savedAt: input.now.toISOString(),
  });
  return p.success
    ? { ok: true, preset: p.data }
    : { ok: false, error: 'This setup is too big to save (very long column names or file name).' };
}
