/**
 * Saved snapshots for the Regression Explorer: one run's settings, scores, weights and every
 * row's actual and fitted values, kept in this browser's localStorage on this device so runs can
 * be compared later. Unlike a saved setup, a snapshot holds the run's numbers (the rows' labels
 * and values), so the screen says so where it's saved.
 *
 * Rows are stored as columns (labels, actual, fitted) to keep the JSON small; residual is
 * actual − fitted, worked out again on read exactly as the fit worked it out. What's read back is
 * checked entry by entry; anything malformed is skipped.
 */
import { z } from 'zod';
import type { Coefficient, FittedRow } from '../../lib/regression';
import { MAX_SETTINGS_TEXT } from './regressionAdvanced';
import {
  badgeRulesSchema,
  badgesFor,
  fittedRanks,
  type Badge,
  type BadgeRule,
} from './regressionBadges';

export const SNAPSHOTS_KEY = 'regression-snapshots';
/** Most snapshots kept; saving one more drops the oldest. */
export const MAX_SNAPSHOTS = 50;
/**
 * Storage is counted in characters of stored JSON, as browsers count localStorage (about 5
 * million per site, shared with every other saved setting). One snapshot can take at most
 * MAX_SNAPSHOT_CHARS, and all of them together MAX_SNAPSHOTS_CHARS: past that the oldest go, so
 * the view choice, appearance, saved setups and a bank link in progress always have room.
 */
export const MAX_SNAPSHOT_CHARS = 500_000;
export const MAX_SNAPSHOTS_CHARS = 2_000_000;

const stored = (s: Snapshot) => JSON.stringify(s).length;
export const MAX_SNAPSHOT_LABEL = 80;

const finite = z.number();

const snapshotSchema = z
  .object({
    id: z.string().min(1).max(100),
    savedAt: z.iso.datetime(),
    label: z.string().trim().min(1).max(MAX_SNAPSHOT_LABEL),
    /** The data it was fitted on, in words (a file's name or an app table). */
    source: z.string().max(300),
    target: z.string().max(500),
    alpha: z.number().min(0),
    l1Ratio: z.number().min(0).max(1),
    r2: finite.nullable(),
    rmse: finite,
    /** From auto-tune, when the run's alpha and L1 ratio were the tuned pair; else null. */
    cvRmse: finite.nullable(),
    /** Out-of-fold Spearman correlation from the same auto-tune; null when there's none. */
    spearman: finite.nullable().default(null),
    /** The advanced settings in words ("Huber pass; weights ≥ 0."); empty for the defaults. */
    settings: z.string().max(MAX_SETTINGS_TEXT).default(''),
    rawIntercept: finite,
    weights: z
      .array(
        z.object({
          feature: z.string().max(500),
          weight: finite,
          rawWeight: finite,
          mean: finite,
          sd: finite,
          constant: z.boolean(),
        }),
      )
      .max(100),
    labelColumn: z.string().max(500).nullable(),
    /** The badge rules in use (none for snapshots saved before badges existed). */
    badgeRules: badgeRulesSchema.default([]),
    rows: z.object({
      labels: z.array(z.string().max(500)).max(10_000),
      actual: z.array(finite).max(10_000),
      fitted: z.array(finite).max(10_000),
      /** Rank by fitted value, 1 the highest; worked out on read for older snapshots. */
      rank: z.array(z.number().int().positive()).max(10_000).optional(),
      /** Each row's badges, as places in badgeRules. */
      badges: z
        .array(z.array(z.number().int().min(0)).max(10))
        .max(10_000)
        .optional(),
    }),
  })
  .refine(
    (s) =>
      s.rows.labels.length === s.rows.actual.length &&
      s.rows.actual.length === s.rows.fitted.length &&
      (s.rows.rank === undefined || s.rows.rank.length === s.rows.labels.length) &&
      (s.rows.badges === undefined || s.rows.badges.length === s.rows.labels.length),
    { message: 'Row columns differ in length.' },
  );
export type Snapshot = z.infer<typeof snapshotSchema>;

export interface SnapshotRow extends FittedRow {
  rank: number;
  badges: Badge[];
}

