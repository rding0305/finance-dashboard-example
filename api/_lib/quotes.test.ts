import { describe, expect, it } from 'vitest';
import {
  budgetedPrices,
  PRICE_REQUESTS_PER_HOUR,
  QuoteError,
  quotePortsFromEnv,
  secEarnings,
  tiingoPrices,
  type PricesPort,
} from './quotes.js';
import { MemoryCounters } from './rateLimit.js';

// Built at run time so it doesn't read as a real token to the secret scan.
const KEY = 'x'.repeat(40);

function fakeFetch(reply: (url: string) => { status?: number; body: unknown }) {
  const calls: { url: string; headers: Headers }[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers) });
    const { status = 200, body } = reply(url);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  return Object.assign(fn, { calls });
}

describe('tiingoPrices', () => {
  it('sends the key in a header, never the URL, and reads daily bars oldest first', async () => {
    const fetcher = fakeFetch(() => ({
      body: [
        {
          date: '2026-11-27T00:00:00.000Z',
          close: 184.93,
          adjClose: 184.93,
          divCash: 0,
          splitFactor: 1,
          open: 1,
        },
        {
          date: '2026-11-26T00:00:00.000Z',
          close: 182.52,
          adjClose: 182.52,
          divCash: 0.6,
          splitFactor: 1,
        },
      ],
    }));
    const bars = await tiingoPrices(KEY, fetcher).daily('BRK.B', '2021-11-18');
    const [call] = fetcher.calls;
    expect(call?.url).toBe('https://api.tiingo.com/tiingo/daily/brk-b/prices?startDate=2021-11-18');
    expect(call?.url).not.toContain(KEY);
    expect(call?.headers.get('authorization')).toBe(`Token ${KEY}`);
    expect(bars).toEqual([
      { date: '2026-11-26', close: 182.52, adjClose: 182.52, divCash: 0.6, splitFactor: 1 },
      { date: '2026-11-27', close: 184.93, adjClose: 184.93, divCash: 0, splitFactor: 1 },
    ]);
  });

  it('marks an unknown ticker, and other failures apart', async () => {
    const missing = tiingoPrices(
      KEY,
      fakeFetch(() => ({ status: 404, body: { detail: 'Not found' } })),
    );
    await expect(missing.daily('ZZZZ', '2021-01-01')).rejects.toMatchObject({
      unknownTicker: true,
    });
    const down = tiingoPrices(
      KEY,
      fakeFetch(() => ({ status: 503, body: {} })),
    );
    const error = await down.daily('BNKA', '2021-01-01').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuoteError);
    expect(error).toMatchObject({ unknownTicker: false });
  });

  it('treats Tiingo’s own rate-limit answer as the hourly allowance being used up', async () => {
    const limited = tiingoPrices(
      KEY,
      fakeFetch(() => ({ status: 429, body: {} })),
    );
    await expect(limited.daily('BNKA', '2021-01-01')).rejects.toMatchObject({
      overBudget: true,
      unknownTicker: false,
    });
  });
});

describe('budgetedPrices', () => {
  it('lets the hourly allowance through, then refuses until the hour is up', async () => {
    let sent = 0;
    const port: PricesPort = {
      daily: () => {
        sent++;
        return Promise.resolve([]);
      },
      name: () => {
        sent++;
        return Promise.resolve(null);
      },
    };
    let now = new Date('2026-11-28T15:00:00Z');
    const budgeted = budgetedPrices(port, new MemoryCounters(), () => now);
    for (let i = 0; i < PRICE_REQUESTS_PER_HOUR; i++) {
      await (i % 2 === 0 ? budgeted.daily('BNKA', '2021-01-01') : budgeted.name('BNKA'));
    }
    await expect(budgeted.name('BNKA')).rejects.toMatchObject({ overBudget: true });
    expect(sent).toBe(PRICE_REQUESTS_PER_HOUR);
    now = new Date('2026-11-28T16:00:01Z');
    await budgeted.daily('BNKA', '2021-01-01');
    expect(sent).toBe(PRICE_REQUESTS_PER_HOUR + 1);
  });
});

