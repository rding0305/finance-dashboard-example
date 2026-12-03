import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  latestFactorMonth,
  latestFactors,
  parseFactorFile,
  type MarketFactors,
} from '../../src/lib/marketFactors.js';
import { loadKeyring } from './crypto.js';
import {
  FACTORS_ID,
  FACTORS_URL,
  FactorsError,
  factorsRecordSchema,
  fetchFactorFile,
  firstCsvInZip,
  readMarketData,
  refreshFactors,
  refreshFactorsWithin,
} from './factors.js';
import { MemoryBackend } from './memoryBackend.js';
import type { PricesPort } from './quotes.js';
import { RecordStore } from './store.js';

const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const NOW = new Date('2026-12-01T08:00:00Z');
const newStore = () => new RecordStore(new MemoryBackend(), ring, () => NOW);

/** The file as published: a preamble, monthly rows, then a yearly table. */
const FILE = [
  'This file was created using the 202609 CRSP database.',
  '',
  ',Mkt-RF,SMB,HML,RF',
  '202607,    1.94,   -0.28,   -1.27,    0.34',
  '202608,    2.61,    0.95,    0.44,    0.33',
  '202609,   -1.07,   -3.16,   -1.55,    0.31',
  '',
  ' Annual Factors: January-December ',
  ',Mkt-RF,SMB,HML,RF',
  '  2025,   17.20,   -4.10,    2.30,    4.20',
].join('\r\n');

/** A zip holding the given files, built by hand: local headers, then the central directory. */
function zipOf(files: { name: string; text: string; stored?: boolean }[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const raw = Buffer.from(f.text, 'latin1');
    const data = f.stored ? raw : deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(f.stored ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(f.stored ? 0 : 8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}

describe('parseFactorFile', () => {
  it('reads the monthly rows and leaves the yearly table out', () => {
    expect(parseFactorFile(FILE)).toEqual({
      '2026-07': [1.94, -0.28, -1.27, 0.34],
      '2026-08': [2.61, 0.95, 0.44, 0.33],
      '2026-09': [-1.07, -3.16, -1.55, 0.31],
    });
    expect(latestFactorMonth(parseFactorFile(FILE))).toBe('2026-09');
  });

  it('skips a month published as missing, and a row that is not numbers', () => {
    const text = '202609, -99.99, -99.99, -99.99, -99.99\n202610, 1.0, x, 0.2, 0.3\n';
    expect(parseFactorFile(text)).toEqual({});
  });

  it('keeps only the latest months asked for', () => {
    expect(Object.keys(latestFactors(parseFactorFile(FILE), 2))).toEqual(['2026-08', '2026-09']);
  });
});

describe('firstCsvInZip', () => {
  it('reads a deflated or a stored .csv, whichever file comes first', () => {
    expect(firstCsvInZip(zipOf([{ name: 'F-F_Research_Data_Factors.csv', text: FILE }]))).toBe(
      FILE,
    );
    const two = zipOf([
      { name: 'readme.txt', text: 'not this one' },
      { name: 'Factors.CSV', text: FILE, stored: true },
    ]);
    expect(firstCsvInZip(two)).toBe(FILE);
  });

  it('refuses what is not a zip, a zip with no .csv, and a damaged one', () => {
    expect(() => firstCsvInZip(new Uint8Array(Buffer.from('<html>not found</html>')))).toThrow(
      FactorsError,
    );
    expect(() => firstCsvInZip(zipOf([{ name: 'readme.txt', text: 'x' }]))).toThrow('No .csv');
    const cut = zipOf([{ name: 'a.csv', text: FILE }]);
    // Point the entry's local header past the end of the file.
    new DataView(cut.buffer).setUint32(cut.length - 22 - 5 - 4, 9_999_999, true);
    expect(() => firstCsvInZip(cut)).toThrow(FactorsError);
  });
});

describe('fetchFactorFile', () => {
  const long = Array.from({ length: 700 }, (_, i) => {
    const year = 1960 + Math.floor(i / 12);
    const month = String((i % 12) + 1).padStart(2, '0');
    return `${String(year)}${month}, 1.00, 0.10, -0.20, 0.30`;
  }).join('\n');

  it('asks for the one public file, naming the app and nothing else', async () => {
    const calls: { url: string; headers: Headers }[] = [];
    const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, headers: new Headers(init?.headers) });
      return Promise.resolve(new Response(zipOf([{ name: 'f.csv', text: long }])));
    }) as typeof fetch;
    const factors = await fetchFactorFile(fetcher);
    expect(Object.keys(factors)).toHaveLength(700);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(FACTORS_URL);
    expect(calls[0]?.headers.get('user-agent')).toBe('Household finance app');
    // The real server refuses a request that asks for a zip type by name.
    expect([...(calls[0]?.headers.keys() ?? [])]).toEqual(['user-agent']);
  });

  it('refuses a file with too few months, and an error answer', async () => {
    const short = (() =>
      Promise.resolve(new Response(zipOf([{ name: 'f.csv', text: FILE }])))) as typeof fetch;
    await expect(fetchFactorFile(short)).rejects.toThrow("didn't read as expected");
    const down = (() => Promise.resolve(new Response('', { status: 503 }))) as typeof fetch;
    await expect(fetchFactorFile(down)).rejects.toThrow('503');
  });
});