/** A snapshot's rows as the row table shows them, with each row's rank and badges. */
export function snapshotRows(s: Snapshot): SnapshotRow[] {
  const rows = s.rows.labels.map((rowLabel, i) => {
    const actual = s.rows.actual[i] ?? 0;
    const fitted = s.rows.fitted[i] ?? 0;
    return { rowLabel, actual, fitted, residual: actual - fitted };
  });
  const ranks = s.rows.rank ?? fittedRanks(rows);
  const badges = s.rows.badges
    ? s.rows.badges.map((places) =>
        places.flatMap((p) => {
          const rule = s.badgeRules[p];
          return rule ? [{ label: rule.label, tone: rule.tone }] : [];
        }),
      )
    : badgesFor(rows, s.badgeRules);
  return rows.map((r, i) => ({ ...r, rank: ranks[i] ?? 0, badges: badges[i] ?? [] }));
}

/** How many of each kind of change a comparison lists. */
export const DIFF_LIMIT = 10;

export interface SnapshotDiff {
  /** Rows in both snapshots, matched by label (the 2nd "AAPL" with the 2nd, and so on). */
  matched: number;
  /** Rows whose rank changed most; change is before − after (positive: moved up). */
  movers: { label: string; before: number; after: number; change: number }[];
  /** Rows that took on or lost a badge (rows in only one snapshot count with all their badges). */
  badgeChanges: { label: string; entered: string[]; exited: string[] }[];
  /** Features whose standardized weight changed most; null where a feature wasn't in a run. */
  weightShifts: { feature: string; before: number | null; after: number | null; change: number }[];
}

/** Row keys: the label, and which occurrence of it this is, so repeated labels still match. */
function keyed(rows: readonly SnapshotRow[]): Map<string, { label: string; row: SnapshotRow }> {
  const seen = new Map<string, number>();
  const out = new Map<string, { label: string; row: SnapshotRow }>();
  for (const row of rows) {
    const n = (seen.get(row.rowLabel) ?? 0) + 1;
    seen.set(row.rowLabel, n);
    out.set(`${row.rowLabel}\u0000${String(n)}`, {
      label: n === 1 ? row.rowLabel : `${row.rowLabel} (${String(n)})`,
      row,
    });
  }
  return out;
}

/**
 * What changed from an earlier snapshot to a later one, the same way every time: the biggest rank
 * movers, rows that entered or left a badge, and the biggest weight shifts. Ties go by label.
 */
export function compareSnapshots(later: Snapshot, earlier: Snapshot): SnapshotDiff {
  const now = keyed(snapshotRows(later));
  const then = keyed(snapshotRows(earlier));
  const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);

  const movers: SnapshotDiff['movers'] = [];
  let matched = 0;
  for (const [key, { label, row }] of now) {
    const old = then.get(key);
    if (!old) continue;
    matched++;
    const change = old.row.rank - row.rank;
    if (change !== 0) movers.push({ label, before: old.row.rank, after: row.rank, change });
  }
  movers.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || byLabel(a, b));

  const names = (row: SnapshotRow | undefined) => new Set(row?.badges.map((b) => b.label) ?? []);
  const badgeChanges: SnapshotDiff['badgeChanges'] = [];
  for (const key of new Set([...now.keys(), ...then.keys()])) {
    const a = names(then.get(key)?.row);
    const b = names(now.get(key)?.row);
    const entered = [...b].filter((x) => !a.has(x));
    const exited = [...a].filter((x) => !b.has(x));
    if (entered.length + exited.length > 0) {
      badgeChanges.push({ label: (now.get(key) ?? then.get(key))?.label ?? key, entered, exited });
    }
  }
  badgeChanges.sort(byLabel);

  const before = new Map(earlier.weights.map((w) => [w.feature, w.weight]));
  const after = new Map(later.weights.map((w) => [w.feature, w.weight]));
  const weightShifts = [...new Set([...after.keys(), ...before.keys()])]
    .map((feature) => {
      const b = before.get(feature) ?? null;
      const a = after.get(feature) ?? null;
      return { feature, before: b, after: a, change: (a ?? 0) - (b ?? 0) };
    })
    .filter((w) => w.change !== 0 || w.before === null || w.after === null)
    .sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.feature.localeCompare(y.feature));

  return {
    matched,
    movers: movers.slice(0, DIFF_LIMIT),
    badgeChanges,
    weightShifts: weightShifts.slice(0, DIFF_LIMIT),
  };
}

/** The saved snapshots, newest first; empty when there are none or storage can't be read. */
export function readSnapshots(): Snapshot[] {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(SNAPSHOTS_KEY);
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
  const snapshots: Snapshot[] = [];
  for (const item of parsed.slice(0, MAX_SNAPSHOTS)) {
    const s = snapshotSchema.safeParse(item);
    if (s.success && !snapshots.some((t) => t.id === s.data.id)) snapshots.push(s.data);
  }
  // Saved before the allowance existed, a list may be over it: it's all shown, and the next save
  // trims it to fit and names what it dropped.
  return snapshots;
}