describe('secEarnings', () => {
  it('names itself, finds the company number and reads EPS and the filing tags in one request', async () => {
    const fetcher = fakeFetch((url) =>
      url.includes('company_tickers')
        ? { body: { '0': { cik_str: 900001, ticker: 'BNKA', title: 'NORTHWIND FINANCIAL CORP' } } }
        : {
            body: {
              cik: 900001,
              facts: {
                dei: {
                  EntityCommonStockSharesOutstanding: {
                    units: {
                      shares: [
                        { end: '2026-10-25', val: 380e6, filed: '2026-10-30', form: '10-Q' },
                      ],
                    },
                  },
                },
                'us-gaap': {
                  EarningsPerShareDiluted: {
                    units: {
                      'USD/shares': [
                        {
                          start: '2026-07-01',
                          end: '2026-09-30',
                          val: 4.83,
                          filed: '2026-10-30',
                          form: '10-Q',
                        },
                        // An instant fact without a start is skipped for EPS.
                        { end: '2026-09-30', val: 1, filed: '2026-10-30' },
                      ],
                    },
                  },
                  Assets: {
                    units: {
                      USD: [{ end: '2026-09-30', val: 480e9, filed: '2026-10-30', form: '10-Q' }],
                    },
                  },
                  // Malformed: left out rather than failing the whole company.
                  GrossProfit: { units: { USD: [{ end: 'soon', val: 'lots' }] } },
                  // Design M reads these too (src/lib/designM.ts).
                  OperatingIncomeLoss: {
                    units: {
                      USD: [
                        {
                          start: '2026-01-01',
                          end: '2026-09-30',
                          val: 9e9,
                          filed: '2026-10-30',
                          form: '10-Q',
                        },
                      ],
                    },
                  },
                  // Not a tag the ratios read, and an entry of an unexpected shape.
                  Goodwill: {
                    units: { USD: [{ end: '2026-09-30', val: 1, filed: '2026-10-30' }] },
                  },
                  CommonStockSharesOutstanding: 'not an object',
                },
              },
            },
          },
    );
    const sec = secEarnings('someone@example.com', fetcher);
    expect(await sec.cik('bnka'.toUpperCase())).toBe(900001);
    expect(await sec.cik('NVDA')).toBeNull();
    expect(await sec.filings(900001)).toEqual({
      eps: [{ start: '2026-07-01', end: '2026-09-30', val: 4.83, filed: '2026-10-30' }],
      facts: {
        'dei:EntityCommonStockSharesOutstanding': [
          { end: '2026-10-25', val: 380e6, filed: '2026-10-30', form: '10-Q' },
        ],
        Assets: [{ end: '2026-09-30', val: 480e9, filed: '2026-10-30', form: '10-Q' }],
        OperatingIncomeLoss: [
          { start: '2026-01-01', end: '2026-09-30', val: 9e9, filed: '2026-10-30', form: '10-Q' },
        ],
      },
    });
    const factsCall = fetcher.calls.find((c) => c.url.includes('companyfacts'));
    expect(factsCall?.url).toBe('https://data.sec.gov/api/xbrl/companyfacts/CIK0000900001.json');
    expect(factsCall?.headers.get('user-agent')).toBe('Household finance app someone@example.com');
    expect(fetcher.calls.filter((c) => c.url.includes('data.sec.gov'))).toHaveLength(1);
  });

  it('falls back to the EPS tag with the most recent period, from 10-Ks and 10-Qs only', async () => {
    const eps = (end: string, val: number, form = '10-Q') => ({
      start: `${end.slice(0, 4)}-07-01`,
      end,
      val,
      filed: end,
      form,
    });
    const sec = secEarnings(
      'someone@example.com',
      fakeFetch(() => ({
        body: {
          facts: {
            'us-gaap': {
              EarningsPerShareDiluted: { units: { 'USD/shares': [eps('2011-09-30', 1)] } },
              EarningsPerShareBasicAndDiluted: {
                units: { 'USD/shares': [eps('2026-09-30', 2), eps('2026-09-30', 9, '8-K')] },
              },
              EarningsPerShareBasic: { units: { 'USD/shares': [eps('2025-09-30', 3)] } },
            },
          },
        },
      })),
    );
    expect((await sec.filings(1))?.eps).toEqual([
      { start: '2026-07-01', end: '2026-09-30', val: 2, filed: '2026-09-30' },
    ]);
  });

  it('reads the industry code from the submissions file', async () => {
    const fetcher = fakeFetch((url) =>
      url.endsWith('CIK0000900001.json')
        ? { body: { sic: '6021', name: 'NORTHWIND FINANCIAL CORP' } }
        : url.endsWith('CIK0000000002.json')
          ? { body: { sic: '' } }
          : { status: 404, body: {} },
    );
    const sec = secEarnings('someone@example.com', fetcher);
    expect(await sec.sic(900001)).toBe(6021);
    expect(fetcher.calls[0]?.url).toBe('https://data.sec.gov/submissions/CIK0000900001.json');
    expect(await sec.sic(2)).toBeNull();
    expect(await sec.sic(3)).toBeNull();
  });

  it('has no filings for a company the SEC doesn’t know', async () => {
    const sec = secEarnings(
      'someone@example.com',
      fakeFetch(() => ({ status: 404, body: {} })),
    );
    expect(await sec.filings(1)).toBeNull();
  });
});

