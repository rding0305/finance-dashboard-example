/**
 * Target allocation: buckets you name, each with a target share of your holdings and the tickers
 * in it (one bucket may take everything not named anywhere else). Compares what the lots are worth
 * now with those targets: each bucket's value and share, its drift from target, and the amount that
 * would put it exactly on target. A stock you name as held apart (company stock you are holding
 * or selling down, say) is in no bucket and is left out of every share
 * (docs/SATELLITE_SPEC.md, section 6). Arithmetic on your own targets: nothing here picks stocks
 * or says what to do (docs/SHARES_SPEC.md). Pure.
 *
 * Shares and drift are in hundredths of a percent; money in cents.
 */
import { z } from 'zod';
import { tickerSchema } from './shares.js';

export const MAX_BUCKETS = 6;
export const MAX_BUCKET_NAME = 40;
/** The default for the next-contribution preview: $1,400. */
export const DEFAULT_CONTRIBUTION_CENTS = 140_000;

export const bucketSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().trim().min(1).max(MAX_BUCKET_NAME),
  /** Target share, in hundredths of a percent (50% is 5000). */
  targetBps: z.number().int().min(0).max(10_000),
  tickers: z.array(tickerSchema).max(50),
  /** Takes every held stock not named in any bucket. */
  catchAll: z.boolean(),
});
export type Bucket = z.infer<typeof bucketSchema>;

/** How many stocks can be held apart from the buckets. */
export const MAX_APART = 10;

export const allocationSchema = z.object({
  buckets: z.array(bucketSchema).max(MAX_BUCKETS),
  /** Stocks held apart: in no bucket, and left out of every share. */
  apart: z.array(tickerSchema).max(MAX_APART).default([]),
});
export type AllocationSetup = z.infer<typeof allocationSchema>;

/** What's wrong with a setup, in words; empty when it can be used. */
export function setupProblems(buckets: readonly Bucket[], apart: readonly string[] = []): string[] {
  const problems: string[] = [];
  if (apart.length > MAX_APART) {
    problems.push(`Hold at most ${String(MAX_APART)} stocks apart.`);
  }
  if (buckets.length === 0) problems.push('Add at least one bucket.');
  if (buckets.length > MAX_BUCKETS) problems.push(`Use at most ${String(MAX_BUCKETS)} buckets.`);
  if (buckets.some((b) => !b.name.trim())) problems.push('Give every bucket a name.');
  const names = buckets.map((b) => b.name.trim().toLocaleLowerCase());
  if (new Set(names).size !== names.length) problems.push('Give each bucket its own name.');
  const sum = buckets.reduce((n, b) => n + b.targetBps, 0);
  if (buckets.length > 0 && sum !== 10_000) {
    problems.push(
      `The targets add up to ${(sum / 100).toFixed(2).replace(/\.?0+$/, '')}%; they must add up to 100%.`,
    );
  }
  if (buckets.filter((b) => b.catchAll).length > 1) {
    problems.push('Only one bucket can take everything else.');
  }
  const seen = new Map<string, string>();
  for (const b of buckets) {
    for (const t of b.tickers) {
      const other = seen.get(t);
      if (other !== undefined && other !== b.name) {
        problems.push(`${t} is in both ${other} and ${b.name}; put it in one.`);
      }
      seen.set(t, b.name);
    }
  }
  for (const t of new Set(apart)) {
    const bucket = seen.get(t);
    if (bucket !== undefined) {
      problems.push(`${t} is held apart and also in ${bucket}; take it out of one.`);
    }
  }
  return problems;
}

export interface Holding {
  ticker: string;
  /** What the shares are worth at the last close; null when there's no price yet. */
  worthCents: number | null;
}

export interface BucketRow {
  id: string;
  name: string;
  valueCents: number;
  currentBps: number;
  targetBps: number;
  /** Current share less target share, in hundredths of a percentage point. */
  driftBps: number;
  /** What would put the bucket exactly on target: positive to add, negative to take out. */
  toTargetCents: number;
  /** The held stocks counted in it. */
  tickers: string[];
}

