import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { quoteSummarySchema } from '../../../src/lib/shares.js';
import { loadKeyring } from '../crypto.js';
import type { ItemRecord } from '../items.js';
import { MemoryBackend } from '../memoryBackend.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { recordBackup } from '../settings.js';
import { RecordStore } from '../store.js';
import { makeDataHandler } from './data.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const secret = randomBytes(32);
const BANK_A = 'bankAAAAAAAAAAAAAAAAAA';
const BANK_B = 'bankBBBBBBBBBBBBBBBBBB';

function item(name: string, overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    plaidItemId: `plaid-item-${name}`,
    accessToken: `access-sandbox-${name}`,
    institutionId: 'ins_1',
    institutionName: name,
    cursor: 'cursor-secret',
    status: 'ok',
    newAccountsAvailable: false,
    linkedAt: NOW.toISOString(),
    lastSyncAt: '2026-11-23T11:00:00.000Z',
    lastErrorCode: null,
    ...overrides,
  };
}

function account(itemId: string, closed = false) {
  return {
    itemId,
    plaid: {
      name: 'Checking',
      officialName: null,
      mask: '0000',
      type: 'depository',
      subtype: 'checking',
      currentCents: 1,
      availableCents: 1,
      limitCents: null,
      currency: 'USD',
    },
    user: { hidden: false },
    closed,
  };
}

let store: RecordStore;
let handler: ReturnType<typeof makeDataHandler>;
let cookie: string;

beforeEach(async () => {
  store = new RecordStore(new MemoryBackend(), ring, () => NOW);
  handler = makeDataHandler({
    config: { sessionSecret: secret, plaidEnv: 'sandbox' },
    store,
    now: () => NOW,
  });
  cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, NOW)}`;
  await store.putMany('item', [
    { id: BANK_B, data: item('Zeta Credit Union', { status: 'login_required', lastSyncAt: null }) },
    { id: BANK_A, data: item('Alpha Bank', { newAccountsAvailable: true }) },
  ]);
  await store.putMany('account', [
    { id: 'acct1AAAAAAAAAAAAAAAAAA', data: account(BANK_A) },
    { id: 'acct2AAAAAAAAAAAAAAAAAA', data: account(BANK_A) },
    { id: 'acct3AAAAAAAAAAAAAAAAAA', data: account(BANK_A, true) },
    { id: 'acct4AAAAAAAAAAAAAAAAAA', data: account(BANK_B) },
  ]);
});

const get = (withCookie = true, query = '') =>
  handler(
    new Request(`https://finance.example.test/api/data${query}`, {
      headers: withCookie ? { cookie } : {},
    }),
  );