describe('refreshFactors', () => {
  const factors: MarketFactors = parseFactorFile(FILE);
  /** One bar at each month-end, the market up 2% a month. */
  const prices: PricesPort = {
    daily: (ticker) =>
      Promise.resolve(
        ticker === 'VOO'
          ? ['2026-08-31', '2026-09-30', '2026-10-30', '2026-11-30', '2026-12-01'].map(
              (date, i) => ({
                date,
                close: 500,
                adjClose: 500 * 1.02 ** i,
                divCash: 0,
                splitFactor: 1,
              }),
            )
          : [],
      ),
    name: () => Promise.resolve(null),
  };

  it('stores the factors and the market return of the whole months since', async () => {
    const store = newStore();
    const out = await refreshFactors({
      store,
      now: () => NOW,
      factorFile: () => Promise.resolve(factors),
      prices,
    });
    expect(out).toEqual({ refreshed: true });
    const saved = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(saved?.factors).toEqual(factors);
    // December is still under way: September, October and November are whole.
    expect(Object.keys(saved?.market ?? {})).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(saved?.market['2026-11']).toBeCloseTo(0.02, 12);
    expect(await readMarketData(store)).toEqual({ factors, market: saved?.market });
  });

  it('fetches at most once in 20 hours', async () => {
    const store = newStore();
    let fetched = 0;
    const deps = {
      store,
      now: () => NOW,
      factorFile: () => {
        fetched++;
        return Promise.resolve(factors);
      },
      prices: null,
    };
    await refreshFactors(deps);
    expect(await refreshFactors(deps)).toEqual({ refreshed: false });
    expect(fetched).toBe(1);
    const later = { ...deps, now: () => new Date(NOW.getTime() + 21 * 60 * 60 * 1000) };
    expect(await refreshFactors(later)).toEqual({ refreshed: true });
    expect(fetched).toBe(2);
  });

  it('asks again for the market alone when the last whole month is missing', async () => {
    const store = newStore();
    let files = 0;
    const factorFile = () => {
      files++;
      return Promise.resolve(factors);
    };
    // The price source refuses (the hour's allowance is used up): the factors are stored bare.
    const refused: PricesPort = { ...prices, daily: () => Promise.reject(new Error('over')) };
    await refreshFactors({ store, now: () => NOW, factorFile, prices: refused });
    const bare = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(bare?.market).toEqual({});
    // An hour later it gets through. The file isn't downloaded again, and still counts as
    // downloaded when it was.
    const later = new Date(NOW.getTime() + 60 * 60 * 1000);
    const out = await refreshFactors({ store, now: () => later, factorFile, prices });
    expect(out).toEqual({ refreshed: true });
    const saved = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(Object.keys(saved?.market ?? {})).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(saved?.fetchedAt).toBe(NOW.toISOString());
    expect(files).toBe(1);
    // Whole now: nothing more is asked for.
    expect(await refreshFactors({ store, now: () => later, factorFile, prices })).toEqual({
      refreshed: false,
    });
  });

  it('asks for the market again once a month has ended', async () => {
    const store = newStore();
    const lastDay = new Date('2026-11-30T15:00:00Z');
    // The morning of November's last day: its close isn't in yet.
    const november: PricesPort = {
      ...prices,
      daily: async (ticker, start) =>
        (await prices.daily(ticker, start)).filter((b) => b.date < '2026-11-30'),
    };
    const deps = { store, factorFile: () => Promise.resolve(factors) };
    await refreshFactors({ ...deps, now: () => lastDay, prices: november });
    const before = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(Object.keys(before?.market ?? {})).toEqual(['2026-09', '2026-10']);
    // Twelve hours on it is December: November is whole and wanted.
    await refreshFactors({ ...deps, now: () => NOW, prices });
    const after = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(Object.keys(after?.market ?? {})).toEqual(['2026-09', '2026-10', '2026-11']);
  });

  it('counts a month as whole from the evening of its last day, once that close is in', async () => {
    const store = newStore();
    // 8:30 pm in New York on November 30: still November, and the day's close is published.
    const evening = new Date('2026-12-01T01:30:00Z');
    const closed: PricesPort = {
      ...prices,
      daily: async (ticker, start) =>
        (await prices.daily(ticker, start)).filter((b) => b.date <= '2026-11-30'),
    };
    await refreshFactors({
      store,
      now: () => evening,
      factorFile: () => Promise.resolve(factors),
      prices: closed,
    });
    const saved = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(Object.keys(saved?.market ?? {})).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(saved?.market['2026-11']).toBeCloseTo(0.02, 12);
  });

  it('keeps what it had when the file or the prices fail', async () => {
    const store = newStore();
    await refreshFactors({
      store,
      now: () => NOW,
      factorFile: () => Promise.resolve(factors),
      prices,
    });
    const next = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    await refreshFactors({
      store,
      now: () => next,
      factorFile: () => Promise.reject(new FactorsError('down')),
      prices: { ...prices, daily: () => Promise.reject(new Error('down')) },
    });
    const saved = await store.get('settings', FACTORS_ID, factorsRecordSchema);
    expect(saved?.factors).toEqual(factors);
    expect(Object.keys(saved?.market ?? {})).toHaveLength(3);
  });

  it('stores nothing when there has never been a file', async () => {
    const store = newStore();
    const out = await refreshFactors({
      store,
      now: () => NOW,
      factorFile: () => Promise.reject(new FactorsError('down')),
      prices: null,
    });
    expect(out).toEqual({ refreshed: false });
    expect(await readMarketData(store)).toBeNull();
  });
});

describe('refreshFactorsWithin', () => {
  const one: MarketFactors = { '2026-09': [1.2, -0.4, 0.3, 0.38] };

  it('stores the factors like refreshFactors', async () => {
    const store = newStore();
    await refreshFactorsWithin({
      store,
      now: () => NOW,
      factorFile: () => Promise.resolve(one),
      prices: null,
    });
    expect((await readMarketData(store))?.factors).toEqual(one);
  });

  it('moves on after the wait when the source is slow, and never throws', async () => {
    const store = newStore();
    const started = Date.now();
    await refreshFactorsWithin(
      { store, now: () => NOW, factorFile: () => new Promise(() => undefined), prices: null },
      20,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await readMarketData(store)).toBeNull();
    // A store that fails is logged, not thrown.
    const broken = { get: () => Promise.reject(new Error('down')) } as unknown as RecordStore;
    await expect(
      refreshFactorsWithin({
        store: broken,
        now: () => NOW,
        factorFile: () => Promise.resolve(one),
        prices: null,
      }),
    ).resolves.toBeUndefined();
  });
});