/** Saves the list; false when the browser wouldn't (storage blocked or full). */
export function writeSnapshots(snapshots: readonly Snapshot[]): boolean {
  try {
    window.localStorage.setItem(SNAPSHOTS_KEY, JSON.stringify(snapshots.slice(0, MAX_SNAPSHOTS)));
    return true;
  } catch {
    return false;
  }
}

/**
 * The list with this snapshot first, and the oldest ones that had to go to stay within the count
 * and the storage allowance.
 */
export function withSnapshot(
  snapshots: readonly Snapshot[],
  snapshot: Snapshot,
): { snapshots: Snapshot[]; dropped: Snapshot[] } {
  const { kept, dropped } = withinAllowance([
    snapshot,
    ...snapshots.filter((s) => s.id !== snapshot.id),
  ]);
  return { snapshots: kept, dropped };
}

/** The newest snapshots that fit the count and the storage allowance, and the rest. */
function withinAllowance(all: readonly Snapshot[]): { kept: Snapshot[]; dropped: Snapshot[] } {
  const kept: Snapshot[] = [];
  let chars = 2; // the array's brackets
  for (const s of all) {
    const size = stored(s) + 1;
    if (kept.length >= MAX_SNAPSHOTS || (kept.length > 0 && chars + size > MAX_SNAPSHOTS_CHARS)) {
      break;
    }
    kept.push(s);
    chars += size;
  }
  return { kept, dropped: all.slice(kept.length) };
}

export function withoutSnapshot(snapshots: readonly Snapshot[], id: string): Snapshot[] {
  return snapshots.filter((s) => s.id !== id);
}

/** Each row's badges as places in the rule list (compact to store). */
function badgePlaces(rows: readonly FittedRow[], rules: readonly BadgeRule[]): number[][] {
  const out: number[][] = rows.map(() => []);
  rules.forEach((rule, place) => {
    badgesFor(rows, [rule]).forEach((hits, i) => {
      if (hits.length > 0) out[i]?.push(place);
    });
  });
  return out;
}

/** A checked snapshot of a run, or why it can't be saved. */
export function makeSnapshot(input: {
  id: string;
  label: string;
  source: string;
  target: string;
  alpha: number;
  l1Ratio: number;
  r2: number | null;
  rmse: number;
  cvRmse: number | null;
  spearman: number | null;
  settings: string;
  rawIntercept: number;
  weights: readonly Coefficient[];
  labelColumn: string | null;
  rows: readonly FittedRow[];
  badgeRules: readonly BadgeRule[];
  now: Date;
}): { ok: true; snapshot: Snapshot } | { ok: false; error: string } {
  const label = input.label.trim();
  if (!label) return { ok: false, error: 'Type a name for this snapshot.' };
  if (label.length > MAX_SNAPSHOT_LABEL) {
    return { ok: false, error: `Keep the name to ${String(MAX_SNAPSHOT_LABEL)} characters.` };
  }
  const s = snapshotSchema.safeParse({
    id: input.id,
    savedAt: input.now.toISOString(),
    label,
    source: input.source,
    target: input.target,
    alpha: input.alpha,
    l1Ratio: input.l1Ratio,
    r2: input.r2,
    rmse: input.rmse,
    cvRmse: input.cvRmse,
    spearman: input.spearman,
    settings: input.settings,
    rawIntercept: input.rawIntercept,
    weights: input.weights.map(({ feature, weight, rawWeight, mean, sd, constant }) => ({
      feature,
      weight,
      rawWeight,
      mean,
      sd,
      constant,
    })),
    labelColumn: input.labelColumn,
    badgeRules: input.badgeRules.map((r) => ({ ...r })),
    rows: {
      labels: input.rows.map((r) => r.rowLabel),
      actual: input.rows.map((r) => r.actual),
      fitted: input.rows.map((r) => r.fitted),
      rank: fittedRanks(input.rows),
      badges: badgePlaces(input.rows, input.badgeRules),
    },
  });
  if (!s.success) {
    return {
      ok: false,
      error: "This run can't be saved as a snapshot (a name or value is too long).",
    };
  }
  const chars = stored(s.data);
  if (chars > MAX_SNAPSHOT_CHARS) {
    return {
      ok: false,
      error: `This run is too big to keep as a snapshot (${(chars / 1_000_000).toFixed(1)} MB; the most is ${String(MAX_SNAPSHOT_CHARS / 1_000_000)} MB). Fewer rows would fit.`,
    };
  }
  return { ok: true, snapshot: s.data };
}
