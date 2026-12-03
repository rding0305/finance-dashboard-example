/**
 * /api/plaid-webhook: Plaid's server calls this. It is the one route without a session, so it
 * acts only after verifyPlaidWebhook accepts the request. Payloads are never logged.
 *
 * - TRANSACTIONS / SYNC_UPDATES_AVAILABLE (and the older INITIAL_, HISTORICAL_, DEFAULT_UPDATE,
 *   TRANSACTIONS_REMOVED): sync that bank (in the background).
 * - ITEM / ERROR, PENDING_EXPIRATION, PENDING_DISCONNECT, USER_PERMISSION_REVOKED: needs reconnecting.
 * - ITEM / LOGIN_REPAIRED: reconnected elsewhere; clear the status and sync.
 * - ITEM / NEW_ACCOUNTS_AVAILABLE: flag the bank so the person can add the accounts.
 * - Anything else, or a bank we don't know: acknowledged (200) and logged by code only.
 */
import { z } from 'zod';
import type { Keyring } from '../crypto.js';
import { errors, json, readBodyCapped, withErrorHandling, type Handler } from '../http.js';
import { itemRecordId, itemRecordSchema, type ItemRecord } from '../items.js';
import type { Locks } from '../locks.js';
import { errorFields, log } from '../log.js';
import { RECONNECT_CODES, type PlaidPort, type WebhookKey } from '../plaid.js';
import type { RecordStore } from '../store.js';
import { syncItem } from '../sync.js';
import { rejected, verifyPlaidWebhook } from '../webhookVerify.js';

export interface PlaidWebhookDeps {
  store: RecordStore;
  ring: Keyring;
  plaid: () => PlaidPort;
  locks: Locks;
  now: () => Date;
  /** Cached key lookup (WebhookKeyCache.get in production). */
  getKey: (kid: string) => Promise<WebhookKey>;
  background: (task: Promise<unknown>) => void;
}

const MAX_BODY_BYTES = 64 * 1024;

const webhookSchema = z.object({
  webhook_type: z.string().max(64),
  webhook_code: z.string().max(64),
  item_id: z.string().min(1).max(200).optional(),
  error: z
    .object({ error_code: z.string().max(100) })
    .nullable()
    .optional(),
});

const ack = () => json(200, { ok: true });

/**
 * Transaction codes that mean "new data may be ready". SYNC_UPDATES_AVAILABLE is the main one;
 * Plaid also sends the older codes, and its HISTORICAL_UPDATE can arrive after the first sync, so
 * each starts a sync too. Syncs are idempotent and locked per bank, so duplicates are harmless.
 */
const SYNC_CODES = new Set([
  'SYNC_UPDATES_AVAILABLE',
  'INITIAL_UPDATE',
  'HISTORICAL_UPDATE',
  'DEFAULT_UPDATE',
  'TRANSACTIONS_REMOVED',
]);

const NEEDS_RECONNECT = new Set([
  'PENDING_EXPIRATION',
  'PENDING_DISCONNECT',
  'USER_PERMISSION_REVOKED',
]);

export function makePlaidWebhookHandler(deps: PlaidWebhookDeps): Handler {
  function syncInBackground(itemId: string) {
    deps.background(
      syncItem(
        {
          store: deps.store,
          plaid: deps.plaid(),
          locks: deps.locks,
          ring: deps.ring,
          now: deps.now,
        },
        itemId,
      ).catch((error: unknown) => {
        log.error('sync.background_failed', errorFields(error));
      }),
    );
  }

  async function patchItem(itemId: string, item: ItemRecord, patch: Partial<ItemRecord>) {
    await deps.store.put('item', { id: itemId, data: { ...item, ...patch } });
  }

  return withErrorHandling('plaid-webhook', async (req) => {
    if (req.method !== 'POST') return errors.method('POST');
    const rawBody = await readBodyCapped(req, MAX_BODY_BYTES);
    if (rawBody === null) return errors.tooLarge();

    const verified = await verifyPlaidWebhook({
      rawBody,
      header: req.headers.get('plaid-verification'),
      getKey: deps.getKey,
      now: deps.now(),
    });
    if (rejected(verified)) {
      log.warn('webhook.rejected', { reason: verified.reason });
      return errors.unauthorized();
    }

    let body: z.infer<typeof webhookSchema>;
    try {
      body = webhookSchema.parse(JSON.parse(rawBody.toString('utf8')));
    } catch {
      log.warn('webhook.unreadable');
      return ack(); // Verified but not understood: retrying won't help.
    }
    const { webhook_type: type, webhook_code: code } = body;
    if (!body.item_id) {
      log.info('webhook.ignored', { type, code });
      return ack();
    }
    const itemId = itemRecordId(deps.ring, body.item_id);
    const item = await deps.store.get('item', itemId, itemRecordSchema);
    if (!item) {
      log.info('webhook.unknown_item', { type, code });
      return ack();
    }

    if (type === 'TRANSACTIONS' && SYNC_CODES.has(code)) {
      syncInBackground(itemId);
    } else if (type === 'ITEM' && code === 'ERROR') {
      const errorCode = body.error?.error_code ?? 'UNKNOWN';
      await patchItem(itemId, item, {
        status: RECONNECT_CODES.has(errorCode) ? 'login_required' : 'error',
        lastErrorCode: errorCode,
      });
    } else if (type === 'ITEM' && NEEDS_RECONNECT.has(code)) {
      await patchItem(itemId, item, { status: 'login_required', lastErrorCode: code });
    } else if (type === 'ITEM' && code === 'LOGIN_REPAIRED') {
      await patchItem(itemId, item, { status: 'ok', lastErrorCode: null });
      syncInBackground(itemId);
    } else if (type === 'ITEM' && code === 'NEW_ACCOUNTS_AVAILABLE') {
      await patchItem(itemId, item, { newAccountsAvailable: true });
    } else {
      log.info('webhook.ignored', { type, code });
      return ack();
    }
    log.info('webhook.handled', { type, code });
    return ack();
  });
}