describe('quotePortsFromEnv', () => {
  it('sets up only what has a well-formed value', () => {
    expect(quotePortsFromEnv({})).toEqual({ prices: null, earnings: null });
    const both = quotePortsFromEnv({ TIINGO_API_KEY: KEY, SEC_CONTACT_EMAIL: 'a@b.co' });
    expect(both.prices).not.toBeNull();
    expect(both.earnings).not.toBeNull();
    expect(quotePortsFromEnv({ TIINGO_API_KEY: 'short', SEC_CONTACT_EMAIL: 'nope' })).toEqual({
      prices: null,
      earnings: null,
    });
  });
});

describe('fetchQuote', () => {
  it('says the SEC was unreachable rather than that the company has no filings', async () => {
    const { RecordStore } = await import('./store.js');
    const { MemoryBackend } = await import('./memoryBackend.js');
    const { loadKeyring } = await import('./crypto.js');
    const { randomBytes } = await import('node:crypto');
    const { fetchQuote } = await import('./quotes.js');
    const ring = loadKeyring({
      DATA_KEY_V1: randomBytes(32).toString('base64'),
      ID_HMAC_KEY: randomBytes(32).toString('base64'),
    });
    const now = new Date('2026-11-28T08:00:00Z');
    const store = new RecordStore(new MemoryBackend(), ring, () => now);
    const deps = {
      store,
      now: () => now,
      quoteId: () => 'quoteAAAAAAAAAAAAAAAAAA',
      prices: {
        daily: () =>
          Promise.resolve([
            { date: '2026-11-27', close: 140, adjClose: 140, divCash: 0, splitFactor: 1 },
          ]),
        name: () => Promise.resolve('NVIDIA Corp'),
      },
      earnings: {
        cik: () => Promise.reject(new QuoteError('SEC answered 503')),
        filings: () => Promise.resolve(null),
        sic: () => Promise.resolve(null),
      },
    };
    const first = await fetchQuote(deps, 'NVDA', null);
    expect(first.pe).toEqual({ now: null, avg5y: null, note: 'unavailable' });
    // With an earlier quote, its figures stay.
    const earlier = { ...first, pe: { now: 4520, avg5y: 6010, note: null } };
    expect((await fetchQuote(deps, 'NVDA', earlier)).pe).toEqual(earlier.pe);
  });
});

