import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountRecordSchema, txnRecordSchema } from '../../../src/lib/plaidSchemas.js';
import { loadKeyring } from '../crypto.js';
import { itemRecordId, itemRecordSchema, type ItemRecord } from '../items.js';
import { MemoryLocks } from '../locks.js';
import { MemoryBackend } from '../memoryBackend.js';
import { PlaidApiError, type PlaidPort } from '../plaid.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { RecordStore } from '../store.js';
import { SYNC_LOCK_MS } from '../sync.js';
import { makePlaidLinkHandler, tokenEnv } from './plaidLink.js';

const ORIGIN = 'https://finance.example.test';
const NOW = new Date('2026-11-23T12:00:00Z');
const ACCESS = 'access-sandbox-5a1e-secret-token';
const PLAID_ITEM = 'plaid-item-xyz789';
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const secret = randomBytes(32);
const ITEM = itemRecordId(ring, PLAID_ITEM);

function fakePlaid(): { [K in keyof PlaidPort]: ReturnType<typeof vi.fn<PlaidPort[K]>> } {
  return {
    createLinkToken: vi.fn<PlaidPort['createLinkToken']>(() =>
      Promise.resolve({ linkToken: 'link-sandbox-abc', expiration: '2026-11-23T16:00:00Z' }),
    ),
    exchangePublicToken: vi.fn<PlaidPort['exchangePublicToken']>(() =>
      Promise.resolve({ accessToken: ACCESS, itemId: PLAID_ITEM }),
    ),
    getItem: vi.fn<PlaidPort['getItem']>(() =>
      Promise.resolve({
        itemId: PLAID_ITEM,
        institutionId: 'ins_109508',
        institutionName: 'First Platypus Bank',
      }),
    ),
    syncTransactions: vi.fn<PlaidPort['syncTransactions']>(() =>
      Promise.resolve({ added: [], modified: [], removed: [], nextCursor: 'c1', hasMore: false }),
    ),
    getAccounts: vi.fn<PlaidPort['getAccounts']>(() => Promise.resolve([])),
    removeItem: vi.fn<PlaidPort['removeItem']>(() => Promise.resolve()),
    getWebhookKey: vi.fn<PlaidPort['getWebhookKey']>(() => Promise.reject(new Error('unused'))),
    sandboxFireWebhook: vi.fn<PlaidPort['sandboxFireWebhook']>(() => Promise.resolve()),
    sandboxResetLogin: vi.fn<PlaidPort['sandboxResetLogin']>(() => Promise.resolve()),
  };
}

let store: RecordStore;
let plaid: ReturnType<typeof fakePlaid>;
let locks: MemoryLocks;
let background: Promise<unknown>[];
let handler: ReturnType<typeof makePlaidLinkHandler>;
let cookie: string;
let plaidEnv: 'sandbox' | 'production' = 'sandbox';

beforeEach(async () => {
  plaidEnv = 'sandbox';
  store = new RecordStore(new MemoryBackend(), ring, () => NOW);
  plaid = fakePlaid();
  locks = new MemoryLocks();
  background = [];
  handler = makePlaidLinkHandler({
    config: {
      sessionSecret: secret,
      allowedOrigins: [ORIGIN],
      webhookUrl: `${ORIGIN}/api/plaid-webhook`,
      plaidEnv,
    },
    store,
    ring,
    plaid: () => plaid,
    locks,
    now: () => NOW,
    background: (task) => background.push(task),
  });
  cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, NOW)}`;
});

function post(
  action: string,
  body: unknown = {},
  init: { cookie?: string | null; origin?: string } = {},
) {
  const headers = new Headers({
    'content-type': 'application/json',
    origin: init.origin ?? ORIGIN,
  });
  if (init.cookie !== null) headers.set('cookie', init.cookie ?? cookie);
  return new Request(`${ORIGIN}/api/plaid-link?action=${action}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

/** Responses must never carry an access token, a Plaid item id or a public token. */
async function bodyOf(res: Response): Promise<unknown> {
  const text = await res.text();
  expect(text).not.toContain(ACCESS);
  expect(text).not.toContain(PLAID_ITEM);
  expect(text).not.toMatch(/access-(sandbox|production)-/);
  expect(text).not.toMatch(/public-(sandbox|production)-/);
  return JSON.parse(text) as unknown;
}

function item(overrides: Partial<ItemRecord> = {}): ItemRecord {
  return {
    plaidItemId: PLAID_ITEM,
    accessToken: ACCESS,
    institutionId: 'ins_109508',
    institutionName: 'First Platypus Bank',
    cursor: 'c9',
    status: 'login_required',
    newAccountsAvailable: true,
    linkedAt: NOW.toISOString(),
    lastSyncAt: null,
    lastErrorCode: 'ITEM_LOGIN_REQUIRED',
    ...overrides,
  };
}

