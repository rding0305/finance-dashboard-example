import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadKeyring } from '../crypto.js';
import { itemRecordSchema, type ItemRecord } from '../items.js';
import { MemoryLocks } from '../locks.js';
import { MemoryBackend } from '../memoryBackend.js';
import type { PlaidPort } from '../plaid.js';
import { MemoryCounters } from '../rateLimit.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { RecordStore } from '../store.js';
import type { SyncDeps } from '../sync.js';
import { makeCronSyncHandler, makeRefreshHandler } from './syncRoutes.js';

const ORIGIN = 'https://finance.example.test';
const CRON_SECRET = randomBytes(32).toString('base64');
let now = new Date('2026-11-23T08:00:00Z');
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const sessionSecret = randomBytes(32);

let store: RecordStore;
let failingToken: string;
let synced: string[];
let deps: SyncDeps;

function item(token: string): ItemRecord {
  return {
    plaidItemId: `p-${token}`,
    accessToken: token,
    institutionId: null,
    institutionName: 'Bank',
    cursor: null,
    status: 'ok',
    newAccountsAvailable: false,
    linkedAt: now.toISOString(),
    lastSyncAt: null,
    lastErrorCode: null,
  };
}

beforeEach(async () => {
  now = new Date('2026-11-23T08:00:00Z');
  store = new RecordStore(new MemoryBackend(), ring, () => now);
  synced = [];
  failingToken = 'access-b';
  const plaid: Partial<PlaidPort> = {
    syncTransactions: (token) => {
      if (token === failingToken) return Promise.reject(new Error('bank exploded'));
      synced.push(token);
      return Promise.resolve({
        added: [],
        modified: [],
        removed: [],
        nextCursor: 'c',
        hasMore: false,
      });
    },
    getAccounts: () => Promise.resolve([]),
  };
  deps = { store, plaid: plaid as PlaidPort, locks: new MemoryLocks(), ring, now: () => now };
  await store.putMany('item', [
    { id: 'item-a', data: item('access-a') },
    { id: 'item-b', data: item('access-b') },
    { id: 'item-c', data: item('access-c') },
  ]);
});

describe('cron sync', () => {
  const cron = () => makeCronSyncHandler({ cronSecret: CRON_SECRET, sync: () => deps });
  const call = (auth?: string) =>
    cron()(
      new Request(
        `${ORIGIN}/api/cron-sync`,
        auth === undefined ? {} : { headers: { authorization: auth } },
      ),
    );

  it('refuses a missing or wrong secret without syncing', async () => {
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${CRON_SECRET}x`)).status).toBe(401);
    expect((await call(CRON_SECRET)).status).toBe(401);
    expect(synced).toEqual([]);
  });

  it('syncs every bank; one failing bank does not stop the others', async () => {
    const res = await call(`Bearer ${CRON_SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, synced: 2, error: 1 });
    expect(synced.sort()).toEqual(['access-a', 'access-c']);
  });

  it('running twice in a row changes nothing the second time', async () => {
    failingToken = 'none';
    await call(`Bearer ${CRON_SECRET}`);
    const first = await store.list('item', itemRecordSchema);
    await call(`Bearer ${CRON_SECRET}`);
    const second = await store.list('item', itemRecordSchema);
    expect(second.map((i) => i.data.cursor)).toEqual(first.map((i) => i.data.cursor));
  });

  it('refuses to start with a short secret', () => {
    expect(() => makeCronSyncHandler({ cronSecret: 'short', sync: () => deps })).toThrow(
      /CRON_SECRET/,
    );
  });

  it('saves the month-end snapshot after the prices, even when the prices fail', async () => {
    const order: string[] = [];
    const handler = makeCronSyncHandler({
      cronSecret: CRON_SECRET,
      sync: () => deps,
      prices: () => {
        order.push('prices');
        return Promise.reject(new Error('Tiingo down'));
      },
      snapshot: () => {
        order.push('snapshot');
        return Promise.resolve({ stocks: 3 });
      },
    });
    const res = await handler(
      new Request(`${ORIGIN}/api/cron-sync`, {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );
    expect(res.status).toBe(200);
    expect(order).toEqual(['prices', 'snapshot']);
  });

  it('a failed snapshot fails nothing else', async () => {
    const handler = makeCronSyncHandler({
      cronSecret: CRON_SECRET,
      sync: () => deps,
      snapshot: () => Promise.reject(new Error('store down')),
    });
    const res = await handler(
      new Request(`${ORIGIN}/api/cron-sync`, {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, synced: 2 });
  });
});

describe('refresh', () => {
  let refresh: ReturnType<typeof makeRefreshHandler>;
  let cookie: string;

  beforeEach(async () => {
    refresh = makeRefreshHandler({
      config: { sessionSecret, allowedOrigins: [ORIGIN] },
      store,
      now: () => now,
      sync: () => deps,
      counters: new MemoryCounters(),
    });
    cookie = `${SESSION_COOKIE}=${await createSessionToken(sessionSecret, 0, now)}`;
  });

  const post = (headers: Record<string, string> = { origin: ORIGIN }) =>
    new Request(`${ORIGIN}/api/sync`, { method: 'POST', headers: { cookie, ...headers } });

  it('needs a session and our origin', async () => {
    expect((await refresh(post({ origin: 'https://evil.example' }))).status).toBe(403);
    const noCookie = new Request(`${ORIGIN}/api/sync`, {
      method: 'POST',
      headers: { origin: ORIGIN },
    });
    expect((await refresh(noCookie)).status).toBe(401);
  });

  it('answers 401, not 500, to a caller without a session even if Plaid is misconfigured', async () => {
    const broken = makeRefreshHandler({
      config: { sessionSecret, allowedOrigins: [ORIGIN] },
      store,
      now: () => now,
      sync: () => {
        throw new Error('PLAID_SECRET missing');
      },
      counters: new MemoryCounters(),
    });
    const noCookie = new Request(`${ORIGIN}/api/sync`, {
      method: 'POST',
      headers: { origin: ORIGIN },
    });
    expect((await broken(noCookie)).status).toBe(401);
  });

  it('syncs every bank before answering, and reports counts only', async () => {
    const res = await refresh(post());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, changed: 0, needsReconnect: 0, failed: 1 });
    expect(synced.sort()).toEqual(['access-a', 'access-c']);
  });

  it('runs at most once per 2 minutes', async () => {
    expect((await refresh(post())).status).toBe(200);
    const again = await refresh(post());
    expect(again.status).toBe(429);
    expect(Number(again.headers.get('retry-after'))).toBe(120);
    now = new Date(now.getTime() + 2 * 60 * 1000);
    expect((await refresh(post())).status).toBe(200);
  });
});