describe('refreshQuotes', () => {
  it('fetches the oldest quotes first, so a full list gets its turn across refreshes', async () => {
    const { RecordStore } = await import('./store.js');
    const { MemoryBackend } = await import('./memoryBackend.js');
    const { loadKeyring } = await import('./crypto.js');
    const { randomBytes } = await import('node:crypto');
    const { refreshQuotes } = await import('./quotes.js');
    const ring = loadKeyring({
      DATA_KEY_V1: randomBytes(32).toString('base64'),
      ID_HMAC_KEY: randomBytes(32).toString('base64'),
    });
    let now = new Date('2026-11-28T08:00:00Z');
    const store = new RecordStore(new MemoryBackend(), ring, () => now);
    const fetched: string[] = [];
    let allowed = 2;
    const deps = {
      store,
      now: () => now,
      quoteId: (t: string) => `quote${t.padEnd(18, 'A')}`,
      prices: {
        daily: (ticker: string) => {
          if (allowed-- <= 0) return Promise.reject(new QuoteError('budget', false, true));
          fetched.push(ticker);
          return Promise.resolve([
            { date: '2026-11-27', close: 10, adjClose: 10, divCash: 0, splitFactor: 1 },
          ]);
        },
        name: () => Promise.resolve(null),
      },
      earnings: null,
    };
    // First refresh: room for two of four; the other two wait.
    const first = await refreshQuotes(deps, ['AAA', 'BBB', 'CCC', 'DDD'], 0);
    expect(first).toMatchObject({ fetched: 2, waiting: 2 });
    const firstTwo = [...fetched];
    // A day later everything is stale, but the two never fetched go first.
    now = new Date('2026-11-29T08:00:00Z');
    allowed = 2;
    fetched.length = 0;
    await refreshQuotes(deps, ['AAA', 'BBB', 'CCC', 'DDD'], 60_000);
    expect(fetched.sort()).toEqual(
      ['AAA', 'BBB', 'CCC', 'DDD'].filter((t) => !firstTwo.includes(t)).sort(),
    );
    // What you hold goes first even when it's the freshest.
    now = new Date('2026-11-30T08:00:00Z');
    allowed = 1;
    fetched.length = 0;
    // CCC was fetched on the second day, so it's among the freshest.
    expect(firstTwo).not.toContain('CCC');
    await refreshQuotes(deps, ['AAA', 'BBB', 'CCC', 'DDD'], 60_000, undefined, new Set(['CCC']));
    expect(fetched).toEqual(['CCC']);
  });
});