describe('access control', () => {
  it('requires a session', async () => {
    expect((await handler(post('create', {}, { cookie: null }))).status).toBe(401);
    expect(plaid.createLinkToken).not.toHaveBeenCalled();
  });

  it('requires our own origin', async () => {
    expect((await handler(post('create', {}, { origin: 'https://evil.example' }))).status).toBe(
      403,
    );
  });

  it('accepts POST only and unknown actions are not found, including inherited names', async () => {
    const get = new Request(`${ORIGIN}/api/plaid-link?action=create`, { headers: { cookie } });
    expect((await handler(get)).status).toBe(405);
    expect((await handler(post('toString'))).status).toBe(404);
    expect((await handler(post('nope'))).status).toBe(404);
  });
});

describe('create', () => {
  it('returns a link token for Transactions with our webhook URL', async () => {
    const res = await handler(post('create'));
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toEqual({
      linkToken: 'link-sandbox-abc',
      expiration: '2026-11-23T16:00:00Z',
    });
    expect(plaid.createLinkToken).toHaveBeenCalledWith({
      webhookUrl: `${ORIGIN}/api/plaid-webhook`,
    });
  });
});

describe('OAuth redirect', () => {
  it('passes the configured return page to new links and reconnects', async () => {
    await store.put('item', { id: ITEM, data: item() });
    handler = makePlaidLinkHandler({
      config: {
        sessionSecret: secret,
        allowedOrigins: [ORIGIN],
        webhookUrl: `${ORIGIN}/api/plaid-webhook`,
        redirectUri: `${ORIGIN}/oauth-return`,
        plaidEnv,
      },
      store,
      ring,
      plaid: () => plaid,
      locks,
      now: () => NOW,
      background: (task) => background.push(task),
    });
    await bodyOf(await handler(post('create')));
    await bodyOf(await handler(post('update', { itemId: ITEM })));
    expect(plaid.createLinkToken).toHaveBeenNthCalledWith(1, {
      webhookUrl: `${ORIGIN}/api/plaid-webhook`,
      redirectUri: `${ORIGIN}/oauth-return`,
    });
    expect(plaid.createLinkToken).toHaveBeenNthCalledWith(2, {
      webhookUrl: `${ORIGIN}/api/plaid-webhook`,
      accessToken: ACCESS,
      redirectUri: `${ORIGIN}/oauth-return`,
    });
  });
});

describe('exchange', () => {
  it('stores the access token encrypted, returns only our id, and starts a sync', async () => {
    const res = await handler(post('exchange', { publicToken: 'public-sandbox-1234abcd-5678' }));
    expect(res.status).toBe(200);
    expect(await bodyOf(res)).toEqual({
      itemId: ITEM,
      institutionName: 'First Platypus Bank',
      duplicate: false,
    });
    const stored = await store.get('item', ITEM, itemRecordSchema);
    expect(stored).toMatchObject({ accessToken: ACCESS, cursor: null, status: 'ok' });
    await Promise.all(background);
    expect(plaid.syncTransactions).toHaveBeenCalledWith(ACCESS, null);
  });

  describe('a second link to the same bank', () => {
    const OTHER = 'other-item-record-id';
    const plaidAccount = (mask: string | null, subtype = 'checking') => ({
      accountId: `acc-${mask ?? 'none'}`,
      name: 'Checking',
      officialName: null,
      mask,
      type: 'depository',
      subtype,
      current: 10,
      available: null,
      limit: null,
      isoCurrencyCode: 'USD',
    });
    beforeEach(async () => {
      await store.put('item', { id: OTHER, data: item({ plaidItemId: 'p2' }) });
      await store.put('account', {
        id: 'acctEXISTINGAAAAAAAAAA',
        data: accountRecordSchema.parse({
          itemId: OTHER,
          plaid: {
            name: 'Checking',
            officialName: null,
            mask: '1111',
            type: 'depository',
            subtype: 'checking',
            currentCents: 1000,
            availableCents: null,
            limitCents: null,
            currency: 'USD',
          },
          user: { hidden: false },
          closed: false,
        }),
      });
    });
    const exchange = async () =>
      bodyOf(await handler(post('exchange', { publicToken: 'public-sandbox-1234abcd-5678' })));

    it("isn't a duplicate when it's someone else's accounts at that bank", async () => {
      plaid.getAccounts.mockResolvedValueOnce([plaidAccount('2222'), plaidAccount(null)]);
      expect(await exchange()).toMatchObject({ duplicate: false });
    });

    it('is a duplicate when an account matches one already linked', async () => {
      plaid.getAccounts.mockResolvedValueOnce([plaidAccount('2222'), plaidAccount('1111')]);
      expect(await exchange()).toMatchObject({ duplicate: true });
    });

    it('matches on type too, and stays quiet when Plaid cannot list accounts', async () => {
      plaid.getAccounts.mockResolvedValueOnce([plaidAccount('1111', 'savings')]);
      expect(await exchange()).toMatchObject({ duplicate: false });
      plaid.getAccounts.mockRejectedValueOnce(
        new PlaidApiError('INTERNAL_SERVER_ERROR', 'API_ERROR'),
      );
      expect(await exchange()).toMatchObject({ duplicate: false });
    });
  });

  it('rejects something that is not a public token', async () => {
    const res = await handler(post('exchange', { publicToken: 'access-sandbox-stolen' }));
    expect(res.status).toBe(422);
    expect(plaid.exchangePublicToken).not.toHaveBeenCalled();
  });

  it('answers a Plaid failure with a generic message', async () => {
    plaid.exchangePublicToken.mockRejectedValueOnce(
      new PlaidApiError('INVALID_PUBLIC_TOKEN', 'INVALID_INPUT'),
    );
    const res = await handler(post('exchange', { publicToken: 'public-sandbox-1234abcd-5678' }));
    expect(res.status).toBe(502);
    expect(await bodyOf(res)).toEqual({ error: 'The bank connection failed. Try again.' });
  });
});

