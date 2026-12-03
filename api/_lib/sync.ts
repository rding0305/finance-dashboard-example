/**
 * The sync engine: pulls changes for one linked bank from Plaid's /transactions/sync and applies
 * them, then refreshes balances with /accounts/get.
 *
 * Safe to repeat. All pages are fetched before anything is written; writes replace by id; and the
 * cursor is saved last. If a run dies part-way, the next run starts from the old cursor and makes
 * the same writes again, ending in the same state.
 */
import { balanceToCents } from '../../src/lib/money.js';
import {
  accountRecordSchema,
  hasManualEdits,
  txnRecordSchema,
  type AccountRecord,
  type TxnRecord,
  type TxnUserPart,
} from '../../src/lib/plaidSchemas.js';
import { matchRule, ruleRecordSchema, sortRules } from '../../src/lib/rules.js';
import {
  mapPlaidTransaction,
  monthOfTxn,
  type PlaidTransaction,
} from '../../src/lib/txnMapping.js';
import { recordId, type Keyring } from './crypto.js';
import { itemRecordSchema, type ItemRecord } from './items.js';
import type { Locks } from './locks.js';
import { errorFields, log } from './log.js';
import { PlaidApiError, RECONNECT_CODES, type PlaidPort } from './plaid.js';
import { readSettings } from './settings.js';
import type { PutEntry, RecordStore } from './store.js';

export interface SyncDeps {
  store: RecordStore;
  plaid: PlaidPort;
  locks: Locks;
  ring: Keyring;
  now: () => Date;
}

export type SyncResult =
  | { outcome: 'synced'; written: number; removed: number; skipped: number }
  | { outcome: 'busy' | 'missing' }
  | { outcome: 'reconnect' | 'failed'; code: string };

/** Longer than a function can run (300 s), so two syncs of one bank can never overlap. */
export const SYNC_LOCK_MS = 5 * 60 * 1000;
const MAX_RESTARTS = 3;
const MUTATION_DURING_PAGINATION = 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION';

interface Changes {
  /** Final state per Plaid transaction id after all pages (later pages win). */
  upserts: Map<string, PlaidTransaction>;
  removed: Set<string>;
  cursor: string;
}

/** Fetch every page. If Plaid reports data changed mid-way, restart from the saved cursor. */
async function fetchAll(plaid: PlaidPort, accessToken: string, start: string | null) {
  for (let attempt = 0; ; attempt++) {
    try {
      const changes: Changes = { upserts: new Map(), removed: new Set(), cursor: start ?? '' };
      let cursor = start;
      for (;;) {
        const page = await plaid.syncTransactions(accessToken, cursor);
        for (const t of [...page.added, ...page.modified]) {
          changes.upserts.set(t.transactionId, t);
          changes.removed.delete(t.transactionId);
        }
        for (const id of page.removed) {
          changes.upserts.delete(id);
          changes.removed.add(id);
        }
        cursor = page.nextCursor;
        if (!page.hasMore) break;
      }
      changes.cursor = cursor;
      return changes;
    } catch (error) {
      const retry = error instanceof PlaidApiError && error.code === MUTATION_DURING_PAGINATION;
      if (!retry || attempt >= MAX_RESTARTS) throw error;
      log.info('sync.restart', { attempt: attempt + 1 });
    }
  }
}

/** Write the changes. Returns how many were written, removed and skipped as invalid. */
async function applyChanges(deps: SyncDeps, itemId: string, changes: Changes) {
  const { store, ring } = deps;
  const txnId = (plaidId: string) => recordId(ring, 'txn', plaidId);

  const upserts = [...changes.upserts.values()];
  const lookup = upserts.flatMap((t) =>
    t.pendingTransactionId
      ? [txnId(t.transactionId), txnId(t.pendingTransactionId)]
      : [txnId(t.transactionId)],
  );
  const existing = await store.getMany('txn', lookup, txnRecordSchema);
  const rules = sortRules((await store.list('rule', ruleRecordSchema)).map((r) => r.data));
  const { retiredCategories } = await readSettings(store);

  const entries: PutEntry<TxnRecord>[] = [];
  let skipped = 0;
  for (const t of upserts) {
    const id = txnId(t.transactionId);
    let record: TxnRecord;
    try {
      const plaid = mapPlaidTransaction(t, recordId(ring, 'account', t.accountId));
      record = txnRecordSchema.parse({ itemId, plaid, user: userPartFor(t, id, plaid) });
    } catch {
      // One malformed transaction must not block the bank forever. Logged by count, never content.
      skipped++;
      continue;
    }
    entries.push({ id, data: record, month: monthOfTxn(record.plaid) });
  }
  await store.putMany('txn', entries);
  const removed = [...changes.removed].map(txnId);
  await store.delete('txn', removed);
  return { written: entries.length, removed: removed.length, skipped };

  /** Keep the person's part; carry it over from a pending charge; else apply rules (new only). */
  function userPartFor(t: PlaidTransaction, id: string, plaid: TxnRecord['plaid']): TxnUserPart {
    const prev = existing.get(id);
    if (prev) return prev.user;
    const pending = t.pendingTransactionId
      ? existing.get(txnId(t.pendingTransactionId))
      : undefined;
    if (pending && (hasManualEdits(pending.user) || pending.user.categorySource === 'rule')) {
      return pending.user;
    }
    // Rules first; then a Plaid category the household deleted goes where they moved it.
    const category =
      matchRule(rules, plaid) ??
      (plaid.category === null ? undefined : retiredCategories[plaid.category]);
    return category ? { category, categorySource: 'rule' } : {};
  }
}

