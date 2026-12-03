import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountRecordSchema,
  txnRecordSchema,
  type TxnRecord,
} from '../../src/lib/plaidSchemas.js';
import type { PlaidTransaction } from '../../src/lib/txnMapping.js';
import { loadKeyring, recordId } from './crypto.js';
import { itemRecordSchema, type ItemRecord } from './items.js';
import { MemoryLocks } from './locks.js';
import { MemoryBackend } from './memoryBackend.js';
import { PlaidApiError, type PlaidAccount, type PlaidPort, type SyncPage } from './plaid.js';
import { RecordStore } from './store.js';
import { writeSettings } from './settings.js';
import { SYNC_LOCK_MS, syncAll, syncItem, type SyncDeps } from './sync.js';
import { DEFAULT_CATEGORIES } from '../../src/lib/categories.js';

const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const NOW = new Date('2026-11-23T12:00:00Z');
const ITEM = 'item-record-1';
const txnId = (plaidId: string) => recordId(ring, 'txn', plaidId);
const acctId = (plaidId: string) => recordId(ring, 'account', plaidId);

function ptxn(id: string, overrides: Partial<PlaidTransaction> = {}): PlaidTransaction {
  return {
    transactionId: id,
    accountId: 'acct-1',
    amount: 10,
    isoCurrencyCode: 'USD',
    unofficialCurrencyCode: null,
    date: '2026-11-20',
    authorizedDate: null,
    name: `Shop ${id}`,
    merchantName: 'Corner Cafe',
    pending: false,
    pendingTransactionId: null,
    category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' },
    ...overrides,
  };
}

function page(p: Partial<SyncPage> & { nextCursor: string }): SyncPage {
  return { added: [], modified: [], removed: [], hasMore: false, ...p };
}

function account(id: string, overrides: Partial<PlaidAccount> = {}): PlaidAccount {
  return {
    accountId: id,
    name: 'Checking',
    officialName: null,
    mask: '0000',
    type: 'depository',
    subtype: 'checking',
    current: 100.5,
    available: 90,
    limit: null,
    isoCurrencyCode: 'USD',
    ...overrides,
  };
}

/** A scripted Plaid: each cursor (null = first sync) maps to a page or an error. */
class FakePlaid implements Partial<PlaidPort> {
  pages = new Map<string | null, (SyncPage | Error)[]>();
  accounts: PlaidAccount[] = [account('acct-1')];
  calls: (string | null)[] = [];

  on(cursor: string | null, ...results: (SyncPage | Error)[]) {
    this.pages.set(cursor, results);
    return this;
  }

  syncTransactions = (_token: string, cursor: string | null): Promise<SyncPage> => {
    this.calls.push(cursor);
    const queue = this.pages.get(cursor);
    const next = queue && queue.length > 1 ? queue.shift() : queue?.[0];
    if (!next) return Promise.reject(new Error(`no page scripted for ${String(cursor)}`));
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };

  getAccounts = () => Promise.resolve(this.accounts);
}

function baseItem(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    plaidItemId: 'plaid-item-1',
    accessToken: 'access-sandbox-1',
    institutionId: 'ins_1',
    institutionName: 'Test Bank',
    cursor: null,
    status: 'ok',
    newAccountsAvailable: false,
    linkedAt: NOW.toISOString(),
    lastSyncAt: null,
    lastErrorCode: null,
    ...overrides,
  };
}

let backend: MemoryBackend;
let store: RecordStore;
let plaid: FakePlaid;
let deps: SyncDeps;

beforeEach(async () => {
  backend = new MemoryBackend();
  store = new RecordStore(backend, ring, () => NOW);
  plaid = new FakePlaid();
  deps = {
    store,
    plaid: plaid as unknown as PlaidPort,
    locks: new MemoryLocks(),
    ring,
    now: () => NOW,
  };
  await store.put('item', { id: ITEM, data: baseItem() });
});