describe('update and reconnected', () => {
  beforeEach(async () => {
    await store.put('item', { id: ITEM, data: item() });
  });

  it('creates an update-mode token from the stored access token, looked up by our id', async () => {
    const res = await handler(post('update', { itemId: ITEM, accountSelection: true }));
    expect(res.status).toBe(200);
    await bodyOf(res);
    expect(plaid.createLinkToken).toHaveBeenCalledWith({
      webhookUrl: `${ORIGIN}/api/plaid-webhook`,
      accessToken: ACCESS,
      accountSelection: true,
    });
  });

  it('returns 404 for a bank that does not exist', async () => {
    const res = await handler(post('update', { itemId: 'AAAAAAAAAAAAAAAAAAAAAA' }));
    expect(res.status).toBe(404);
  });

  it('after reconnecting, clears the new-accounts flag and syncs, which clears the status', async () => {
    const res = await handler(post('reconnected', { itemId: ITEM }));
    expect(res.status).toBe(202);
    await Promise.all(background);
    expect(await store.get('item', ITEM, itemRecordSchema)).toMatchObject({
      newAccountsAvailable: false,
      status: 'ok',
      lastErrorCode: null,
    });
  });
});

describe('remove', () => {
  beforeEach(async () => {
    await store.put('item', { id: ITEM, data: item({ status: 'ok' }) });
    await store.put('item', { id: 'keep-item-record-id', data: item({ plaidItemId: 'keep' }) });
    const txn = (itemId: string) => ({
      itemId,
      plaid: {
        accountId: 'acct',
        date: '2026-11-20',
        authorizedDate: null,
        name: 'x',
        merchant: null,
        cents: -1,
        currency: 'USD',
        pending: false,
        category: null,
        categoryDetailed: null,
      },
      user: {},
    });
    await store.putMany('txn', [
      { id: 'gone-txn', data: txn(ITEM), month: '2026-11' },
      { id: 'kept-txn', data: txn('keep-item-record-id'), month: '2026-11' },
    ]);
    const acct = (itemId: string) => ({
      itemId,
      plaid: {
        name: 'Checking',
        officialName: null,
        mask: '0000',
        type: 'depository',
        subtype: 'checking',
        currentCents: 0,
        availableCents: 0,
        limitCents: null,
        currency: 'USD',
      },
      user: { hidden: false },
      closed: false,
    });
    await store.putMany('account', [
      { id: 'gone-acct', data: acct(ITEM) },
      { id: 'kept-acct', data: acct('keep-item-record-id') },
    ]);
  });

  it('requires an explicit confirmation', async () => {
    expect((await handler(post('remove', { itemId: ITEM }))).status).toBe(422);
    expect(plaid.removeItem).not.toHaveBeenCalled();
  });

  it("removes the bank at Plaid, then only that bank's accounts and transactions", async () => {
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(200);
    expect(plaid.removeItem).toHaveBeenCalledWith(ACCESS);
    expect(await store.get('item', ITEM, itemRecordSchema)).toBeNull();
    expect((await store.list('txn', txnRecordSchema)).map((t) => t.id)).toEqual(['kept-txn']);
    expect((await store.list('account', accountRecordSchema)).map((a) => a.id)).toEqual([
      'kept-acct',
    ]);
  });

  it('removes a bank linked under the other Plaid environment here only, without asking Plaid', async () => {
    // A Sandbox test bank left behind after switching to Production: Production Plaid has never
    // heard of it (and doesn't bill for it), so asking would fail and leave it stuck.
    handler = makePlaidLinkHandler({
      config: {
        sessionSecret: secret,
        allowedOrigins: [ORIGIN],
        webhookUrl: `${ORIGIN}/api/plaid-webhook`,
        plaidEnv: 'production',
      },
      store,
      ring,
      plaid: () => plaid,
      locks,
      now: () => NOW,
      background: (task) => background.push(task),
    });
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(200);
    expect(plaid.removeItem).not.toHaveBeenCalled();
    expect(await store.get('item', ITEM, itemRecordSchema)).toBeNull();
    expect((await store.list('txn', txnRecordSchema)).map((t) => t.id)).toEqual(['kept-txn']);
  });

  it('refuses to drop a real bank while the app is on Sandbox, so Plaid never keeps billing it', async () => {
    await store.put('item', {
      id: ITEM,
      data: item({ status: 'ok', accessToken: 'access-production-real-bank' }),
    });
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error:
        'This bank was linked with Plaid Production. Switch the app back to Production to remove it.',
    });
    expect(plaid.removeItem).not.toHaveBeenCalled();
    expect(await store.get('item', ITEM, itemRecordSchema)).not.toBeNull();
  });

  it('keeps everything if Plaid fails, so removal can be retried', async () => {
    plaid.removeItem.mockRejectedValueOnce(new PlaidApiError('INTERNAL_SERVER_ERROR', 'API_ERROR'));
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(502);
    expect(await store.get('item', ITEM, itemRecordSchema)).not.toBeNull();
    expect((await store.list('txn', txnRecordSchema)).map((t) => t.id)).toContain('gone-txn');
  });

  it('finishes the removal when Plaid says the bank is already gone', async () => {
    plaid.removeItem.mockRejectedValueOnce(new PlaidApiError('ITEM_NOT_FOUND', 'ITEM_ERROR'));
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(200);
    expect(await store.get('item', ITEM, itemRecordSchema)).toBeNull();
  });

  it('waits for a running sync instead of racing it', async () => {
    await locks.acquire(`sync:${ITEM}`, SYNC_LOCK_MS, NOW);
    const res = await handler(post('remove', { itemId: ITEM, confirm: true }));
    expect(res.status).toBe(409);
    expect(plaid.removeItem).not.toHaveBeenCalled();
  });
});

