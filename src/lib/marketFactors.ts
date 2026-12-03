/**
 * The Fama-French three factors by month, from the Kenneth French data library: what residual
 * momentum takes out of a stock's return (src/lib/designM.ts). One small public file; nothing
 * about the household is sent to get it. Pure: the server fetches and stores it
 * (api/_lib/factors.ts).
 */
import { z } from 'zod';
import { monthSchema } from './commonSchemas.js';

/** Month ("2026-09") to Mkt-RF, SMB, HML and RF, in percent as published. */
export type MarketFactors = Readonly<Record<string, readonly [number, number, number, number]>>;

const factorRow = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export const marketFactorsSchema = z.record(monthSchema, factorRow);

/** Months kept: the 36 a regression needs, with room for a month-end a few months back. */
export const FACTOR_MONTHS_KEPT = 60;

/**
 * The monthly rows of the factor file: a six-digit month, then the four figures. The yearly
 * table further down the file has four-digit years and is left out.
 */
export function parseFactorFile(text: string): MarketFactors {
  const out: Record<string, [number, number, number, number]> = {};
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(',').map((c) => c.trim());
    const month = cells[0] ?? '';
    if (cells.length < 5 || !/^\d{6}$/.test(month)) continue;
    const values = cells.slice(1, 5).map(Number);
    const [mkt, smb, hml, rf] = values;
    if (
      mkt === undefined ||
      smb === undefined ||
      hml === undefined ||
      rf === undefined ||
      !values.every((v) => Number.isFinite(v))
    ) {
      continue;
    }
    // A missing month is published as -99.99 or -999.
    if (values.some((v) => v <= -99)) continue;
    out[`${month.slice(0, 4)}-${month.slice(4)}`] = [mkt, smb, hml, rf];
  }
  return out;
}

/** The latest `count` months of a factor table. */
export function latestFactors(factors: MarketFactors, count = FACTOR_MONTHS_KEPT): MarketFactors {
  return Object.fromEntries(
    Object.keys(factors)
      .sort()
      .slice(-count)
      .flatMap((m) => {
        const row = factors[m];
        return row ? [[m, row] as const] : [];
      }),
  );
}

/** The latest month the factors are published for, or null for an empty table. */
export const latestFactorMonth = (factors: MarketFactors): string | null =>
  Object.keys(factors).sort().at(-1) ?? null;