describe('refreshQuotes: names last, filings for the rest', () => {
  async function setUp(allowed: number) {
    const { RecordStore } = await import('./store.js');
    const { MemoryBackend } = await import('./memoryBackend.js');
    const { loadKeyring } = await import('./crypto.js');
    const { randomBytes } = await import('node:crypto');
    const ring = loadKeyring({
      DATA_KEY_V1: randomBytes(32).toString('base64'),
      ID_HMAC_KEY: randomBytes(32).toString('base64'),
    });
    const now = new Date('2026-11-28T08:00:00Z');
    const store = new RecordStore(new MemoryBackend(), ring, () => now);
    const calls: string[] = [];
    let left = allowed;
    const take = (what: string) => {
      if (left-- <= 0) throw new QuoteError('budget', false, true);
      calls.push(what);
    };
    const deps = {
      store,
      now: () => now,
      quoteId: (t: string) => `quote${t.padEnd(18, 'A')}`,
      prices: {
        daily: (ticker: string) => {
          take(`daily:${ticker}`);
          return Promise.resolve([
            { date: '2026-11-27', close: 10, adjClose: 10, divCash: 0, splitFactor: 1 },
          ]);
        },
        name: (ticker: string) => {
          take(`name:${ticker}`);
          return Promise.resolve(`${ticker} Inc`);
        },
      },
      earnings: {
        cik: () => Promise.resolve(1),
        sic: () => Promise.resolve(3674),
        filings: () =>
          Promise.resolve({
            eps: [],
            facts: {
              'dei:EntityCommonStockSharesOutstanding': [
                { end: '2026-10-20', val: 100, filed: '2026-10-30', form: '10-Q' },
              ],
              StockholdersEquity: [
                { end: '2026-09-30', val: 400, filed: '2026-10-30', form: '10-Q' },
              ],
            },
          }),
      },
    };
    return { deps, calls, store };
  }

  it('fetches every price before any name, and names with what the allowance has left', async () => {
    const { refreshQuotes } = await import('./quotes.js');
    const { deps, calls } = await setUp(3);
    const tally = await refreshQuotes(deps, ['AAA', 'BBB'], 0);
    expect(tally).toMatchObject({ fetched: 2, waiting: 0, named: 1 });
    expect(calls.slice(0, 2).every((c) => c.startsWith('daily:'))).toBe(true);
    expect(calls[2]?.startsWith('name:')).toBe(true);
  });

  it('updates filing figures from the last price for stocks left waiting, keeping their turn', async () => {
    const { refreshQuotes, quoteRecordSchema } = await import('./quotes.js');
    const { deps, store } = await setUp(1);
    const old = (ticker: string, fetchedAt: string) =>
      quoteRecordSchema.parse({
        ticker,
        name: `${ticker} Inc`,
        fetchedAt,
        asOf: '2026-11-20',
        closeCents: 2000,
        yearLowCents: 1000,
        yearHighCents: 3000,
        returnBps: { y1: null, y3: null, y5: null },
        dividend12mCents: 0,
        pe: { now: null, avg5y: null, note: null },
        cik: 1,
      });
    await store.putMany('quote', [
      { id: deps.quoteId('AAA'), data: old('AAA', '2026-11-20T08:00:00.000Z') },
      { id: deps.quoteId('BBB'), data: old('BBB', '2026-11-21T08:00:00.000Z') },
      { id: deps.quoteId('CCC'), data: old('CCC', '2026-11-22T08:00:00.000Z') },
    ]);
    const tally = await refreshQuotes(deps, ['AAA', 'BBB', 'CCC'], 60_000);
    expect(tally).toMatchObject({ fetched: 1, waiting: 2, named: 0, filings: 2 });
    const quotes = new Map(
      (await store.list('quote', quoteRecordSchema)).map((q) => [q.data.ticker, q.data]),
    );
    // BBB and CCC waited for prices but got filing figures: equity 400 / (100 shares × $20) = 0.2.
    for (const t of ['BBB', 'CCC']) {
      expect(quotes.get(t)?.fundamentals.bookToMarket).toBe(2000);
      expect(quotes.get(t)?.closeCents).toBe(2000);
    }
    // Their fetch times are unchanged, so they still go first for prices next time.
    expect(quotes.get('BBB')?.fetchedAt).toBe('2026-11-21T08:00:00.000Z');
  });

  it('leaves everything for next time once its time is up', async () => {
    const { refreshQuotes } = await import('./quotes.js');
    const { deps, calls } = await setUp(10);
    const tally = await refreshQuotes(deps, ['AAA', 'BBB'], 0, undefined, new Set(), 0);
    expect(tally).toMatchObject({ fetched: 0, waiting: 2, named: 0, filings: 0 });
    expect(calls).toEqual([]);
  });
});