describe('sandbox test actions', () => {
  beforeEach(async () => {
    await store.put('item', { id: ITEM, data: item({ status: 'ok', cursor: null }) });
  });

  it('fires a sync webhook for the bank, using its stored token', async () => {
    const res = await handler(post('sandbox', { itemId: ITEM, test: 'sync-webhook' }));
    expect(res.status).toBe(202);
    await bodyOf(res);
    expect(plaid.sandboxFireWebhook).toHaveBeenCalledWith(ACCESS, 'SYNC_UPDATES_AVAILABLE');
  });

  it('forces a reconnect, then syncs so the status is recorded', async () => {
    plaid.syncTransactions.mockRejectedValueOnce(
      new PlaidApiError('ITEM_LOGIN_REQUIRED', 'ITEM_ERROR'),
    );
    const res = await handler(post('sandbox', { itemId: ITEM, test: 'reset-login' }));
    expect(res.status).toBe(202);
    expect(plaid.sandboxResetLogin).toHaveBeenCalledWith(ACCESS);
    await Promise.all(background);
    expect(await store.get('item', ITEM, itemRecordSchema)).toMatchObject({
      status: 'login_required',
    });
  });

  it('does not exist outside Sandbox', async () => {
    plaidEnv = 'production';
    handler = makePlaidLinkHandler({
      config: {
        sessionSecret: secret,
        allowedOrigins: [ORIGIN],
        webhookUrl: `${ORIGIN}/api/plaid-webhook`,
        plaidEnv,
      },
      store,
      ring,
      plaid: () => plaid,
      locks,
      now: () => NOW,
      background: (task) => background.push(task),
    });
    const res = await handler(post('sandbox', { itemId: ITEM, test: 'reset-login' }));
    expect(res.status).toBe(404);
    expect(plaid.sandboxResetLogin).not.toHaveBeenCalled();
  });

  it('still needs a session', async () => {
    const res = await handler(
      post('sandbox', { itemId: ITEM, test: 'sync-webhook' }, { cookie: null }),
    );
    expect(res.status).toBe(401);
  });
});

describe('tokenEnv', () => {
  it('reads the environment from the token prefix, and anything else is unknown', () => {
    expect(tokenEnv('access-sandbox-abc')).toBe('sandbox');
    expect(tokenEnv('access-production-abc')).toBe('production');
    expect(tokenEnv('access-development-abc')).toBe('unknown');
    expect(tokenEnv('')).toBe('unknown');
  });
});
