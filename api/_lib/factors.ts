/**
 * The market factors residual momentum needs (src/lib/designM.ts), fetched about once a day (by
 * the nightly run, or by Refresh prices when that comes first) and kept as one record:
 *
 * - The Fama-French three factors by month, from the Kenneth French data library: one small
 *   public zip, no key. The request names the app only; nothing about the household is sent.
 * - The market's own total return for the latest whole months (the S&P 500 fund's, from the
 *   price source), because the factor file comes out some weeks after a month ends and the
 *   missing months are estimated from it.
 *
 * Both are public figures and can be fetched again, so losing the record costs nothing.
 */
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import { monthSchema } from '../../src/lib/commonSchemas.js';
import { addMonths, monthOf, todayIn } from '../../src/lib/dates.js';
import { monthlyReturns, wholeMonthAt } from '../../src/lib/designM.js';
import {
  latestFactors,
  marketFactorsSchema,
  parseFactorFile,
  type MarketFactors,
} from '../../src/lib/marketFactors.js';
import { addDays } from '../../src/lib/shares.js';
import { errorFields, log } from './log.js';
import type { PricesPort } from './quotes.js';
import type { RecordStore } from './store.js';

export const FACTORS_URL =
  'https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/F-F_Research_Data_Factors_CSV.zip';
export const FACTORS_ID = 'market-factors';
/** The fund whose total return stands for the market's in months without published factors. */
export const MARKET_TICKER = 'VOO';
/** Whole months of the market's return kept: more than the factor file ever runs behind. */
const MARKET_MONTHS_KEPT = 6;
const MAX_ZIP_BYTES = 2_000_000;
const MAX_CSV_BYTES = 5_000_000;
const TIMEOUT_MS = 8_000;
/** The file goes back to 1926; far fewer monthly rows means it didn't read as expected. */
const MIN_MONTHS = 600;

export const factorsRecordSchema = z.object({
  fetchedAt: z.iso.datetime(),
  factors: marketFactorsSchema,
  /** The market's total return by month (0.021 is 2.1%), for the latest whole months. */
  market: z.record(monthSchema, z.number()).default({}),
});
export type FactorsRecord = z.infer<typeof factorsRecordSchema>;

/** What a stock's figures take from the record. */
export interface MarketData {
  factors: MarketFactors;
  market: Readonly<Record<string, number>>;
}

export class FactorsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FactorsError';
  }
}

/**
 * The text of the first .csv file in a zip, read from its central directory. Only what this one
 * file needs: stored or deflated entries, no encryption, no zip64.
 */
export function firstCsvInZip(zip: Uint8Array): string {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  // The end-of-central-directory record is at the end, before an optional comment.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (u32(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new FactorsError('Not a zip file');
  const entries = u16(end + 10);
  let at = u32(end + 16);
  for (let n = 0; n < entries; n++) {
    if (at + 46 > zip.length || u32(at) !== 0x02014b50) throw new FactorsError('Zip is damaged');
    const method = u16(at + 10);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const local = u32(at + 42);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
    if (!name.toLowerCase().endsWith('.csv')) continue;
    if (size > MAX_CSV_BYTES) throw new FactorsError('The file in the zip is too large');
    if (local + 30 > zip.length || u32(local) !== 0x04034b50) {
      throw new FactorsError('Zip is damaged');
    }
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const data = zip.subarray(start, start + packed);
    if (data.length !== packed) throw new FactorsError('Zip is damaged');
    const bytes =
      method === 0
        ? data
        : method === 8
          ? inflateRawSync(data, { maxOutputLength: MAX_CSV_BYTES })
          : null;
    if (!bytes) throw new FactorsError('Zip uses a compression this reader does not know');
    return new TextDecoder('latin1').decode(bytes);
  }
  throw new FactorsError('No .csv file in the zip');
}

