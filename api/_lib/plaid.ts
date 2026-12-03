/**
 * The Plaid boundary. Everything else talks to Plaid through the small `PlaidPort` interface, so
 * tests use a fake and never reach Plaid.
 *
 * Read-only: only the Transactions product is requested. Responses are validated before use, and
 * errors are reduced to Plaid's code and type, because the SDK's own error object carries the
 * request headers, which include the secret.
 *
 * Uses the SDK's `plaid/legacy` client (the long-standing API). Version 51 introduced a rewritten
 * client; moving to it only touches this file.
 */
import { Configuration, CountryCode, PlaidApi, PlaidEnvironments, Products } from 'plaid/legacy';
import { z } from 'zod';
import { cleanAccountName } from '../../src/lib/accountNames.js';
import type { PlaidTransaction } from '../../src/lib/txnMapping.js';

export type PlaidEnvName = 'sandbox' | 'production';

export interface PlaidConfig {
  env: PlaidEnvName;
  clientId: string;
  secret: string;
}

/** Read Plaid settings. Sandbox unless PLAID_ENV is exactly "production". */
export function parsePlaidConfig(env: Readonly<Record<string, string | undefined>>): PlaidConfig {
  const name = env['PLAID_ENV'] ?? 'sandbox';
  if (name !== 'sandbox' && name !== 'production') {
    throw new Error('PLAID_ENV must be "sandbox" or "production"');
  }
  const bad = ['PLAID_CLIENT_ID', 'PLAID_SECRET'].filter((k) => !env[k]?.trim());
  if (bad.length > 0)
    throw new Error(`Invalid or missing environment variables: ${bad.join(', ')}`);
  return { env: name, clientId: env['PLAID_CLIENT_ID'] ?? '', secret: env['PLAID_SECRET'] ?? '' };
}

/** The page a bank's own sign-in returns to (src/features/banks/OAuthReturnPage.tsx). */
export const OAUTH_RETURN_PATH = '/oauth-return';

/**
 * PLAID_REDIRECT_URI, if it is exactly our return page on one of our own origins (https, or http
 * on localhost for Sandbox). Anything else is ignored, so Link falls back to opening the bank in a
 * pop-up. Plaid refuses a link token whose redirect_uri isn't on the Dashboard's allowed list, so
 * this stays unset until the address is registered there.
 */
export function parseRedirectUri(
  raw: string | undefined,
  allowedOrigins: readonly string[],
): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const secure =
    url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  const exact =
    url.pathname === OAUTH_RETURN_PATH && !url.search && !url.hash && !value.includes('#');
  return secure && exact && allowedOrigins.includes(url.origin)
    ? `${url.origin}${OAUTH_RETURN_PATH}`
    : null;
}

/** A Plaid failure, reduced to what is safe to log and act on. */
export class PlaidApiError extends Error {
  constructor(
    readonly code: string,
    readonly type: string,
  ) {
    super(`Plaid error ${type}/${code}`);
    this.name = 'PlaidApiError';
  }
}

/** Item error codes that mean the person must reconnect the bank in Link (update mode). */
export const RECONNECT_CODES: ReadonlySet<string> = new Set([
  'ITEM_LOGIN_REQUIRED',
  'PENDING_EXPIRATION',
  'PENDING_DISCONNECT',
  'USER_PERMISSION_REVOKED',
  'ACCESS_NOT_GRANTED',
]);

export interface PlaidAccount {
  accountId: string;
  name: string;
  officialName: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  /** Dollars as Plaid reports them; converted to cents by the caller. */
  current: number | null;
  available: number | null;
  limit: number | null;
  isoCurrencyCode: string | null;
}

export interface SyncPage {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  /** Plaid transaction ids that no longer exist. */
  removed: string[];
  nextCursor: string;
  hasMore: boolean;
}

export interface WebhookKey {
  alg: string;
  crv: string;
  kid: string;
  kty: string;
  x: string;
  y: string;
  createdAt: number;
  expiredAt: number | null;
}

export interface LinkTokenOptions {
  webhookUrl: string;
  /** Update mode: reconnect this existing bank instead of linking a new one. */
  accessToken?: string;
  /** Update mode: let the person pick newly available accounts. */
  accountSelection?: boolean;
  /** Where a bank's own sign-in (OAuth) returns to; must be on Plaid's allowed list. */
  redirectUri?: string;
}