export interface Allocation {
  rows: BucketRow[];
  /** Held stocks in no bucket (when no bucket takes everything else), with a target of 0. */
  unassigned: BucketRow | null;
  /** Held stocks with no price yet, left out of every figure. */
  unpriced: string[];
  /** Held stocks you keep apart from the buckets: counted in no share; null when there are none. */
  apart: { valueCents: number; tickers: string[] } | null;
  /** What the buckets hold together: stocks held apart aren't in it. */
  totalCents: number;
  /** The bucket furthest below its target (the most negative drift); null when none is below. */
  underweight: string | null;
}

export const UNASSIGNED_ID = 'unassigned';

function rowsFrom(
  buckets: readonly Bucket[],
  values: ReadonlyMap<string, { valueCents: number; tickers: string[] }>,
  unpriced: string[],
  apart: Allocation['apart'] = null,
): Allocation {
  const ids = [...buckets.map((b) => b.id), UNASSIGNED_ID];
  const totalCents = ids.reduce((n, id) => n + (values.get(id)?.valueCents ?? 0), 0);
  const row = (id: string, name: string, targetBps: number): BucketRow => {
    const v = values.get(id) ?? { valueCents: 0, tickers: [] };
    const share = totalCents > 0 ? v.valueCents / totalCents : 0;
    return {
      id,
      name,
      valueCents: v.valueCents,
      currentBps: Math.round(share * 10_000),
      targetBps,
      driftBps: Math.round(share * 10_000 - targetBps),
      toTargetCents: Math.round((targetBps / 10_000) * totalCents - v.valueCents),
      tickers: v.tickers,
    };
  };
  const rows = buckets.map((b) => row(b.id, b.name, b.targetBps));
  const rest = values.get(UNASSIGNED_ID);
  const unassigned =
    rest && rest.tickers.length > 0 ? row(UNASSIGNED_ID, 'Not in a bucket', 0) : null;
  let underweight: BucketRow | null = null;
  for (const r of rows) {
    if (r.driftBps < 0 && (!underweight || r.driftBps < underweight.driftBps)) underweight = r;
  }
  return {
    rows,
    unassigned,
    unpriced,
    apart,
    totalCents,
    underweight: underweight?.id ?? null,
  };
}

/** Holdings sorted into buckets, and each bucket's share, drift and distance from target. */
export function allocate(
  buckets: readonly Bucket[],
  holdings: readonly Holding[],
  /** Stocks held apart from the buckets. */
  apart: readonly string[] = [],
): Allocation {
  const outside = new Set(apart);
  const kept = { valueCents: 0, tickers: [] as string[] };
  const named = new Map<string, string>();
  for (const b of buckets) for (const t of b.tickers) if (!named.has(t)) named.set(t, b.id);
  const rest = buckets.find((b) => b.catchAll)?.id ?? UNASSIGNED_ID;
  const values = new Map<string, { valueCents: number; tickers: string[] }>();
  const unpriced: string[] = [];
  for (const h of holdings) {
    if (h.worthCents === null) {
      unpriced.push(h.ticker);
      continue;
    }
    if (outside.has(h.ticker)) {
      kept.valueCents += h.worthCents;
      kept.tickers.push(h.ticker);
      continue;
    }
    const id = named.get(h.ticker) ?? rest;
    const v = values.get(id) ?? { valueCents: 0, tickers: [] };
    values.set(id, { valueCents: v.valueCents + h.worthCents, tickers: [...v.tickers, h.ticker] });
  }
  return rowsFrom(buckets, values, unpriced, kept.tickers.length > 0 ? kept : null);
}

/**
 * The same figures if a contribution went entirely to the bucket furthest below target. Nothing is
 * changed or saved. Null when no bucket is below target or the amount isn't above 0.
 */
export function withContribution(
  buckets: readonly Bucket[],
  allocation: Allocation,
  contributionCents: number,
): { to: string; allocation: Allocation } | null {
  const to = allocation.underweight;
  if (to === null || !(contributionCents > 0)) return null;
  const values = new Map<string, { valueCents: number; tickers: string[] }>();
  for (const r of [...allocation.rows, ...(allocation.unassigned ? [allocation.unassigned] : [])]) {
    values.set(r.id, {
      valueCents: r.valueCents + (r.id === to ? contributionCents : 0),
      tickers: r.tickers,
    });
  }
  return { to, allocation: rowsFrom(buckets, values, allocation.unpriced, allocation.apart) };
}