/** Fail the test clearly instead of using a non-null assertion. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a record');
  return value;
}

const getTxn = (plaidId: string) => store.get('txn', txnId(plaidId), txnRecordSchema);
const getItem = () => store.get('item', ITEM, itemRecordSchema);

describe('syncItem', () => {
  it('writes every page, then saves the cursor and marks the bank synced', async () => {
    plaid
      .on(null, page({ added: [ptxn('t1')], nextCursor: 'c1', hasMore: true }))
      .on('c1', page({ added: [ptxn('t2')], nextCursor: 'c2' }));
    const result = await syncItem(deps, ITEM);
    expect(result).toEqual({ outcome: 'synced', written: 2, removed: 0, skipped: 0 });
    expect((await getTxn('t1'))?.plaid.cents).toBe(-1000);
    expect(await getTxn('t2')).not.toBeNull();
    expect(await getItem()).toMatchObject({
      cursor: 'c2',
      status: 'ok',
      lastSyncAt: NOW.toISOString(),
    });
  });

  it('files each transaction under its month in plaintext, and nothing else', async () => {
    plaid.on(null, page({ added: [ptxn('t1', { date: '2026-10-31' })], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    const raw = backend.records.get(txnId('t1'));
    expect(raw?.month).toBe('2026-10');
    expect(JSON.stringify(raw)).not.toContain('Corner Cafe');
  });

  it('gives identical data when the same sync runs twice', async () => {
    plaid.on(null, page({ added: [ptxn('t1'), ptxn('t2')], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    const first = await store.list('txn', txnRecordSchema);
    await store.put('item', { id: ITEM, data: baseItem() }); // replay from the old cursor
    await syncItem(deps, ITEM);
    expect(await store.list('txn', txnRecordSchema)).toEqual(first);
  });

  it('restarts from the saved cursor when Plaid reports changes during paging', async () => {
    plaid
      .on(
        null,
        page({ added: [ptxn('stale')], nextCursor: 'c1', hasMore: true }),
        page({ added: [ptxn('t1')], nextCursor: 'c1', hasMore: true }),
      )
      .on(
        'c1',
        new PlaidApiError('TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION', 'TRANSACTIONS_ERROR'),
        page({ added: [ptxn('t2')], nextCursor: 'c2' }),
      );
    const result = await syncItem(deps, ITEM);
    expect(result.outcome).toBe('synced');
    expect(plaid.calls).toEqual([null, 'c1', null, 'c1']);
    expect(await getTxn('stale')).toBeNull();
    expect(await getTxn('t1')).not.toBeNull();
    expect((await getItem())?.cursor).toBe('c2');
  });

  it("keeps the person's category, split and notes when Plaid modifies a transaction", async () => {
    plaid.on(null, page({ added: [ptxn('t1')], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    const edited: TxnRecord = {
      ...must(await getTxn('t1')),
      user: { category: 'TRAVEL', categorySource: 'manual', notes: 'trip' },
    };
    await store.put('txn', { id: txnId('t1'), data: edited, month: '2026-11' });
    plaid.on(
      'c1',
      page({ modified: [ptxn('t1', { amount: 12, name: 'Renamed' })], nextCursor: 'c2' }),
    );
    await syncItem(deps, ITEM);
    const after = await getTxn('t1');
    expect(after?.plaid).toMatchObject({ cents: -1200, name: 'Renamed' });
    expect(after?.user).toEqual({ category: 'TRAVEL', categorySource: 'manual', notes: 'trip' });
  });

  it('moves edits from a pending charge to the posted one that replaces it', async () => {
    plaid.on(null, page({ added: [ptxn('pend', { pending: true })], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    const pending = must(await getTxn('pend'));
    await store.put('txn', {
      id: txnId('pend'),
      data: { ...pending, user: { category: 'GIFTS', categorySource: 'manual', notes: 'for mom' } },
      month: '2026-11',
    });
    plaid.on(
      'c1',
      page({
        added: [ptxn('posted', { pendingTransactionId: 'pend' })],
        removed: ['pend'],
        nextCursor: 'c2',
      }),
    );
    await syncItem(deps, ITEM);
    expect(await getTxn('pend')).toBeNull();
    expect((await getTxn('posted'))?.user).toEqual({
      category: 'GIFTS',
      categorySource: 'manual',
      notes: 'for mom',
    });
  });

  it('deletes a transaction Plaid removes', async () => {
    plaid
      .on(null, page({ added: [ptxn('t1')], nextCursor: 'c1' }))
      .on('c1', page({ removed: ['t1'], nextCursor: 'c2' }));
    await syncItem(deps, ITEM);
    await syncItem(deps, ITEM);
    expect(await getTxn('t1')).toBeNull();
  });

  it('applies the first matching rule to new transactions only', async () => {
    await store.put('rule', {
      id: 'r1',
      data: {
        field: 'merchant',
        op: 'contains',
        text: 'corner',
        category: 'COFFEE',
        order: 0,
        createdAt: NOW.toISOString(),
      },
    });
    plaid.on(null, page({ added: [ptxn('new')], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    expect((await getTxn('new'))?.user).toEqual({ category: 'COFFEE', categorySource: 'rule' });

    // An existing transaction with no category set is not re-categorized by a later sync.
    await store.put('txn', {
      id: txnId('new'),
      data: { ...must(await getTxn('new')), user: {} },
      month: '2026-11',
    });
    plaid.on('c1', page({ modified: [ptxn('new', { amount: 11 })], nextCursor: 'c2' }));
    await syncItem(deps, ITEM);
    expect((await getTxn('new'))?.user).toEqual({});
  });

  it('files a new charge in a deleted Plaid category under its replacement', async () => {
    await writeSettings(store, {
      sessionEpoch: 0,
      categories: [...DEFAULT_CATEGORIES],
      unusualThresholdCents: 20000,
      savingsOrders: { joint: [], p1: [], p2: [] },
      retiredCategories: { FOOD_AND_DRINK: 'GENERAL_MERCHANDISE' },
      people: null,
      savingTargetCents: null,
    });
    plaid.on(null, page({ added: [ptxn('t1')], nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    expect((await getTxn('t1'))?.user).toEqual({
      category: 'GENERAL_MERCHANDISE',
      categorySource: 'rule',
    });
  });

  it('marks the bank for reconnecting on ITEM_LOGIN_REQUIRED and keeps the old cursor', async () => {
    await store.put('item', { id: ITEM, data: baseItem({ cursor: 'c0' }) });
    plaid.on('c0', new PlaidApiError('ITEM_LOGIN_REQUIRED', 'ITEM_ERROR'));
    const result = await syncItem(deps, ITEM);
    expect(result).toEqual({ outcome: 'reconnect', code: 'ITEM_LOGIN_REQUIRED' });
    expect(await getItem()).toMatchObject({
      status: 'login_required',
      cursor: 'c0',
      lastErrorCode: 'ITEM_LOGIN_REQUIRED',
    });
  });

  it('clears the reconnect status after a successful sync', async () => {
    await store.put('item', {
      id: ITEM,
      data: baseItem({ status: 'login_required', lastErrorCode: 'ITEM_LOGIN_REQUIRED' }),
    });
    plaid.on(null, page({ nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    expect(await getItem()).toMatchObject({ status: 'ok', lastErrorCode: null });
  });

  it('does not save the cursor when writing fails, so the next run repeats the work', async () => {
    plaid.on(null, page({ added: [ptxn('t1')], nextCursor: 'c1' }));
    vi.spyOn(backend, 'putMany').mockRejectedValueOnce(new Error('Atlas unavailable'));
    await expect(syncItem(deps, ITEM)).rejects.toThrow('Atlas unavailable');
    expect((await getItem())?.cursor).toBeNull();
  });

  it('skips a bank another sync is already working on', async () => {
    await deps.locks.acquire(`sync:${ITEM}`, SYNC_LOCK_MS, NOW);
    expect(await syncItem(deps, ITEM)).toEqual({ outcome: 'busy' });
    expect(plaid.calls).toHaveLength(0);
  });

  it('releases the lock even when the sync fails', async () => {
    plaid.on(null, new Error('boom'));
    await expect(syncItem(deps, ITEM)).rejects.toThrow('boom');
    plaid.on(null, page({ nextCursor: 'c1' }));
    expect((await syncItem(deps, ITEM)).outcome).toBe('synced');
  });

  it('skips a malformed transaction but writes the rest', async () => {
    plaid.on(
      null,
      page({ added: [ptxn('bad', { date: 'not-a-date' }), ptxn('good')], nextCursor: 'c1' }),
    );
    expect(await syncItem(deps, ITEM)).toMatchObject({ outcome: 'synced', written: 1, skipped: 1 });
    expect(await getTxn('good')).not.toBeNull();
  });

  it('refreshes balances in cents, keeps the hide setting and marks vanished accounts closed', async () => {
    plaid.accounts = [account('acct-1'), account('acct-2', { type: 'credit', current: 42.1 })];
    plaid.on(null, page({ nextCursor: 'c1' })).on('c1', page({ nextCursor: 'c2' }));
    await syncItem(deps, ITEM);
    const a1 = must(await store.get('account', acctId('acct-1'), accountRecordSchema));
    expect(a1.plaid).toMatchObject({ currentCents: 10050, availableCents: 9000, limitCents: null });
    await store.put('account', { id: acctId('acct-1'), data: { ...a1, user: { hidden: true } } });

    plaid.accounts = [account('acct-1', { current: 200 })];
    await syncItem(deps, ITEM);
    const after1 = await store.get('account', acctId('acct-1'), accountRecordSchema);
    const after2 = await store.get('account', acctId('acct-2'), accountRecordSchema);
    expect(after1).toMatchObject({ user: { hidden: true }, closed: false });
    expect(after1?.plaid.currentCents).toBe(20000);
    expect(after2).toMatchObject({ closed: true });
  });

  it('leaves accounts typed in by hand exactly as they were', async () => {
    const loan = {
      itemId: 'manual',
      plaid: {
        name: 'Student loans',
        officialName: null,
        mask: null,
        type: 'loan',
        subtype: 'student',
        currentCents: 2_000_000,
        availableCents: null,
        limitCents: null,
        currency: 'USD',
      },
      user: { hidden: false, owner: 'p1' as const },
      closed: false,
      manual: { updatedAt: '2026-11-01T00:00:00.000Z' },
    };
    await store.put('account', { id: 'manualLOANAAAAAAAAAAA', data: loan });
    plaid.accounts = [account('acct-1')];
    plaid.on(null, page({ nextCursor: 'c1' }));
    await syncItem(deps, ITEM);
    expect(await store.get('account', 'manualLOANAAAAAAAAAAA', accountRecordSchema)).toEqual(loan);
  });

  it('does not bring back a bank that was removed while it was syncing', async () => {
    plaid.on(null, page({ added: [ptxn('t1')], nextCursor: 'c1' }));
    const realGetAccounts = plaid.getAccounts;
    plaid.getAccounts = async () => {
      await store.delete('item', [ITEM]); // the person removes the bank mid-sync
      return realGetAccounts();
    };
    expect(await syncItem(deps, ITEM)).toEqual({ outcome: 'missing' });
    expect(await getItem()).toBeNull();
  });

  it('reports the original error even if releasing the lock also fails', async () => {
    plaid.on(null, new Error('sync broke'));
    vi.spyOn(deps.locks, 'release').mockRejectedValueOnce(new Error('release broke'));
    await expect(syncItem(deps, ITEM)).rejects.toThrow('sync broke');
  });

  it('syncAll keeps going when one bank fails, and tallies outcomes', async () => {
    await store.put('item', {
      id: 'second',
      data: baseItem({ accessToken: 'access-2', cursor: 'x' }),
    });
    plaid.on(null, page({ nextCursor: 'c1' })).on('x', new Error('unexpected'));
    expect(await syncAll(deps)).toEqual({
      synced: 1,
      busy: 0,
      missing: 0,
      reconnect: 0,
      failed: 0,
      error: 1,
      written: 0,
      removed: 0,
    });
  });

  it('reports a bank that no longer exists', async () => {
    expect(await syncItem(deps, 'unknown')).toEqual({ outcome: 'missing' });
  });
});