/** The Plaid calls this app makes. */
export interface PlaidPort {
  createLinkToken(options: LinkTokenOptions): Promise<{ linkToken: string; expiration: string }>;
  exchangePublicToken(publicToken: string): Promise<{ accessToken: string; itemId: string }>;
  getItem(
    accessToken: string,
  ): Promise<{ itemId: string; institutionId: string | null; institutionName: string | null }>;
  syncTransactions(accessToken: string, cursor: string | null): Promise<SyncPage>;
  getAccounts(accessToken: string): Promise<PlaidAccount[]>;
  removeItem(accessToken: string): Promise<void>;
  getWebhookKey(kid: string): Promise<WebhookKey>;
  /** Sandbox only: ask Plaid to send this bank a test webhook. */
  sandboxFireWebhook(accessToken: string, code: SandboxWebhookCode): Promise<void>;
  /** Sandbox only: force the bank into ITEM_LOGIN_REQUIRED, to test reconnecting. */
  sandboxResetLogin(accessToken: string): Promise<void>;
}

export type SandboxWebhookCode =
  'SYNC_UPDATES_AVAILABLE' | 'NEW_ACCOUNTS_AVAILABLE' | 'LOGIN_REPAIRED';

/** The subset of the SDK's PlaidApi used here, typed loosely so responses must be validated. */
export interface LegacyApi {
  linkTokenCreate(req: object): Promise<{ data: unknown }>;
  itemPublicTokenExchange(req: object): Promise<{ data: unknown }>;
  itemGet(req: object): Promise<{ data: unknown }>;
  transactionsSync(req: object): Promise<{ data: unknown }>;
  accountsGet(req: object): Promise<{ data: unknown }>;
  itemRemove(req: object): Promise<{ data: unknown }>;
  webhookVerificationKeyGet(req: object): Promise<{ data: unknown }>;
  sandboxItemFireWebhook(req: object): Promise<{ data: unknown }>;
  sandboxItemResetLogin(req: object): Promise<{ data: unknown }>;
}

const PAGE_SIZE = 500;
const HISTORY_DAYS = 730;
const REQUEST_TIMEOUT_MS = 20_000;

const plaidErrorBody = z.object({ error_type: z.string(), error_code: z.string() });

const txnSchema = z.object({
  transaction_id: z.string().min(1),
  account_id: z.string().min(1),
  amount: z.number(),
  iso_currency_code: z.string().nullable(),
  unofficial_currency_code: z.string().nullable(),
  date: z.string(),
  authorized_date: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  merchant_name: z.string().nullable().optional(),
  pending: z.boolean(),
  pending_transaction_id: z.string().nullable().optional(),
  personal_finance_category: z
    .object({ primary: z.string(), detailed: z.string() })
    .nullable()
    .optional(),
});

const accountSchema = z.object({
  account_id: z.string().min(1),
  name: z.string(),
  official_name: z.string().nullable(),
  mask: z.string().nullable(),
  type: z.string(),
  subtype: z.string().nullable(),
  balances: z.object({
    current: z.number().nullable(),
    available: z.number().nullable(),
    limit: z.number().nullable(),
    iso_currency_code: z.string().nullable(),
  }),
});

const syncSchema = z.object({
  added: z.array(txnSchema),
  modified: z.array(txnSchema),
  removed: z.array(z.object({ transaction_id: z.string().min(1) })),
  next_cursor: z.string(),
  has_more: z.boolean(),
});

function toTransaction(t: z.infer<typeof txnSchema>): PlaidTransaction {
  return {
    transactionId: t.transaction_id,
    accountId: t.account_id,
    amount: t.amount,
    isoCurrencyCode: t.iso_currency_code,
    unofficialCurrencyCode: t.unofficial_currency_code,
    date: t.date,
    authorizedDate: t.authorized_date ?? null,
    name: t.name ?? '',
    merchantName: t.merchant_name ?? null,
    pending: t.pending,
    pendingTransactionId: t.pending_transaction_id ?? null,
    category: t.personal_finance_category ?? null,
  };
}

/** Turn any SDK failure into a PlaidApiError without keeping the original (it holds headers). */
function reduceError(error: unknown): PlaidApiError {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
  const parsed = plaidErrorBody.safeParse(data);
  if (parsed.success) return new PlaidApiError(parsed.data.error_code, parsed.data.error_type);
  return new PlaidApiError('NETWORK_ERROR', 'CLIENT_ERROR');
}

