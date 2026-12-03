import { createHash, randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadKeyring } from '../crypto.js';
import { itemRecordId, itemRecordSchema, type ItemRecord } from '../items.js';
import { MemoryLocks } from '../locks.js';
import { MemoryBackend } from '../memoryBackend.js';
import type { PlaidPort, WebhookKey } from '../plaid.js';
import { RecordStore } from '../store.js';
import { makePlaidWebhookHandler } from './plaidWebhook.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const nowSec = Math.floor(NOW.getTime() / 1000);
const KID = 'kid-test';
const PLAID_ITEM = 'plaid-item-webhook-1';
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const ITEM = itemRecordId(ring, PLAID_ITEM);

let privateKey: CryptoKey;
let publicJwk: WebhookKey;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey;
  const jwk = await exportJWK(pair.publicKey);
  publicJwk = {
    alg: 'ES256',
    crv: jwk.crv ?? '',
    kid: KID,
    kty: jwk.kty ?? '',
    x: jwk.x ?? '',
    y: jwk.y ?? '',
    createdAt: nowSec,
    expiredAt: null,
  };
});

let store: RecordStore;
let background: Promise<unknown>[];
let syncCalls: (string | null)[];
let handler: ReturnType<typeof makePlaidWebhookHandler>;
let logged: string[];

