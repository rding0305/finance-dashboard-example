import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { DailyBar } from '../../../src/lib/quoteStats.js';
import {
  lotRecordSchema,
  MAX_WATCH,
  watchRecordSchema,
  type LotInput,
} from '../../../src/lib/shares.js';
import type { MarketFactors } from '../../../src/lib/marketFactors.js';
import { loadKeyring, recordId } from '../crypto.js';
import { FACTORS_ID, factorsRecordSchema } from '../factors.js';
import { MemoryBackend } from '../memoryBackend.js';
import {
  budgetedPrices,
  PRICE_REQUESTS_PER_HOUR,
  QuoteError,
  quoteRecordSchema,
  type PricesPort,
} from '../quotes.js';
import { MemoryCounters } from '../rateLimit.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { RecordStore } from '../store.js';
import { makeEditHandler } from './edit.js';

const ORIGIN = 'https://finance.example.test';
const NOW = new Date('2026-11-28T15:00:00Z');
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const secret = randomBytes(32);
const quoteId = (ticker: string) => recordId(ring, 'quote', ticker);

const bar = (date: string, close: number): DailyBar => ({
  date,
  close,
  adjClose: close,
  divCash: 0,
  splitFactor: 1,
});

/** A price source that knows BNKA and NVDA, and counts what it was asked. */
function fakePrices(): PricesPort & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    daily(ticker) {
      asked.push(ticker);
      const prices: Record<string, number> = { BNKA: 184.93, NVDA: 140 };
      const price = prices[ticker];
      if (price === undefined) return Promise.reject(new QuoteError('Unknown ticker', true));
      return Promise.resolve([bar('2026-11-26', price - 1), bar('2026-11-27', price)]);
    },
    name: (ticker) => Promise.resolve(ticker === 'BNKA' ? 'Northwind Bank' : null),
  };
}

let store: RecordStore;
let prices: ReturnType<typeof fakePrices>;
let cookie: string;
let ids: number;
let pricesSetUp: boolean;
/** When set, prices go through this (e.g. a budgeted wrapper) instead of the plain fake. */
let pricePort: PricesPort | null;
/** When set, the market factor file a refresh reads. */
let factorFile: (() => Promise<MarketFactors>) | null;

function handler() {
  return makeEditHandler({
    config: { sessionSecret: secret, allowedOrigins: [ORIGIN] },
    store,
    now: () => NOW,
    newId: () => `id${String(++ids).padStart(20, '0')}`,
    importedTxnId: (externalId) => recordId(ring, 'txn', externalId),
    shares: {
      prices: pricesSetUp ? (pricePort ?? prices) : null,
      earnings: null,
      quoteId,
      ...(factorFile ? { factorFile } : {}),
    },
  });
}

beforeEach(async () => {
  store = new RecordStore(new MemoryBackend(), ring, () => NOW);
  prices = fakePrices();
  ids = 0;
  pricesSetUp = true;
  pricePort = null;
  factorFile = null;
  cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, NOW)}`;
});

function post(action: string, body: unknown) {
  return handler()(
    new Request(`${ORIGIN}/api/edit?action=${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
      body: JSON.stringify(body),
    }),
  );
}

const lot = (over: Partial<LotInput> = {}): LotInput => ({
  ticker: 'BNKA',
  owner: 'p1',
  date: '2026-03-31',
  sharesE4: 79_280,
  costCents: 144_631,
  aspp: true,
  sales: [],
  ...over,
});

describe('lots', () => {
  it('saves a lot, fetching its stock’s prices the first time', async () => {
    const res = await post('lot-save', { lot: lot() });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect(await store.get('lot', id, lotRecordSchema)).toMatchObject({
      ticker: 'BNKA',
      sharesE4: 79_280,
      createdAt: NOW.toISOString(),
    });
    expect(await store.get('quote', quoteId('BNKA'), quoteRecordSchema)).toMatchObject({
      closeCents: 18_493,
      name: 'Northwind Bank',
    });
    // A second lot of the same stock doesn't fetch again.
    await post('lot-save', { lot: lot({ date: '2026-04-30' }) });
    expect(prices.asked).toEqual(['BNKA']);
  });

  it('refuses a ticker the price source doesn’t know, and dates after today', async () => {
    const unknown = await post('lot-save', { lot: lot({ ticker: 'ZZZZ' }) });
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toEqual({ error: 'No prices found for ZZZZ. Check the ticker.' });
    expect((await post('lot-save', { lot: lot({ date: '2026-11-29' }) })).status).toBe(422);
    expect(
      (
        await post('lot-save', {
          lot: lot({ sales: [{ date: '2026-12-01', sharesE4: 1, proceedsCents: 1 }] }),
        })
      ).status,
    ).toBe(422);
  });

  it('takes the ticker as typed when prices aren’t set up', async () => {
    pricesSetUp = false;
    expect((await post('lot-save', { lot: lot({ ticker: 'ZZZZ' }) })).status).toBe(200);
  });

  it('records a sale by replacing the lot, keeping when it was first added', async () => {
    const { id } = (await (await post('lot-save', { lot: lot() })).json()) as { id: string };
    const sales = [{ date: '2026-11-28', sharesE4: 10_000, proceedsCents: 18_493 }];
    expect((await post('lot-save', { id, lot: lot({ sales }) })).status).toBe(200);
    expect(await store.get('lot', id, lotRecordSchema)).toMatchObject({
      sales,
      createdAt: NOW.toISOString(),
    });
    expect((await post('lot-save', { id: 'idmissing000000000000000', lot: lot() })).status).toBe(
      404,
    );
  });

  it('drops a stock’s quote when its last lot is deleted', async () => {
    const { id } = (await (await post('lot-save', { lot: lot() })).json()) as { id: string };
    expect((await post('lot-delete', { id })).status).toBe(200);
    expect(await store.get('lot', id, lotRecordSchema)).toBeNull();
    expect(await store.get('quote', quoteId('BNKA'), quoteRecordSchema)).toBeNull();
  });
});