async function call<T>(
  schema: z.ZodType<T>,
  request: () => Promise<{ data: unknown }>,
): Promise<T> {
  let data: unknown;
  try {
    ({ data } = await request());
  } catch (error) {
    throw reduceError(error);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new PlaidApiError('UNEXPECTED_RESPONSE', 'CLIENT_ERROR');
  return parsed.data;
}

/** Wrap an SDK client. Exposed for tests, which pass a fake. */
export function makePlaidPort(api: LegacyApi): PlaidPort {
  return {
    async createLinkToken({ webhookUrl, accessToken, accountSelection, redirectUri }) {
      const base = {
        client_name: 'Household finance',
        language: 'en',
        country_codes: [CountryCode.Us],
        // One household, one fixed id: nothing personal is sent to Plaid here.
        user: { client_user_id: 'household' },
        webhook: webhookUrl,
        ...(redirectUri ? { redirect_uri: redirectUri } : {}),
      };
      const request =
        accessToken === undefined
          ? {
              ...base,
              products: [Products.Transactions],
              transactions: { days_requested: HISTORY_DAYS },
            }
          : {
              ...base,
              access_token: accessToken,
              ...(accountSelection ? { update: { account_selection_enabled: true } } : {}),
            };
      const r = await call(
        z.object({ link_token: z.string().min(1), expiration: z.string() }),
        () => api.linkTokenCreate(request),
      );
      return { linkToken: r.link_token, expiration: r.expiration };
    },

    async exchangePublicToken(publicToken) {
      const r = await call(
        z.object({ access_token: z.string().min(1), item_id: z.string().min(1) }),
        () => api.itemPublicTokenExchange({ public_token: publicToken }),
      );
      return { accessToken: r.access_token, itemId: r.item_id };
    },

    async getItem(accessToken) {
      const r = await call(
        z.object({
          item: z.object({
            item_id: z.string().min(1),
            institution_id: z.string().nullable().optional(),
            institution_name: z.string().nullable().optional(),
          }),
        }),
        () => api.itemGet({ access_token: accessToken }),
      );
      return {
        itemId: r.item.item_id,
        institutionId: r.item.institution_id ?? null,
        institutionName: r.item.institution_name ?? null,
      };
    },

    async syncTransactions(accessToken, cursor) {
      const r = await call(syncSchema, () =>
        api.transactionsSync({
          access_token: accessToken,
          ...(cursor === null ? {} : { cursor }),
          count: PAGE_SIZE,
          options: { include_personal_finance_category: true },
        }),
      );
      return {
        added: r.added.map(toTransaction),
        modified: r.modified.map(toTransaction),
        removed: r.removed.map((x) => x.transaction_id),
        nextCursor: r.next_cursor,
        hasMore: r.has_more,
      };
    },

    async getAccounts(accessToken) {
      const r = await call(z.object({ accounts: z.array(accountSchema) }), () =>
        api.accountsGet({ access_token: accessToken }),
      );
      return r.accounts.map((a) => ({
        accountId: a.account_id,
        name: cleanAccountName(a.name, a.mask),
        officialName: a.official_name,
        mask: a.mask,
        type: a.type,
        subtype: a.subtype,
        current: a.balances.current,
        available: a.balances.available,
        limit: a.balances.limit,
        isoCurrencyCode: a.balances.iso_currency_code,
      }));
    },

    async removeItem(accessToken) {
      await call(z.object({}), () => api.itemRemove({ access_token: accessToken }));
    },

    async sandboxFireWebhook(accessToken, code) {
      const r = await call(z.object({ webhook_fired: z.boolean() }), () =>
        api.sandboxItemFireWebhook({
          access_token: accessToken,
          webhook_type: code === 'SYNC_UPDATES_AVAILABLE' ? 'TRANSACTIONS' : 'ITEM',
          webhook_code: code,
        }),
      );
      if (!r.webhook_fired) throw new PlaidApiError('WEBHOOK_NOT_FIRED', 'SANDBOX_ERROR');
    },

    async sandboxResetLogin(accessToken) {
      await call(z.object({ reset_login: z.boolean() }), () =>
        api.sandboxItemResetLogin({ access_token: accessToken }),
      );
    },

    async getWebhookKey(kid) {
      const r = await call(
        z.object({
          key: z.object({
            alg: z.string(),
            crv: z.string(),
            kid: z.string(),
            kty: z.string(),
            x: z.string(),
            y: z.string(),
            created_at: z.number(),
            expired_at: z.number().nullable(),
          }),
        }),
        () => api.webhookVerificationKeyGet({ key_id: kid }),
      );
      const k = r.key;
      return {
        alg: k.alg,
        crv: k.crv,
        kid: k.kid,
        kty: k.kty,
        x: k.x,
        y: k.y,
        createdAt: k.created_at,
        expiredAt: k.expired_at,
      };
    },
  };
}

/** The real client for the configured environment. */
export function createPlaid(config: PlaidConfig): PlaidPort {
  const basePath = PlaidEnvironments[config.env];
  if (!basePath) throw new Error('Unknown Plaid environment');
  const api = new PlaidApi(
    new Configuration({
      basePath,
      baseOptions: {
        timeout: REQUEST_TIMEOUT_MS,
        headers: { 'PLAID-CLIENT-ID': config.clientId, 'PLAID-SECRET': config.secret },
      },
    }),
  );
  return makePlaidPort(api);
}
