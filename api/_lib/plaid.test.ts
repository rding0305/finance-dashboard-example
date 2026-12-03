import { describe, expect, it, vi } from 'vitest';
import {
  makePlaidPort,
  parsePlaidConfig,
  parseRedirectUri,
  PlaidApiError,
  type LegacyApi,
} from './plaid.js';

function fakeApi(overrides: Partial<LegacyApi> = {}): LegacyApi {
  const unused = () => Promise.reject(new Error('not stubbed'));
  return {
    linkTokenCreate: unused,
    itemPublicTokenExchange: unused,
    itemGet: unused,
    transactionsSync: unused,
    accountsGet: unused,
    itemRemove: unused,
    webhookVerificationKeyGet: unused,
    sandboxItemFireWebhook: unused,
    sandboxItemResetLogin: unused,
    ...overrides,
  };
}

describe('parsePlaidConfig', () => {
  const keys = { PLAID_CLIENT_ID: 'client', PLAID_SECRET: 'secret-value' };

  it('defaults to Sandbox', () => {
    expect(parsePlaidConfig(keys).env).toBe('sandbox');
  });

  it('uses Production only when asked for exactly', () => {
    expect(parsePlaidConfig({ ...keys, PLAID_ENV: 'production' }).env).toBe('production');
  });

  it('refuses an unknown environment instead of guessing', () => {
    expect(() => parsePlaidConfig({ ...keys, PLAID_ENV: 'development' })).toThrow(/PLAID_ENV/);
    expect(() => parsePlaidConfig({ ...keys, PLAID_ENV: 'Production' })).toThrow(/PLAID_ENV/);
  });

  it('names missing keys without echoing values', () => {
    let message = '';
    try {
      parsePlaidConfig({ PLAID_SECRET: 'secret-value' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/PLAID_CLIENT_ID/);
    expect(message).not.toContain('secret-value');
  });
});

describe('createLinkToken', () => {
  it('asks only for Transactions with 730 days of history and a fixed user id', async () => {
    const linkTokenCreate = vi.fn(() =>
      Promise.resolve({
        data: { link_token: 'link-sandbox-1', expiration: '2026-11-23T16:00:00Z' },
      }),
    );
    const port = makePlaidPort(fakeApi({ linkTokenCreate }));
    await port.createLinkToken({ webhookUrl: 'https://app.example/api/plaid-webhook' });
    expect(linkTokenCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        products: ['transactions'],
        transactions: { days_requested: 730 },
        user: { client_user_id: 'household' },
        webhook: 'https://app.example/api/plaid-webhook',
      }),
    );
  });

  it('uses update mode with the stored token and no products when reconnecting', async () => {
    const linkTokenCreate = vi.fn<LegacyApi['linkTokenCreate']>(() =>
      Promise.resolve({ data: { link_token: 'link-1', expiration: 'x' } }),
    );
    const port = makePlaidPort(fakeApi({ linkTokenCreate }));
    await port.createLinkToken({
      webhookUrl: 'https://app.example/w',
      accessToken: 'access-sandbox-1',
      accountSelection: true,
    });
    const req = linkTokenCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(req['access_token']).toBe('access-sandbox-1');
    expect(req['products']).toBeUndefined();
    expect(req['update']).toEqual({ account_selection_enabled: true });
  });
});

describe('OAuth redirect', () => {
  it('sends redirect_uri only when one is configured, for new links and reconnects', async () => {
    const linkTokenCreate = vi.fn<LegacyApi['linkTokenCreate']>(() =>
      Promise.resolve({ data: { link_token: 'link-1', expiration: 'x' } }),
    );
    const port = makePlaidPort(fakeApi({ linkTokenCreate }));
    await port.createLinkToken({ webhookUrl: 'https://app.example/w' });
    await port.createLinkToken({
      webhookUrl: 'https://app.example/w',
      redirectUri: 'https://app.example/oauth-return',
    });
    await port.createLinkToken({
      webhookUrl: 'https://app.example/w',
      accessToken: 'access-sandbox-1',
      redirectUri: 'https://app.example/oauth-return',
    });
    const reqs = linkTokenCreate.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(reqs[0]).not.toHaveProperty('redirect_uri');
    expect(reqs[1]?.['redirect_uri']).toBe('https://app.example/oauth-return');
    expect(reqs[2]?.['redirect_uri']).toBe('https://app.example/oauth-return');
  });
});

describe('parseRedirectUri', () => {
  const origins = ['https://app.example', 'http://localhost:3000'];

  it('accepts our own /oauth-return page on an allowed origin', () => {
    expect(parseRedirectUri('https://app.example/oauth-return', origins)).toBe(
      'https://app.example/oauth-return',
    );
    expect(parseRedirectUri(' http://localhost:3000/oauth-return ', origins)).toBe(
      'http://localhost:3000/oauth-return',
    );
  });

  it('ignores an unset, foreign, plain-http, mis-pathed or query-carrying address', () => {
    for (const raw of [
      undefined,
      '',
      'https://evil.example/oauth-return',
      'http://app.example/oauth-return',
      'https://app.example/other',
      'https://app.example/oauth-return?x=1',
      'https://app.example/oauth-return#x',
      'not a url',
    ]) {
      expect(parseRedirectUri(raw, origins)).toBeNull();
    }
  });
});