function item(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    plaidItemId: PLAID_ITEM,
    accessToken: 'access-sandbox-webhook',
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

beforeEach(async () => {
  store = new RecordStore(new MemoryBackend(), ring, () => NOW);
  await store.put('item', { id: ITEM, data: item() });
  background = [];
  syncCalls = [];
  const plaid: Partial<PlaidPort> = {
    syncTransactions: (_token, cursor) => {
      syncCalls.push(cursor);
      return Promise.resolve({
        added: [],
        modified: [],
        removed: [],
        nextCursor: 'c1',
        hasMore: false,
      });
    },
    getAccounts: () => Promise.resolve([]),
  };
  handler = makePlaidWebhookHandler({
    store,
    ring,
    plaid: () => plaid as PlaidPort,
    locks: new MemoryLocks(),
    now: () => NOW,
    getKey: () => Promise.resolve(publicJwk),
    background: (task) => background.push(task),
  });
  logged = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function signed(payload: object, opts: { tamper?: boolean } = {}) {
  const body = JSON.stringify(payload);
  const hash = createHash('sha256').update(body).digest('hex');
  const jwt = await new SignJWT({ request_body_sha256: hash })
    .setProtectedHeader({ alg: 'ES256', kid: KID, typ: 'JWT' })
    .setIssuedAt(nowSec)
    .sign(privateKey);
  return new Request('https://finance.example.test/api/plaid-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'plaid-verification': jwt },
    body: opts.tamper ? body.replace('SYNC', 'SINK') : body,
  });
}

const getItem = () => store.get('item', ITEM, itemRecordSchema);

describe('plaid webhook', () => {
  it('rejects an unverified request without acting on it', async () => {
    const req = new Request('https://finance.example.test/api/plaid-webhook', {
      method: 'POST',
      body: JSON.stringify({ webhook_type: 'ITEM', webhook_code: 'ERROR', item_id: PLAID_ITEM }),
    });
    expect((await handler(req)).status).toBe(401);
    expect(await getItem()).toMatchObject({ status: 'ok' });
  });

  it('rejects a body changed after signing', async () => {
    const req = await signed(
      { webhook_type: 'TRANSACTIONS', webhook_code: 'SYNC_UPDATES_AVAILABLE', item_id: PLAID_ITEM },
      { tamper: true },
    );
    expect((await handler(req)).status).toBe(401);
    expect(background).toHaveLength(0);
  });

  it('starts a background sync on SYNC_UPDATES_AVAILABLE and answers at once', async () => {
    const res = await handler(
      await signed({
        webhook_type: 'TRANSACTIONS',
        webhook_code: 'SYNC_UPDATES_AVAILABLE',
        item_id: PLAID_ITEM,
      }),
    );
    expect(res.status).toBe(200);
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(syncCalls).toEqual([null]);
    expect(await getItem()).toMatchObject({ cursor: 'c1' });
  });

  it('marks the bank for reconnecting on an ITEM_LOGIN_REQUIRED error', async () => {
    await handler(
      await signed({
        webhook_type: 'ITEM',
        webhook_code: 'ERROR',
        item_id: PLAID_ITEM,
        error: { error_code: 'ITEM_LOGIN_REQUIRED', error_type: 'ITEM_ERROR' },
      }),
    );
    expect(await getItem()).toMatchObject({
      status: 'login_required',
      lastErrorCode: 'ITEM_LOGIN_REQUIRED',
    });
  });

  it.each(['PENDING_EXPIRATION', 'PENDING_DISCONNECT', 'USER_PERMISSION_REVOKED'])(
    'marks the bank for reconnecting on %s',
    async (code) => {
      await handler(
        await signed({ webhook_type: 'ITEM', webhook_code: code, item_id: PLAID_ITEM }),
      );
      expect(await getItem()).toMatchObject({ status: 'login_required' });
    },
  );

  it('clears the status and syncs on LOGIN_REPAIRED', async () => {
    await store.put('item', {
      id: ITEM,
      data: item({ status: 'login_required', lastErrorCode: 'X' }),
    });
    await handler(
      await signed({ webhook_type: 'ITEM', webhook_code: 'LOGIN_REPAIRED', item_id: PLAID_ITEM }),
    );
    await Promise.all(background);
    expect(await getItem()).toMatchObject({ status: 'ok', lastErrorCode: null });
    expect(syncCalls).toHaveLength(1);
  });

  it('flags new accounts', async () => {
    await handler(
      await signed({
        webhook_type: 'ITEM',
        webhook_code: 'NEW_ACCOUNTS_AVAILABLE',
        item_id: PLAID_ITEM,
      }),
    );
    expect(await getItem()).toMatchObject({ newAccountsAvailable: true });
  });

  it('acknowledges a bank it does not know, and does nothing else', async () => {
    const res = await handler(
      await signed({
        webhook_type: 'TRANSACTIONS',
        webhook_code: 'SYNC_UPDATES_AVAILABLE',
        item_id: 'someone-else',
      }),
    );
    expect(res.status).toBe(200);
    expect(background).toHaveLength(0);
  });

  it.each(['INITIAL_UPDATE', 'HISTORICAL_UPDATE', 'DEFAULT_UPDATE', 'TRANSACTIONS_REMOVED'])(
    'also syncs on the older TRANSACTIONS code %s (history can land after the first sync)',
    async (code) => {
      const res = await handler(
        await signed({ webhook_type: 'TRANSACTIONS', webhook_code: code, item_id: PLAID_ITEM }),
      );
      expect(res.status).toBe(200);
      expect(background).toHaveLength(1);
    },
  );

  it('acknowledges other webhook codes without acting', async () => {
    const res = await handler(
      await signed({
        webhook_type: 'TRANSACTIONS',
        webhook_code: 'RECURRING_TRANSACTIONS_UPDATE',
        item_id: PLAID_ITEM,
      }),
    );
    expect(res.status).toBe(200);
    expect(background).toHaveLength(0);
  });

  it('never writes the payload or Plaid ids to the logs', async () => {
    await handler(
      await signed({
        webhook_type: 'ITEM',
        webhook_code: 'ERROR',
        item_id: PLAID_ITEM,
        error: { error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'secret detail' },
      }),
    );
    const all = logged.join('\n');
    expect(all).toContain('webhook.handled');
    expect(all).not.toContain(PLAID_ITEM);
    expect(all).not.toContain('secret detail');
  });

  it('accepts POST only', async () => {
    const res = await handler(new Request('https://finance.example.test/api/plaid-webhook'));
    expect(res.status).toBe(405);
  });
});