describe('GET /api/data', () => {
  it('requires a session', async () => {
    expect((await get(false)).status).toBe(401);
  });

  it('lists banks by name with status and open-account counts', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      sandbox: true,
      banks: [
        {
          id: BANK_A,
          name: 'Alpha Bank',
          status: 'ok',
          lastSyncAt: '2026-11-23T11:00:00.000Z',
          newAccountsAvailable: true,
          accountCount: 2,
        },
        {
          id: BANK_B,
          name: 'Zeta Credit Union',
          status: 'login_required',
          lastSyncAt: null,
          newAccountsAvailable: false,
          accountCount: 1,
        },
      ],
    });
  });

  it('never includes access tokens, cursors or Plaid ids', async () => {
    const text = await (await get()).text();
    expect(text).not.toMatch(/access-sandbox|cursor-secret|plaid-item-/);
  });

  it('returns a hand-typed account with its terms', async () => {
    const manual = {
      updatedAt: '2026-11-01T00:00:00.000Z',
      aprBps: 545,
      minimumCents: 28_000,
      dueDay: 12,
    };
    await store.put('account', {
      id: 'manualLOANAAAAAAAAAAA',
      data: { ...account('manual'), manual },
    });
    const body = (await get().then((r) => r.json())) as {
      accounts: { id: string; manual?: unknown }[];
    };
    expect(body.accounts.find((a) => a.id === 'manualLOANAAAAAAAAAAA')?.manual).toEqual(manual);
    expect(body.accounts.find((a) => a.id === 'acct1AAAAAAAAAAAAAAAAAA')).not.toHaveProperty(
      'manual',
    );
  });

  it('lists the log newest first', async () => {
    const entry = (text: string, date: string) => ({
      type: 'note',
      date,
      text,
      createdAt: '2026-11-01T00:00:00.000Z',
    });
    await store.putMany('log', [
      { id: 'logAAAAAAAAAAAAAAAAAAA', data: entry('Older', '2026-10-02') },
      { id: 'logBBBBBBBBBBBBBBBBBBB', data: entry('Newer', '2026-11-20') },
    ]);
    const body = (await get().then((r) => r.json())) as { log: { data: { text: string } }[] };
    expect(body.log.map((l) => l.data.text)).toEqual(['Newer', 'Older']);
  });

  it('lists reports newest first', async () => {
    const content = {
      kind: 'weekly',
      title: 'Week',
      headline: 'x',
      summary: 'x',
      sections: [],
      steps: [],
      explanations: [],
      questions: [],
      sinceLast: [],
      gaps: [],
    };
    const record = (createdAt: string) => ({
      content,
      period: { from: '2026-11-17', to: '2026-11-23' },
      unverified: [],
      decisions: {},
      createdAt,
    });
    await store.putMany('report', [
      { id: 'reportAAAAAAAAAAAAAAAA', data: record('2026-11-10T00:00:00.000Z') },
      { id: 'reportBBBBBBBBBBBBBBBB', data: record('2026-11-20T00:00:00.000Z') },
    ]);
    const body = (await get().then((r) => r.json())) as {
      reports: { id: string; data: Record<string, unknown> }[];
    };
    expect(body.reports.map((r) => r.id)).toEqual([
      'reportBBBBBBBBBBBBBBBB',
      'reportAAAAAAAAAAAAAAAA',
    ]);
  });

  it('lists plans, oldest first', async () => {
    const plan = (name: string, createdAt: string) => ({
      type: 'income',
      name,
      amountCents: 100_000,
      date: '2027-03-01',
      cadence: 'once',
      status: 'active',
      createdAt,
    });
    await store.putMany('plan', [
      { id: 'planBBBBBBBBBBBBBBBBBB', data: plan('Bonus', '2026-11-20T00:00:00.000Z') },
      { id: 'planAAAAAAAAAAAAAAAAAA', data: plan('Tax refund', '2026-11-01T00:00:00.000Z') },
    ]);
    const body = (await get().then((r) => r.json())) as { plans: { data: { name: string } }[] };
    expect(body.plans.map((p) => p.data.name)).toEqual(['Tax refund', 'Bonus']);
  });

  it('gives the names for the person switcher, or null until they are set', async () => {
    expect(await get().then((r) => r.json())).toMatchObject({ people: null });
    await store.put('settings', {
      id: 'settings',
      data: { sessionEpoch: 0, people: { p1: 'Alex', p2: 'Sam' } },
    });
    expect(await get().then((r) => r.json())).toMatchObject({
      people: { p1: 'Alex', p2: 'Sam' },
    });
  });

  it('gives the monthly saving target, or null until it is set', async () => {
    expect(await get().then((r) => r.json())).toMatchObject({ savingTargetCents: null });
    await store.put('settings', {
      id: 'settings',
      data: { sessionEpoch: 0, savingTargetCents: 300000 },
    });
    expect(await get().then((r) => r.json())).toMatchObject({ savingTargetCents: 300000 });
  });

  it('leaves the joint limits out of Combined until an account is joint', async () => {
    await store.put('settings', {
      id: 'settings',
      data: { sessionEpoch: 0, people: { p1: 'Alex', p2: 'Sam' } },
    });
    await store.putMany('budget', [
      {
        id: 'budget-p1-2026-11',
        data: { month: '2026-11', owner: 'p1', limits: { RENT: 150000 } },
      },
      {
        id: 'budget-p2-2026-11',
        data: { month: '2026-11', owner: 'p2', limits: { RENT: 250000 } },
      },
      // Saved before per-person budgets: the joint one.
      { id: 'budget-2026-11', data: { month: '2026-11', limits: { RENT: 400000 } } },
    ]);
    const combined = async () =>
      (
        (await (await get(true, '?months=2026-11')).json()) as {
          budgets: Record<string, Record<string, number>>;
        }
      ).budgets['2026-11'];
    await store.put('account', {
      id: 'acctRAYAAAAAAAAAAAAAAA',
      data: { ...account(BANK_A), user: { hidden: false, owner: 'p1' } },
    });
    expect(await combined()).toEqual({ RENT: 400000 });
    await store.put('account', {
      id: 'acctJOINTAAAAAAAAAAAAA',
      data: { ...account(BANK_A), user: { hidden: false, owner: 'joint' } },
    });
    expect(await combined()).toEqual({ RENT: 800000 });
  });

  it('says when the last backup was made, or null before the first', async () => {
    expect(await get().then((r) => r.json())).toMatchObject({ lastBackupAt: null });
    await recordBackup(store, new Date('2026-11-01T10:00:00.000Z'));
    expect(await get().then((r) => r.json())).toMatchObject({
      lastBackupAt: '2026-11-01T10:00:00.000Z',
    });
  });

  it('sends lots, the watchlist and quotes, but keeps the SEC company number on the server', async () => {
    await store.put('lot', {
      id: 'lotAAAAAAAAAAAAAAAAAAAA',
      data: {
        ticker: 'BNKA',
        owner: 'p1',
        date: '2026-03-31',
        sharesE4: 79_280,
        costCents: 144_631,
        aspp: true,
        sales: [],
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    });
    await store.put('quote', {
      id: 'quoteAAAAAAAAAAAAAAAAAA',
      data: {
        ticker: 'BNKA',
        name: 'Northwind Bank',
        fetchedAt: '2026-11-01T08:00:00.000Z',
        asOf: '2026-10-30',
        closeCents: 18_493,
        yearLowCents: 15_000,
        yearHighCents: 22_000,
        returnBps: { y1: null, y3: null, y5: null },
        dividend12mCents: 0,
        pe: { now: null, avg5y: null, note: 'not-set-up' },
        cik: 900001,
        sic: 6021,
      },
    });
    const body = (await get().then((r) => r.json())) as {
      lots: unknown[];
      quotes: Record<string, unknown>[];
      sharesSetup: unknown;
      paperRecord: unknown;
    };
    expect(body.lots).toHaveLength(1);
    // No month-end has settled, so there is no paper record yet.
    expect(body.paperRecord).toBeNull();
    expect(body.quotes[0]).toMatchObject({ ticker: 'BNKA', closeCents: 18_493 });
    expect(body.quotes[0]).not.toHaveProperty('cik');
    // The industry code goes to the browser: it sets the sector and marks financial companies.
    expect(body.quotes[0]).toMatchObject({ sic: 6021 });
    expect(body.sharesSetup).toEqual({ prices: false, earnings: false });
  });

  it("sends a quote's design M figures, and every other field the screen reads", async () => {
    const designM = {
      asOf: '2026-11-30',
      cashProfitability: 0.3297,
      cashValue: 0.0612,
      netPayoutYield: 0.041,
      residualMomentum: 0.85,
      momentumMonth: '2026-11',
      momentumEstimatedMonths: 2,
      workings: { close: 212.45, dividends12m: 7.12 },
    };
    await store.put('quote', {
      id: 'quoteBBBBBBBBBBBBBBBBBB',
      data: {
        ticker: 'CVX',
        name: 'Chevron Corp',
        sic: 2911,
        fetchedAt: '2026-12-01T01:58:00.000Z',
        asOf: '2026-11-30',
        closeCents: 21_245,
        yearLowCents: 14_675,
        yearHighCents: 23_552,
        returnBps: { y1: null, y3: null, y5: null },
        dividend12mCents: 712,
        pe: { now: null, avg5y: null, note: 'not-set-up' },
        cik: 93410,
        designM,
        since: { '2026-11-03': { total: 1.031, price: 1.022 }, '2019-01-02': null },
        monthEnd: {
          month: '2026-11',
          asOf: '2026-11-30',
          history: { prior11m: null, vol1y: null, maxDrawdown1y: null },
          fundamentals: {
            asOf: null,
            latestBalance: null,
            earningsYield: null,
            bookToMarket: null,
            fcfYield: null,
            grossProfitability: null,
            assetGrowth: null,
          },
        },
      },
    });
    const body = (await get().then((r) => r.json())) as { quotes: Record<string, unknown>[] };
    const sent = body.quotes.find((q) => q['ticker'] === 'CVX');
    expect(sent?.['designM']).toEqual(designM);
    expect(sent?.['since']).toEqual({
      '2026-11-03': { total: 1.031, price: 1.022 },
      '2019-01-02': null,
    });
    // Every field of a quote is sent, except the ones named here as kept on the server: the
    // month-end figures only feed the snapshot the nightly run saves.
    const kept = ['monthEnd'];
    const expected = Object.keys(quoteSummarySchema.shape).filter((k) => !kept.includes(k));
    expect(Object.keys(sent ?? {}).sort()).toEqual(expected.sort());
  });

  it('sends the month-end snapshots of this month and the 12 before it, oldest first', async () => {
    const snap = (month: string) => ({
      id: `snap${month.replace('-', '')}AAAAAAAAAAAA`,
      data: { month, takenAt: '2026-11-01T08:00:30.000Z', stocks: [] },
      month,
    });
    // Too old to send (13 months before November 2026), the oldest sent, and two more.
    await store.putMany('snapshot', [
      snap('2025-10'),
      snap('2026-10'),
      snap('2025-11'),
      snap('2026-11'),
    ]);
    const body = (await get().then((r) => r.json())) as { snapshots: { month: string }[] };
    expect(body.snapshots.map((s) => s.month)).toEqual(['2025-11', '2026-10', '2026-11']);
  });

  it('is never cached', async () => {
    expect((await get()).headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /api/data months', () => {
  function txn(date: string) {
    return {
      itemId: BANK_A,
      plaid: {
        accountId: 'acct1AAAAAAAAAAAAAAAAAA',
        date,
        authorizedDate: null,
        name: 'x',
        merchant: null,
        cents: -100,
        currency: 'USD',
        pending: false,
        category: 'TRAVEL',
        categoryDetailed: null,
      },
      user: {},
    };
  }

  beforeEach(async () => {
    await store.putMany('txn', [
      { id: 'txnSEPTEMBERAAAAAAAAA', data: txn('2026-09-30'), month: '2026-09' },
      { id: 'txnOCTOBERAAAAAAAAAAA', data: txn('2026-10-15'), month: '2026-10' },
      { id: 'txnNOVEMBERAAAAAAAAAA', data: txn('2026-11-20'), month: '2026-11' },
    ]);
  });

  it('returns this month and last month by default, with categories and rules', async () => {
    const body = (await (await get()).json()) as {
      months: string[];
      transactions: { id: string }[];
      categories: unknown[];
      rules: unknown[];
      budgets: Record<string, unknown>;
    };
    expect(body.months).toEqual(['2026-10', '2026-11']);
    expect(body.transactions.map((t) => t.id).sort()).toEqual([
      'txnNOVEMBERAAAAAAAAAA',
      'txnOCTOBERAAAAAAAAAAA',
    ]);
    expect(body.categories.length).toBeGreaterThan(10);
    expect(body.rules).toEqual([]);
    expect(Object.keys(body.budgets)).toEqual(['2026-10', '2026-11']);
  });

  it('returns exactly the months asked for', async () => {
    const body = (await (await get(true, '?months=2026-09')).json()) as {
      transactions: { id: string }[];
    };
    expect(body.transactions.map((t) => t.id)).toEqual(['txnSEPTEMBERAAAAAAAAA']);
  });

  it('rejects malformed or too many months', async () => {
    expect((await get(true, '?months=2026-13')).status).toBe(422);
    expect((await get(true, '?months=nope')).status).toBe(422);
    const many = Array.from(
      { length: 14 },
      (_, i) => `2025-${String((i % 12) + 1).padStart(2, '0')}`,
    );
    many[12] = '2026-01';
    many[13] = '2026-02';
    expect((await get(true, `?months=${many.join(',')}`)).status).toBe(422);
  });
});