describe('errors', () => {
  it('keeps only the Plaid code and type, never the request (which holds the secret)', async () => {
    // Shaped like an axios error: the request config (with the secret header) rides along.
    const sdkError = Object.assign(new Error('Request failed with status code 400'), {
      config: { headers: { 'PLAID-SECRET': 'super-secret' } },
      response: {
        status: 400,
        data: { error_type: 'ITEM_ERROR', error_code: 'ITEM_LOGIN_REQUIRED' },
      },
    });
    const port = makePlaidPort(fakeApi({ accountsGet: () => Promise.reject(sdkError) }));
    const error = await port.getAccounts('access-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlaidApiError);
    expect(error).toMatchObject({ code: 'ITEM_LOGIN_REQUIRED', type: 'ITEM_ERROR' });
    expect(JSON.stringify(error)).not.toContain('super-secret');
    expect(Object.keys(error as object)).not.toContain('config');
  });

  it('reports a network failure without a Plaid body', async () => {
    const port = makePlaidPort(
      fakeApi({ accountsGet: () => Promise.reject(new Error('ECONNRESET')) }),
    );
    await expect(port.getAccounts('a')).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('rejects a response that does not have the expected shape', async () => {
    const port = makePlaidPort(
      fakeApi({ accountsGet: () => Promise.resolve({ data: { accounts: [{ nope: 1 }] } }) }),
    );
    await expect(port.getAccounts('a')).rejects.toMatchObject({ code: 'UNEXPECTED_RESPONSE' });
  });
});

describe('getAccounts', () => {
  it('tidies a name with broken characters and the last digits already in it', async () => {
    const port = makePlaidPort(
      fakeApi({
        accountsGet: () =>
          Promise.resolve({
            data: {
              accounts: [
                {
                  account_id: 'acc-1',
                  name: 'WELLS FARGO REWARDS VISA�� CARD ...4321',
                  official_name: null,
                  mask: '4321',
                  type: 'credit',
                  subtype: 'credit card',
                  balances: {
                    current: 62.6,
                    available: null,
                    limit: null,
                    iso_currency_code: 'USD',
                  },
                },
              ],
            },
          }),
      }),
    );
    const [account] = await port.getAccounts('access-1');
    expect(account?.name).toBe('WELLS FARGO REWARDS VISA CARD');
  });
});

describe('syncTransactions', () => {
  it('maps a page to camelCase and removed ids', async () => {
    const transactionsSync = vi.fn(() =>
      Promise.resolve({
        data: {
          added: [
            {
              transaction_id: 't1',
              account_id: 'a1',
              amount: 4.5,
              iso_currency_code: 'USD',
              unofficial_currency_code: null,
              date: '2026-11-20',
              authorized_date: null,
              name: 'Coffee',
              merchant_name: null,
              pending: true,
              pending_transaction_id: null,
              personal_finance_category: {
                primary: 'FOOD_AND_DRINK',
                detailed: 'FOOD_AND_DRINK_COFFEE',
              },
            },
          ],
          modified: [],
          removed: [{ transaction_id: 'gone', account_id: 'a1' }],
          next_cursor: 'cursor-2',
          has_more: false,
          accounts: [],
          transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE',
          request_id: 'r',
        },
      }),
    );
    const port = makePlaidPort(fakeApi({ transactionsSync }));
    const page = await port.syncTransactions('access-1', null);
    expect(page.added[0]).toMatchObject({ transactionId: 't1', amount: 4.5, pending: true });
    expect(page.removed).toEqual(['gone']);
    expect(page).toMatchObject({ nextCursor: 'cursor-2', hasMore: false });
    expect(transactionsSync).toHaveBeenCalledWith(
      expect.not.objectContaining({ cursor: expect.anything() as unknown }),
    );
  });
});

describe('sandbox helpers', () => {
  it('fires a transactions webhook with the right type, and fails if Plaid did not fire it', async () => {
    const sandboxItemFireWebhook = vi.fn<LegacyApi['sandboxItemFireWebhook']>(() =>
      Promise.resolve({ data: { webhook_fired: true } }),
    );
    const port = makePlaidPort(fakeApi({ sandboxItemFireWebhook }));
    await port.sandboxFireWebhook('access-1', 'SYNC_UPDATES_AVAILABLE');
    expect(sandboxItemFireWebhook).toHaveBeenCalledWith({
      access_token: 'access-1',
      webhook_type: 'TRANSACTIONS',
      webhook_code: 'SYNC_UPDATES_AVAILABLE',
    });
    sandboxItemFireWebhook.mockResolvedValueOnce({ data: { webhook_fired: false } });
    await expect(
      port.sandboxFireWebhook('access-1', 'NEW_ACCOUNTS_AVAILABLE'),
    ).rejects.toMatchObject({
      code: 'WEBHOOK_NOT_FIRED',
    });
    expect(sandboxItemFireWebhook).toHaveBeenLastCalledWith(
      expect.objectContaining({ webhook_type: 'ITEM', webhook_code: 'NEW_ACCOUNTS_AVAILABLE' }),
    );
  });
});
