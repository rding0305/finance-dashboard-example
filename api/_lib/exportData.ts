/**
 * The JSON export: all the household's data, decrypted and readable, streamed as one JSON document.
 * Built field by field from the stored records, so the bank access tokens, sync cursors and
 * Plaid's own ids (which stay server-side) can never slip in through a spread. Transactions are
 * streamed one at a time, so the export keeps working as history grows.
 */
import { accountRecordSchema, txnRecordSchema } from '../../src/lib/plaidSchemas.js';
import { logRecordSchema } from '../../src/lib/log.js';
import { reportRecordSchema } from '../../src/lib/reports.js';
import { planRecordSchema } from '../../src/lib/plans.js';
import { lotRecordSchema, watchRecordSchema } from '../../src/lib/shares.js';
import { ruleRecordSchema } from '../../src/lib/rules.js';
import { budgetRecordSchema } from './budgets.js';
import { itemRecordSchema } from './items.js';
import { readSettings } from './settings.js';
import type { RecordStore } from './store.js';

export const EXPORT_FORMAT = 'household-finance-export';

/** Streams `"name":[item,item,…]` for a JSON array, one element at a time. */
async function* array<T>(name: string, items: AsyncIterable<T>): AsyncGenerator<string> {
  yield `${JSON.stringify(name)}:[`;
  let first = true;
  for await (const item of items) {
    yield `${first ? '' : ','}\n${JSON.stringify(item)}`;
    first = false;
  }
  yield '\n]';
}

async function* mapped<A, B>(source: AsyncIterable<A>, f: (a: A) => B): AsyncGenerator<B> {
  for await (const a of source) yield f(a);
}

export async function* exportChunks(store: RecordStore, now: Date): AsyncGenerator<string> {
  const settings = await readSettings(store);
  yield `{"format":${JSON.stringify(EXPORT_FORMAT)},"version":1,"exportedAt":${JSON.stringify(now.toISOString())},`;
  yield '"notes":"Amounts are in cents; money in is positive. Bank access tokens are not included.",';
  yield `"settings":${JSON.stringify({
    categories: settings.categories,
    unusualThresholdCents: settings.unusualThresholdCents,
    savingsOrders: settings.savingsOrders,
    savingTargetCents: settings.savingTargetCents,
  })},`;

  yield* array(
    'banks',
    mapped(store.scan('item', itemRecordSchema), ({ id, data }) => ({
      id,
      name: data.institutionName,
      institutionId: data.institutionId,
      status: data.status,
      linkedAt: data.linkedAt,
      lastSyncAt: data.lastSyncAt,
    })),
  );
  yield ',';
  yield* array(
    'accounts',
    mapped(store.scan('account', accountRecordSchema), ({ id, data }) => ({
      id,
      bankId: data.itemId,
      closed: data.closed,
      plaid: data.plaid,
      user: data.user,
      ...(data.manual ? { manual: data.manual } : {}),
    })),
  );
  yield ',';
  yield* array(
    'rules',
    mapped(store.scan('rule', ruleRecordSchema), ({ id, data }) => ({
      id,
      field: data.field,
      op: data.op,
      text: data.text,
      category: data.category,
      order: data.order,
      createdAt: data.createdAt,
    })),
  );
  yield ',';
  yield* array(
    'budgets',
    mapped(store.scan('budget', budgetRecordSchema), ({ data }) => ({
      month: data.month,
      limits: data.limits,
    })),
  );
  yield ',';
  yield* array(
    'reports',
    mapped(store.scan('report', reportRecordSchema), ({ id, data }) => ({
      id,
      createdAt: data.createdAt,
      period: data.period,
      content: data.content,
      decisions: data.decisions,
    })),
  );
  yield ',';
  yield* array(
    'log',
    mapped(store.scan('log', logRecordSchema), ({ id, data }) => ({ id, ...data })),
  );
  yield ',';
  yield* array(
    'plans',
    mapped(store.scan('plan', planRecordSchema), ({ id, data }) => ({ id, ...data })),
  );
  yield ',';
  // Shares as you typed them. Prices aren't included: they're fetched again from the source.
  yield* array(
    'lots',
    mapped(store.scan('lot', lotRecordSchema), ({ id, data }) => ({ id, ...data })),
  );
  yield ',';
  yield* array(
    'watchlist',
    mapped(store.scan('watch', watchRecordSchema), ({ id, data }) => ({ id, ...data })),
  );
  yield ',';
  yield* array(
    'transactions',
    mapped(store.scan('txn', txnRecordSchema), ({ id, data }) => ({
      id,
      bankId: data.itemId,
      plaid: data.plaid,
      user: data.user,
    })),
  );
  yield '}\n';
}