/** Downloads and reads the factor file. Throws FactorsError when it can't be had or read. */
export async function fetchFactorFile(fetcher: typeof fetch = fetch): Promise<MarketFactors> {
  const res = await fetcher(FACTORS_URL, {
    // No Accept header: the server answers 406 to one that names a zip type it doesn't use.
    headers: { 'user-agent': 'Household finance app' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new FactorsError(`Factor file source answered ${String(res.status)}`);
  const zip = new Uint8Array(await res.arrayBuffer());
  if (zip.length > MAX_ZIP_BYTES) throw new FactorsError('Factor file is too large');
  const factors = parseFactorFile(firstCsvInZip(zip));
  if (Object.keys(factors).length < MIN_MONTHS) {
    throw new FactorsError("Factor file didn't read as expected");
  }
  return factors;
}

/** The stored factors and market returns, or null before the first fetch. */
export async function readMarketData(store: RecordStore): Promise<MarketData | null> {
  const saved = await store.get('settings', FACTORS_ID, factorsRecordSchema);
  return saved ? { factors: saved.factors, market: saved.market } : null;
}

export interface FactorsDeps {
  store: RecordStore;
  now: () => Date;
  /** The factor file's monthly rows. */
  factorFile: () => Promise<MarketFactors>;
  /** For the market's return; null when prices aren't set up. */
  prices: PricesPort | null;
}

/** A fetch within this long of the last one is skipped. */
const MIN_AGE_MS = 20 * 60 * 60 * 1000;

/** How long a caller waits for the market factors before moving on without them. */
export const FACTORS_WAIT_MS = 8_000;

/**
 * Fetches the factor file and the market's latest monthly returns and stores them. The file is
 * downloaded at most once in MIN_AGE_MS. The market's return is asked for again sooner when the
 * last whole month's is missing (the price source refused it, or a month has just ended):
 * without it no stock gets a residual momentum, so it can't wait a day. A part that can't be
 * fetched keeps what was stored before. Logs counts only.
 *
 * Callers run this before they fetch stocks: the market's return is one request to the price
 * source, and after a full refresh the hour's allowance has none left for it.
 */
export async function refreshFactors(deps: FactorsDeps): Promise<{ refreshed: boolean }> {
  const now = deps.now();
  const thisMonth = monthOf(todayIn(now));
  const saved = await deps.store.get('settings', FACTORS_ID, factorsRecordSchema);
  const fresh = saved !== null && now.getTime() - Date.parse(saved.fetchedAt) < MIN_AGE_MS;
  const marketWhole = saved?.market[addMonths(thisMonth, -1)] !== undefined;
  if (fresh && (marketWhole || !deps.prices)) return { refreshed: false };
  let factors: MarketFactors | null = saved?.factors ?? null;
  if (!fresh) {
    try {
      factors = latestFactors(await deps.factorFile());
    } catch (error) {
      log.warn('factors.file_failed', errorFields(error));
    }
  }
  let market = saved?.market ?? {};
  let gotMarket = false;
  if (deps.prices) {
    try {
      const start = addDays(`${addMonths(thisMonth, -MARKET_MONTHS_KEPT - 1)}-01`, -10);
      const bars = await deps.prices.daily(MARKET_TICKER, start);
      const returns = monthlyReturns(bars);
      // Whole months only. The month under way has no month-end yet, until the close of its last
      // day is in: from then a stock's own figures count it as whole (wholeMonthAt), so the
      // market's return for it is wanted the same evening.
      const lastClose = bars.reduce((latest, b) => (b.date > latest ? b.date : latest), '');
      const through = lastClose === '' ? '' : wholeMonthAt(lastClose.slice(0, 10));
      market = Object.fromEntries(
        [...returns]
          .filter(([month]) => month < thisMonth || month <= through)
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(-MARKET_MONTHS_KEPT),
      );
      gotMarket = true;
    } catch (error) {
      log.warn('factors.market_failed', errorFields(error));
    }
  }
  // Nothing new: no file was due and the market's return didn't come.
  if (!factors || (fresh && !gotMarket)) return { refreshed: false };
  // fetchedAt is when the file was last tried: a retry for the market alone leaves it be.
  const fetchedAt = fresh ? saved.fetchedAt : now.toISOString();
  const data = factorsRecordSchema.parse({ fetchedAt, factors, market });
  await deps.store.put('settings', { id: FACTORS_ID, data });
  log.info('factors.saved', {
    months: Object.keys(factors).length,
    marketMonths: Object.keys(market).length,
  });
  return { refreshed: true };
}

/**
 * refreshFactors for a caller with a time limit of its own: never throws, and after `waitMs` the
 * caller moves on (the fetch is left to finish or time out by itself). A slow source can't cost
 * the caller the rest of its work.
 */
export async function refreshFactorsWithin(
  deps: FactorsDeps,
  waitMs = FACTORS_WAIT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      refreshFactors(deps).catch((error: unknown) => {
        log.warn('factors.refresh_failed', errorFields(error));
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
