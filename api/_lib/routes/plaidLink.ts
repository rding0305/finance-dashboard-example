/**
 * /api/plaid-link?action=create | update | exchange | reconnected | remove
 * (vercel.json rewrites /api/plaid-link/:action to this function.)
 *
 * Every action needs a session and our own Origin. Access tokens and Plaid ids stay on the
 * server: the browser only ever sees link tokens and our opaque record ids.
 */
import {
  accountRecordSchema,
  exchangeRequestSchema,
  itemRequestSchema,
  linkUpdateRequestSchema,
  removeItemRequestSchema,
  sandboxTestRequestSchema,
  txnRecordSchema,
} from '../../../src/lib/plaidSchemas.js';
import type { Keyring } from '../crypto.js';
import {
  errors,
  failed,
  hasAllowedOrigin,
  hasValidSession,
  json,
  parseJsonBody,
  withErrorHandling,
  type Handler,
} from '../http.js';
import { itemRecordId, itemRecordSchema, type ItemRecord } from '../items.js';
import type { Locks } from '../locks.js';
import { errorFields, log } from '../log.js';
import { PlaidApiError, type PlaidPort } from '../plaid.js';
import type { RecordStore } from '../store.js';
import { SYNC_LOCK_MS, syncItem, type SyncDeps } from '../sync.js';

export interface PlaidLinkDeps {
  config: {
    sessionSecret: Uint8Array;
    allowedOrigins: readonly string[];
    /** Where Plaid sends webhooks for banks linked from this deployment. */
    webhookUrl: string;
    /** The Sandbox test actions exist only when this is 'sandbox'. */
    plaidEnv: 'sandbox' | 'production';
    /** Our OAuth return page, once it is on Plaid's allowed list (see parseRedirectUri). */
    redirectUri?: string | undefined;
  };
  store: RecordStore;
  ring: Keyring;
  /** Built on first use, so a Plaid misconfiguration can't break unrelated routes. */
  plaid: () => PlaidPort;
  locks: Locks;
  now: () => Date;
  /** Keep work running after the response (Vercel's waitUntil). */
  background: (task: Promise<unknown>) => void;
}

/** Plaid says the item is already gone, so removing it again is not an error. */
const ALREADY_GONE = new Set(['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN']);

/** The Plaid environment an access token belongs to, from its prefix (access-sandbox-…). */
export function tokenEnv(accessToken: string): 'sandbox' | 'production' | 'unknown' {
  if (accessToken.startsWith('access-sandbox-')) return 'sandbox';
  if (accessToken.startsWith('access-production-')) return 'production';
  return 'unknown';
}

const bankFailed = () => json(502, { error: 'The bank connection failed. Try again.' });