describe('watchlist', () => {
  it('watches a stock once, remembering the close on the day it was added', async () => {
    const first = (await (await post('watch-add', { ticker: 'nvda' })).json()) as { id: string };
    const again = (await (await post('watch-add', { ticker: 'NVDA' })).json()) as { id: string };
    expect(again.id).toBe(first.id);
    expect(await store.get('watch', first.id, watchRecordSchema)).toEqual({
      ticker: 'NVDA',
      addedOn: '2026-11-28',
      addedCloseCents: 14_000,
      createdAt: NOW.toISOString(),
    });
  });

  it('keeps the quote while a lot still holds the stock', async () => {
    await post('lot-save', { lot: lot() });
    const { id } = (await (await post('watch-add', { ticker: 'BNKA' })).json()) as { id: string };
    await post('watch-delete', { id });
    expect(await store.get('quote', quoteId('BNKA'), quoteRecordSchema)).not.toBeNull();
  });

  it('refuses a malformed or unknown ticker', async () => {
    expect((await post('watch-add', { ticker: '1BAD' })).status).toBe(422);
    expect((await post('watch-add', { ticker: 'ZZZZ' })).status).toBe(422);
  });
});

/** A budgeted price port whose hourly allowance has `left` requests remaining. */
async function budgetWith(left: number) {
  const counters = new MemoryCounters();
  for (let i = 0; i < PRICE_REQUESTS_PER_HOUR - left; i++) {
    await counters.hit('quotes:tiingo', 3_600_000, NOW);
  }
  return budgetedPrices(prices, counters, () => NOW);
}

describe('watch-add-many', () => {
  it('adds a pasted list, skipping repeats and refusing tickers the price source doesn’t know', async () => {
    await post('watch-add', { ticker: 'BNKA' });
    const res = await post('watch-add-many', { tickers: ['bnka', 'NVDA', 'ZZZZ', 'nvda'] });
    expect(await res.json()).toEqual({
      ok: true,
      added: 1,
      already: 1,
      waiting: 0,
      notFound: ['ZZZZ'],
      full: [],
    });
    const watched = (await store.list('watch', watchRecordSchema)).map((w) => w.data);
    expect(watched.map((w) => w.ticker).sort()).toEqual(['BNKA', 'NVDA']);
    expect(watched.find((w) => w.ticker === 'NVDA')?.addedCloseCents).toBe(14_000);
  });

  it('refuses a malformed ticker anywhere in the list, or an empty list', async () => {
    expect((await post('watch-add-many', { tickers: ['BNKA', '1BAD'] })).status).toBe(422);
    expect((await post('watch-add-many', { tickers: [] })).status).toBe(422);
  });

  it('adds the rest as typed once the hourly price allowance runs out, without asking again', async () => {
    // One request left: the first stock's daily prices. Its name lookup and the others wait.
    pricePort = await budgetWith(1);
    const res = await post('watch-add-many', { tickers: ['BNKA', 'NVDA', 'ZZZZ'] });
    expect(await res.json()).toMatchObject({ added: 3, waiting: 2, notFound: [] });
    // Once the allowance ran out, nothing else was sent to the price source.
    expect(prices.asked).toEqual(['BNKA']);
    const byTicker = new Map(
      (await store.list('watch', watchRecordSchema)).map((w) => [w.data.ticker, w.data]),
    );
    expect(byTicker.get('BNKA')?.addedCloseCents).toBe(18_493);
    expect(byTicker.get('NVDA')?.addedCloseCents).toBeNull();
  });

  it('gives the place of a ticker that isn’t found to the next one in the list', async () => {
    await store.putMany(
      'watch',
      Array.from({ length: MAX_WATCH - 1 }, (_, i) => ({
        id: `w${String(i).padStart(21, '0')}`,
        data: {
          ticker: `T${String(i)}`,
          addedOn: '2026-11-01',
          addedCloseCents: 100,
          createdAt: NOW.toISOString(),
        },
      })),
    );
    const res = await post('watch-add-many', { tickers: ['ZZZZ', 'NVDA', 'BNKA'] });
    expect(await res.json()).toMatchObject({ added: 1, notFound: ['ZZZZ'], full: ['BNKA'] });
    const watched = (await store.list('watch', watchRecordSchema)).map((w) => w.data.ticker);
    expect(watched).toContain('NVDA');
  });

  it('stops at the watchlist limit and names what didn’t fit', async () => {
    await store.putMany(
      'watch',
      Array.from({ length: MAX_WATCH - 1 }, (_, i) => ({
        id: `w${String(i).padStart(21, '0')}`,
        data: {
          ticker: `T${String(i)}`,
          addedOn: '2026-11-01',
          addedCloseCents: 100,
          createdAt: NOW.toISOString(),
        },
      })),
    );
    const res = await post('watch-add-many', { tickers: ['BNKA', 'NVDA', 'AAPL'] });
    expect(await res.json()).toMatchObject({ added: 1, full: ['NVDA', 'AAPL'] });
  });
});