/** Refresh balances. Keeps each account's hide setting; marks vanished accounts closed. */
async function refreshAccounts(deps: SyncDeps, itemId: string, accessToken: string) {
  const { store, ring, plaid } = deps;
  const fromPlaid = await plaid.getAccounts(accessToken);
  const stored = (await store.list('account', accountRecordSchema)).filter(
    (a) => a.data.itemId === itemId,
  );
  const storedById = new Map(stored.map((a) => [a.id, a.data]));
  const cents = (v: number | null) => (v === null ? null : balanceToCents(v));

  const entries: PutEntry<AccountRecord>[] = fromPlaid.map((a) => {
    const id = recordId(ring, 'account', a.accountId);
    return {
      id,
      data: {
        itemId,
        plaid: {
          name: a.name,
          officialName: a.officialName,
          mask: a.mask,
          type: a.type,
          subtype: a.subtype,
          currentCents: cents(a.current),
          availableCents: cents(a.available),
          limitCents: cents(a.limit),
          currency: a.isoCurrencyCode,
        },
        user: storedById.get(id)?.user ?? { hidden: false },
        closed: false,
      },
    };
  });
  const seen = new Set(entries.map((e) => e.id));
  for (const a of stored) {
    if (!seen.has(a.id) && !a.data.closed)
      entries.push({ id: a.id, data: { ...a.data, closed: true } });
  }
  await store.putMany('account', entries);
}

/**
 * Save sync fields onto the freshest copy of the item, so a concurrent status change survives.
 * Returns false (and writes nothing) if the bank was removed meanwhile, so it is never re-created.
 */
async function saveItem(
  deps: SyncDeps,
  itemId: string,
  patch: Partial<ItemRecord>,
): Promise<boolean> {
  const latest = await deps.store.get('item', itemId, itemRecordSchema);
  if (!latest) return false;
  await deps.store.put('item', { id: itemId, data: { ...latest, ...patch } });
  return true;
}

async function releaseQuietly(deps: SyncDeps, key: string, token: string) {
  try {
    await deps.locks.release(key, token);
  } catch (error) {
    // The lock expires on its own; never let this hide the sync's own result or error.
    log.warn('sync.release_failed', errorFields(error));
  }
}

export type SyncTally = Record<SyncResult['outcome'] | 'error', number> & {
  /** Transactions added or changed, and removed, across all banks. */
  written: number;
  removed: number;
};

/**
 * Sync every linked bank, one after another. One bank failing (even unexpectedly) never stops
 * the others. Returns how many ended in each outcome.
 */
export async function syncAll(deps: SyncDeps): Promise<SyncTally> {
  const tally: SyncTally = {
    synced: 0,
    busy: 0,
    missing: 0,
    reconnect: 0,
    failed: 0,
    error: 0,
    written: 0,
    removed: 0,
  };
  const items = await deps.store.list('item', itemRecordSchema);
  for (const { id } of items) {
    try {
      const result = await syncItem(deps, id);
      tally[result.outcome]++;
      if (result.outcome === 'synced') {
        tally.written += result.written;
        tally.removed += result.removed;
      }
    } catch (error) {
      tally.error++;
      log.error('sync.item_failed', errorFields(error));
    }
  }
  return tally;
}

/** Sync one linked bank. Skips (busy) if another sync of it is running. */
export async function syncItem(deps: SyncDeps, itemId: string): Promise<SyncResult> {
  const key = `sync:${itemId}`;
  const token = await deps.locks.acquire(key, SYNC_LOCK_MS, deps.now());
  if (!token) return { outcome: 'busy' };
  try {
    const item = await deps.store.get('item', itemId, itemRecordSchema);
    if (!item) return { outcome: 'missing' };
    try {
      const changes = await fetchAll(deps.plaid, item.accessToken, item.cursor);
      const counts = await applyChanges(deps, itemId, changes);
      await refreshAccounts(deps, itemId, item.accessToken);
      // The cursor is saved last: everything before it is safe to repeat.
      const saved = await saveItem(deps, itemId, {
        cursor: changes.cursor,
        status: 'ok',
        lastSyncAt: deps.now().toISOString(),
        lastErrorCode: null,
      });
      if (!saved) return { outcome: 'missing' };
      log.info('sync.done', counts);
      return { outcome: 'synced', ...counts };
    } catch (error) {
      if (!(error instanceof PlaidApiError)) throw error;
      const reconnect = RECONNECT_CODES.has(error.code);
      const saved = await saveItem(deps, itemId, {
        status: reconnect ? 'login_required' : 'error',
        lastErrorCode: error.code,
      });
      if (!saved) return { outcome: 'missing' };
      log.warn('sync.plaid_error', { code: error.code, type: error.type });
      return { outcome: reconnect ? 'reconnect' : 'failed', code: error.code };
    }
  } finally {
    await releaseQuietly(deps, key, token);
  }
}