describe('the SEC company number over time', () => {
  async function setUp(nowIso: string) {
    const { RecordStore } = await import('./store.js');
    const { MemoryBackend } = await import('./memoryBackend.js');
    const { loadKeyring } = await import('./crypto.js');
    const { randomBytes } = await import('node:crypto');
    const ring = loadKeyring({
      DATA_KEY_V1: randomBytes(32).toString('base64'),
      ID_HMAC_KEY: randomBytes(32).toString('base64'),
    });
    const clock = { now: new Date(nowIso) };
    const store = new RecordStore(new MemoryBackend(), ring, () => clock.now);
    const asked = { cik: 0, filings: [] as number[] };
    const sec = {
      number: 100 as number | null,
      facts: new Map<number, { end: string; filed: string; val: number }[]>(),
    };
    const deps = {
      store,
      now: () => clock.now,
      quoteId: () => 'quoteAAAAAAAAAAAAAAAAAA',
      prices: {
        // The latest close is the day before the run.
        daily: () =>
          Promise.resolve([
            {
              date: new Date(clock.now.getTime() - 86_400_000).toISOString().slice(0, 10),
              close: 140,
              adjClose: 140,
              divCash: 0,
              splitFactor: 1,
            },
          ]),
        name: () => Promise.resolve('Example Corp'),
      },
      earnings: {
        cik: () => {
          asked.cik++;
          return Promise.resolve(sec.number);
        },
        filings: (cik: number) => {
          asked.filings.push(cik);
          const assets = sec.facts.get(cik);
          return Promise.resolve(
            assets
              ? { eps: [], facts: { Assets: assets.map((f) => ({ ...f, form: '10-Q' })) } }
              : null,
          );
        },
        sic: () => Promise.resolve(2911),
      },
    };
    return { deps, clock, asked, sec };
  }

  it('is reused while filings keep arriving, and looked up again once they stop', async () => {
    const { fetchQuote, cikNeedsLookup } = await import('./quotes.js');
    const { deps, clock, asked, sec } = await setUp('2026-11-28T08:00:00Z');
    sec.facts.set(100, [{ end: '2026-09-30', filed: '2026-11-02', val: 1000 }]);
    const first = await fetchQuote(deps, 'EXM', null);
    expect(first).toMatchObject({ cik: 100, cikCheckedAt: '2026-11-28T08:00:00.000Z' });
    expect(first.fundamentals.latestBalance).toBe('2026-09-30');

    // A week on, with recent filings: no second lookup.
    clock.now = new Date('2026-12-05T08:00:00Z');
    expect(cikNeedsLookup(first, clock.now)).toBe(false);
    const second = await fetchQuote(deps, 'EXM', first);
    expect(asked.cik).toBe(1);
    expect(second.cikCheckedAt).toBe(first.cikCheckedAt);

    // Ten months on the old number has gone quiet: the company re-registered as number 200.
    clock.now = new Date('2027-09-20T08:00:00Z');
    sec.number = 200;
    sec.facts.set(200, [{ end: '2027-06-30', filed: '2027-08-03', val: 1500 }]);
    expect(cikNeedsLookup(second, clock.now)).toBe(true);
    const third = await fetchQuote(deps, 'EXM', second);
    expect(third).toMatchObject({ cik: 200, cikCheckedAt: '2027-09-20T08:00:00.000Z' });
    expect(third.fundamentals.latestBalance).toBe('2027-06-30');
    expect(asked.cik).toBe(2);
  });

  it('tries again for a ticker the SEC list did not know, but only about once a month', async () => {
    const { fetchQuote } = await import('./quotes.js');
    const { deps, clock, asked, sec } = await setUp('2026-11-28T08:00:00Z');
    sec.number = null;
    const first = await fetchQuote(deps, 'NEWCO', null);
    expect(first.cik).toBeNull();
    clock.now = new Date('2026-12-05T08:00:00Z');
    const second = await fetchQuote(deps, 'NEWCO', first);
    expect(asked.cik).toBe(1);
    clock.now = new Date('2027-01-05T08:00:00Z');
    sec.number = 300;
    sec.facts.set(300, [{ end: '2026-09-30', filed: '2026-11-02', val: 10 }]);
    expect((await fetchQuote(deps, 'NEWCO', second)).cik).toBe(300);
    expect(asked.cik).toBe(2);
  });

  it('keeps the number it has when a later lookup finds nothing', async () => {
    const { fetchQuote } = await import('./quotes.js');
    const { deps, clock, sec } = await setUp('2026-11-28T08:00:00Z');
    sec.facts.set(100, [{ end: '2025-12-31', filed: '2026-02-20', val: 1000 }]);
    const first = await fetchQuote(deps, 'EXM', null);
    clock.now = new Date('2027-01-15T08:00:00Z');
    sec.number = null;
    expect((await fetchQuote(deps, 'EXM', first)).cik).toBe(100);
  });

  it("joins the filings under a ticker's earlier number", async () => {
    const { fetchQuote, updateFilings } = await import('./quotes.js');
    const { deps, asked, sec } = await setUp('2026-11-28T08:00:00Z');
    // XOM: the new registrant (number 2115436 here) has reported one quarter; the year-ago
    // balance sheet is under Exxon Mobil Corp's number, 34088.
    sec.number = 2115436;
    sec.facts.set(2115436, [{ end: '2026-09-30', filed: '2026-11-02', val: 1100 }]);
    sec.facts.set(34088, [
      { end: '2025-09-30', filed: '2025-11-03', val: 1000 },
      // Filed by the old registrant after the handover: not the listed company's any more.
      { end: '2026-09-30', filed: '2026-11-10', val: 5 },
    ]);
    const q = await fetchQuote(deps, 'XOM', null);
    expect(asked.filings).toEqual([2115436, 34088]);
    expect(q.fundamentals.assetGrowth).toBe(1000); // 1100 / 1000 - 1, in hundredths of a percent
    // The filings-only update (a stock waiting for its prices) joins them too.
    asked.filings.length = 0;
    expect((await updateFilings(deps, q)).fundamentals.assetGrowth).toBe(1000);
    expect(asked.filings).toEqual([2115436, 34088]);
    // A ticker with no earlier number asks once.
    asked.filings.length = 0;
    sec.number = 7;
    await fetchQuote(deps, 'EXM', null);
    expect(asked.filings).toEqual([7]);
  });
});