describe('prices-refresh', () => {
  it('says so when prices aren’t set up', async () => {
    pricesSetUp = false;
    expect((await post('prices-refresh', {})).status).toBe(409);
  });

  it('fetches what’s held or watched and isn’t fresh, and fills in a missing added price', async () => {
    pricesSetUp = false;
    await post('watch-add', { ticker: 'NVDA' });
    pricesSetUp = true;
    const res = await post('prices-refresh', {});
    expect(await res.json()).toEqual({
      ok: true,
      fetched: 1,
      skipped: 0,
      failed: 0,
      waiting: 0,
      named: 0,
      filings: 0,
    });
    const [watch] = await store.list('watch', watchRecordSchema);
    expect(watch?.data.addedCloseCents).toBe(14_000);
    // Fetched a moment ago: skipped.
    expect(await (await post('prices-refresh', {})).json()).toMatchObject({
      fetched: 0,
      skipped: 1,
    });
  });
});

describe('prices-refresh and the market factors', () => {
  const FILE: MarketFactors = {
    '2026-09': [1.2, -0.4, 0.3, 0.38],
    '2026-10': [0.5, 0.1, -0.2, 0.37],
  };
  const savedFactors = () => store.get('settings', FACTORS_ID, factorsRecordSchema);

  it('fetches the factors before the stocks, so those stocks can use them', async () => {
    pricesSetUp = false;
    await post('watch-add', { ticker: 'NVDA' });
    pricesSetUp = true;
    let fileAsked = 0;
    factorFile = () => {
      fileAsked++;
      // Nothing has been asked of the price source yet: the factors come first.
      expect(prices.asked).toEqual([]);
      return Promise.resolve(FILE);
    };
    expect(await (await post('prices-refresh', {})).json()).toMatchObject({ ok: true, fetched: 1 });
    expect((await savedFactors())?.factors).toEqual(FILE);
    // The market's own return is asked for first, then the stock.
    expect(prices.asked).toEqual(['VOO', 'NVDA']);
    // Pressed again the same day: the file isn't downloaded twice.
    await post('prices-refresh', {});
    expect(fileAsked).toBe(1);
  });

  it('still refreshes prices when the factor file can’t be had', async () => {
    pricesSetUp = false;
    await post('watch-add', { ticker: 'NVDA' });
    pricesSetUp = true;
    factorFile = () => Promise.reject(new Error('source is down'));
    expect(await (await post('prices-refresh', {})).json()).toMatchObject({ ok: true, fetched: 1 });
    expect(await savedFactors()).toBeNull();
  });

  it('leaves the factors alone when no file source is given', async () => {
    await post('prices-refresh', {});
    expect(await savedFactors()).toBeNull();
    expect(prices.asked).toEqual([]);
  });
});

describe('prices-refresh within the hourly allowance', () => {
  it('leaves what doesn’t fit this hour for later, and says how many', async () => {
    pricesSetUp = false;
    await post('watch-add-many', { tickers: ['BNKA', 'NVDA'] });
    pricesSetUp = true;
    // One request left: one stock's daily prices; the other's is refused, so it waits.
    pricePort = await budgetWith(1);
    const res = await post('prices-refresh', {});
    expect(await res.json()).toMatchObject({ fetched: 1, waiting: 1, failed: 0 });
  });

  it('marks a watched ticker the price source doesn’t know', async () => {
    pricesSetUp = false;
    await post('watch-add-many', { tickers: ['ZZZZ'] });
    pricesSetUp = true;
    await post('prices-refresh', {});
    const [watch] = await store.list('watch', watchRecordSchema);
    expect(watch?.data).toMatchObject({ ticker: 'ZZZZ', addedCloseCents: null, notFound: true });
  });
});

describe('quotes kept honest', () => {
  it('keeps a quote fetched moments ago even if nothing uses it yet', async () => {
    await post('lot-save', { lot: lot() });
    const [stored] = await store.list('lot', lotRecordSchema);
    await store.delete('lot', [stored?.id ?? '']);
    // Fetched at NOW: within the grace period, so a refresh doesn't drop it.
    await post('prices-refresh', {});
    expect(await store.get('quote', quoteId('BNKA'), quoteRecordSchema)).not.toBeNull();
  });
});