export function makePlaidLinkHandler(deps: PlaidLinkDeps): Handler {
  const session = { sessionSecret: deps.config.sessionSecret, store: deps.store, now: deps.now };
  const syncDeps = (): SyncDeps => ({
    store: deps.store,
    plaid: deps.plaid(),
    locks: deps.locks,
    ring: deps.ring,
    now: deps.now,
  });

  function syncInBackground(itemId: string) {
    deps.background(
      syncItem(syncDeps(), itemId).catch((error: unknown) => {
        log.error('sync.background_failed', errorFields(error));
      }),
    );
  }

  async function loadItem(itemId: string): Promise<ItemRecord | null> {
    return deps.store.get('item', itemId, itemRecordSchema);
  }

  const redirect = deps.config.redirectUri ? { redirectUri: deps.config.redirectUri } : {};

  async function create(): Promise<Response> {
    const token = await deps.plaid().createLinkToken({
      webhookUrl: deps.config.webhookUrl,
      ...redirect,
    });
    return json(200, token);
  }

  async function update(req: Request): Promise<Response> {
    const body = await parseJsonBody(req, linkUpdateRequestSchema);
    if (failed(body)) return body.response;
    const item = await loadItem(body.data.itemId);
    if (!item) return errors.notFound();
    const token = await deps.plaid().createLinkToken({
      webhookUrl: deps.config.webhookUrl,
      accessToken: item.accessToken,
      ...(body.data.accountSelection ? { accountSelection: true } : {}),
      ...redirect,
    });
    return json(200, token);
  }

  /**
   * Whether a new link repeats one already here. Two people can bank at the same place, so the same
   * bank alone isn't a duplicate: one of the new link's accounts has to match an account already
   * linked there (same last 4 digits and type), which is Plaid's suggested check. Advisory only: if
   * Plaid can't list the accounts right now, don't warn.
   */
  async function looksLikeDuplicate(
    id: string,
    institutionId: string | null,
    accessToken: string,
  ): Promise<boolean> {
    if (institutionId === null) return false;
    const sameBank = new Set(
      (await deps.store.list('item', itemRecordSchema))
        .filter((i) => i.id !== id && i.data.institutionId === institutionId)
        .map((i) => i.id),
    );
    if (sameBank.size === 0) return false;
    const key = (mask: string | null, type: string, subtype: string | null) =>
      mask === null ? null : `${mask}|${type}|${subtype ?? ''}`;
    const known = new Set(
      (await deps.store.list('account', accountRecordSchema))
        .filter((a) => sameBank.has(a.data.itemId) && !a.data.closed)
        .map((a) => key(a.data.plaid.mask, a.data.plaid.type, a.data.plaid.subtype)),
    );
    try {
      const accounts = await deps.plaid().getAccounts(accessToken);
      return accounts.some((a) => {
        const k = key(a.mask, a.type, a.subtype);
        return k !== null && known.has(k);
      });
    } catch (e) {
      log.warn('link.duplicate_check_failed', errorFields(e));
      return false;
    }
  }

  async function exchange(req: Request): Promise<Response> {
    const body = await parseJsonBody(req, exchangeRequestSchema);
    if (failed(body)) return body.response;
    const plaid = deps.plaid();
    const { accessToken, itemId: plaidItemId } = await plaid.exchangePublicToken(
      body.data.publicToken,
    );
    const info = await plaid.getItem(accessToken);
    const id = itemRecordId(deps.ring, plaidItemId);

    const duplicate = await looksLikeDuplicate(id, info.institutionId, accessToken);

    const existing = await loadItem(id);
    const institutionName = info.institutionName ?? 'Your bank';
    const record: ItemRecord = existing
      ? { ...existing, accessToken, institutionName }
      : {
          plaidItemId,
          accessToken,
          institutionId: info.institutionId,
          institutionName,
          cursor: null,
          status: 'ok',
          newAccountsAvailable: false,
          linkedAt: deps.now().toISOString(),
          lastSyncAt: null,
          lastErrorCode: null,
        };
    await deps.store.put('item', { id, data: record });
    log.info('link.exchanged', { duplicate });
    syncInBackground(id);
    return json(200, { itemId: id, institutionName, duplicate });
  }

  /** Called after Link in update mode succeeds: clear the flags and sync. */
  async function reconnected(req: Request): Promise<Response> {
    const body = await parseJsonBody(req, itemRequestSchema);
    if (failed(body)) return body.response;
    const item = await loadItem(body.data.itemId);
    if (!item) return errors.notFound();
    await deps.store.put('item', {
      id: body.data.itemId,
      data: { ...item, newAccountsAvailable: false },
    });
    syncInBackground(body.data.itemId);
    return json(202, { ok: true });
  }

  /**
   * Sandbox only: make Plaid send a test webhook to this bank, or force it to need a new
   * sign-in (then sync, which records the reconnect status). Refused outside Sandbox.
   */
  async function sandboxTest(req: Request): Promise<Response> {
    if (deps.config.plaidEnv !== 'sandbox') return errors.notFound();
    const body = await parseJsonBody(req, sandboxTestRequestSchema);
    if (failed(body)) return body.response;
    const item = await loadItem(body.data.itemId);
    if (!item) return errors.notFound();
    const plaid = deps.plaid();
    if (body.data.test === 'reset-login') {
      await plaid.sandboxResetLogin(item.accessToken);
      syncInBackground(body.data.itemId);
    } else {
      await plaid.sandboxFireWebhook(
        item.accessToken,
        body.data.test === 'sync-webhook' ? 'SYNC_UPDATES_AVAILABLE' : 'NEW_ACCOUNTS_AVAILABLE',
      );
    }
    log.info('sandbox.test', { test: body.data.test });
    return json(202, { ok: true });
  }

  async function remove(req: Request): Promise<Response> {
    const body = await parseJsonBody(req, removeItemRequestSchema);
    if (failed(body)) return body.response;
    const id = body.data.itemId;
    // Hold the sync lock so a running sync can't write this bank's data back afterwards.
    const lockKey = `sync:${id}`;
    const token = await deps.locks.acquire(lockKey, SYNC_LOCK_MS, deps.now());
    if (!token) return json(409, { error: 'This bank is syncing. Try again in a minute.' });
    try {
      const item = await loadItem(id);
      if (!item) return errors.notFound();
      const env = tokenEnv(item.accessToken);
      if (env === 'production' && deps.config.plaidEnv === 'sandbox') {
        // A real bank: only Plaid Production can remove it. Deleting it here alone would leave a
        // connection Plaid keeps counting (and, on a paid plan, billing).
        return json(409, {
          error:
            'This bank was linked with Plaid Production. Switch the app back to Production to remove it.',
        });
      }
      if (env === 'sandbox' && deps.config.plaidEnv === 'production') {
        // A Sandbox test bank left behind after switching to Production: Production Plaid has
        // never heard of it and doesn't bill for it, so it is removed here only.
        log.info('link.remove_sandbox_leftover', {});
      } else {
        // Same environment, or a token we can't place: ask Plaid first.
        try {
          // Remove at Plaid first: if this fails, keep everything here so it can be retried
          // (deleting the token locally would leave a bank Plaid still bills for).
          await deps.plaid().removeItem(item.accessToken);
        } catch (error) {
          if (!(error instanceof PlaidApiError) || !ALREADY_GONE.has(error.code)) throw error;
        }
      }
      const txns = (await deps.store.list('txn', txnRecordSchema)).filter(
        (t) => t.data.itemId === id,
      );
      const accounts = (await deps.store.list('account', accountRecordSchema)).filter(
        (a) => a.data.itemId === id,
      );
      await deps.store.delete(
        'txn',
        txns.map((t) => t.id),
      );
      await deps.store.delete(
        'account',
        accounts.map((a) => a.id),
      );
      // The bank record goes last, so an interrupted removal can simply be repeated.
      await deps.store.delete('item', [id]);
      log.info('link.removed', { transactions: txns.length, accounts: accounts.length });
      return json(200, { ok: true });
    } finally {
      await deps.locks.release(lockKey, token);
    }
  }

  return withErrorHandling('plaid-link', async (req) => {
    const action = new URL(req.url).searchParams.get('action');
    // A Map, not an object literal: `?action=toString` must not find an inherited method.
    const actions = new Map<string, (r: Request) => Promise<Response>>([
      ['create', create],
      ['update', update],
      ['exchange', exchange],
      ['reconnected', reconnected],
      ['remove', remove],
      ['sandbox', sandboxTest],
    ]);
    const run = action === null ? undefined : actions.get(action);
    if (!run) return errors.notFound();
    if (req.method !== 'POST') return errors.method('POST');
    if (!hasAllowedOrigin(req, deps.config.allowedOrigins)) return errors.badOrigin();
    if (!(await hasValidSession(req, session))) return errors.unauthorized();
    try {
      return await run(req);
    } catch (error) {
      if (!(error instanceof PlaidApiError)) throw error;
      log.warn('link.plaid_error', { action, code: error.code, type: error.type });
      return bankFailed();
    }
  });
}