describe('secEarnings: the ticker list', () => {
  it('is fetched once for a run of lookups', async () => {
    let calls = 0;
    const sec = secEarnings(
      'someone@example.com',
      fakeFetch(() => {
        calls++;
        return {
          status: 200,
          body: { 0: { cik_str: 900001, ticker: 'BNKA' }, 1: { cik_str: 5, ticker: 'ABC' } },
        };
      }),
    );
    expect(await sec.cik('BNKA')).toBe(900001);
    expect(await sec.cik('ABC')).toBe(5);
    expect(await sec.cik('NOPE')).toBeNull();
    expect(calls).toBe(1);
  });

  it("doesn't remember a failed fetch", async () => {
    let calls = 0;
    const sec = secEarnings(
      'someone@example.com',
      fakeFetch(() => {
        calls++;
        return calls === 1
          ? { status: 503, body: {} }
          : { status: 200, body: { 0: { cik_str: 900001, ticker: 'BNKA' } } };
      }),
    );
    await expect(sec.cik('BNKA')).rejects.toThrow('SEC answered 503');
    expect(await sec.cik('BNKA')).toBe(900001);
  });
});

describe('lot days on a quote, for the live record', () => {
  async function setUp() {
    const { RecordStore } = await import('./store.js');
    const { MemoryBackend } = await import('./memoryBackend.js');
    const { loadKeyring } = await import('./crypto.js');
    const { randomBytes } = await import('node:crypto');
    const ring = loadKeyring({
      DATA_KEY_V1: randomBytes(32).toString('base64'),
      ID_HMAC_KEY: randomBytes(32).toString('base64'),
    });
    const clock = { now: new Date('2026-11-28T08:00:00Z') };
    const store = new RecordStore(new MemoryBackend(), ring, () => clock.now);
    const fetched: string[] = [];
    const deps = {
      store,
      now: () => clock.now,
      quoteId: (t: string) => `quote${t.padEnd(18, 'A')}`,
      prices: {
        daily: (ticker: string) => {
          fetched.push(ticker);
          // Up 10% since November 2, with a bar each trading day that matters here.
          return Promise.resolve(
            ['2026-11-02', '2026-11-20', '2026-11-27'].map((date, i) => ({
              date,
              close: 100 + i * 5,
              adjClose: 100 + i * 5,
              divCash: 0,
              splitFactor: 1,
            })),
          );
        },
        name: () => Promise.resolve(null),
      },
      earnings: null,
    };
    const lotId = (id: string) => `lot${id.padEnd(19, 'A')}`;
    const lot = (id: string, ticker: string, date: string, sales: { date: string }[] = []) =>
      store.put('lot', {
        id: lotId(id),
        data: {
          ticker,
          owner: 'p1',
          date,
          sharesE4: 100_000,
          costCents: 100_000,
          aspp: false,
          sales: sales.map((s) => ({ ...s, sharesE4: 10_000, proceedsCents: 11_000 })),
          createdAt: '2026-11-02T00:00:00.000Z',
        },
      });
    const quote = async (ticker: string) => {
      const { quoteRecordSchema } = await import('./quotes.js');
      return store.get('quote', deps.quoteId(ticker), quoteRecordSchema);
    };
    return { deps, store, fetched, clock, lot, lotId, quote };
  }

  it("lists a stock's own lot days, and every lot's for the benchmark", async () => {
    const { lotDays } = await import('./quotes.js');
    const lot = (ticker: string, date: string, sold: string[] = []) => ({
      ticker,
      owner: 'p1' as const,
      date,
      sharesE4: 100_000,
      costCents: 100_000,
      aspp: false,
      sales: sold.map((d) => ({ date: d, sharesE4: 10_000, proceedsCents: 11_000 })),
      createdAt: '2026-11-02T00:00:00.000Z',
    });
    const days = lotDays([
      lot('AAA', '2026-11-20', ['2026-11-27']),
      lot('AAA', '2026-11-02'),
      lot('BBB', '2026-11-20'),
    ]);
    expect(days('AAA')).toEqual(['2026-11-02', '2026-11-20', '2026-11-27']);
    expect(days('BBB')).toEqual(['2026-11-20']);
    expect(days('VOO')).toEqual(['2026-11-02', '2026-11-20', '2026-11-27']);
    expect(days('CCC')).toEqual([]);
  });

  it('keeps the benchmark up to date once a lot exists, with every lot day marked', async () => {
    const { refreshShares } = await import('./quotes.js');
    const { deps, fetched, lot, quote } = await setUp();
    // Nothing held or watched: the benchmark isn't fetched for its own sake.
    await refreshShares(deps, 0);
    expect(fetched).toEqual([]);

    await lot('one', 'AAA', '2026-11-02', [{ date: '2026-11-20' }]);
    await refreshShares(deps, 0);
    expect(fetched.sort()).toEqual(['AAA', 'VOO']);
    const marks = {
      '2026-11-02': { total: 1.1, price: 1.1 },
      '2026-11-20': { total: 1.047619, price: 1.047619 },
    };
    expect((await quote('AAA'))?.since).toEqual(marks);
    expect((await quote('VOO'))?.since).toEqual(marks);
  });

  it('fetches again for a lot recorded since, however fresh the price', async () => {
    const { refreshShares, fetchQuote } = await import('./quotes.js');
    const { deps, fetched, lot, quote, clock } = await setUp();
    await lot('one', 'AAA', '2026-11-02');
    await refreshShares(deps, 0);
    fetched.length = 0;

    // A minute later nothing is stale, so nothing is fetched.
    clock.now = new Date('2026-11-28T08:01:00Z');
    expect(await refreshShares(deps, 3_600_000)).toMatchObject({ fetched: 0, skipped: 2 });

    // A second stock is bought on a day the prices already reach: its own quote is new, and
    // the benchmark's is fetched again for that day.
    await lot('two', 'BBB', '2026-11-20');
    expect(await refreshShares(deps, 3_600_000)).toMatchObject({ fetched: 2, skipped: 1 });
    expect(fetched.sort()).toEqual(['BBB', 'VOO']);
    expect(Object.keys((await quote('VOO'))?.since ?? {})).toEqual(['2026-11-02', '2026-11-20']);

    // A lot dated after the latest close waits for that close: no extra fetch for it.
    fetched.length = 0;
    await lot('three', 'AAA', '2026-11-28');
    expect(await refreshShares(deps, 3_600_000)).toMatchObject({ fetched: 0 });

    // Looked up outside a refresh (a lot being added), a quote still gets its lot days.
    const direct = await fetchQuote(deps, 'AAA', null);
    expect(Object.keys(direct.since ?? {})).toEqual(['2026-11-02']);
  });

  it('keeps the benchmark quote while any lot is recorded', async () => {
    const { dropQuoteIfUnused, refreshShares } = await import('./quotes.js');
    const { deps, lot, lotId, quote, store } = await setUp();
    await lot('one', 'AAA', '2026-11-02');
    await refreshShares(deps, 0);
    await dropQuoteIfUnused(deps, 'VOO');
    expect(await quote('VOO')).not.toBeNull();
    await store.delete('lot', [lotId('one')]);
    await dropQuoteIfUnused(deps, 'VOO');
    expect(await quote('VOO')).toBeNull();
  });
});
