import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseBackup, verifyRecords } from '../backup.js';
import { loadKeyring } from '../crypto.js';
import { itemRecordId } from '../items.js';
import { MemoryBackend } from '../memoryBackend.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { readLastBackupAt, readSettings } from '../settings.js';
import { RecordStore } from '../store.js';
import { makeDownloadHandler } from './download.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const secret = randomBytes(32);
const BANK = itemRecordId(ring, 'plaid-item-secret-id');

let backend: MemoryBackend;
let store: RecordStore;
let handler: ReturnType<typeof makeDownloadHandler>;
let cookie: string;

beforeEach(async () => {
  backend = new MemoryBackend();
  store = new RecordStore(backend, ring, () => NOW);
  handler = makeDownloadHandler({ config: { sessionSecret: secret }, store, now: () => NOW });
  cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, NOW)}`;
  await store.put('item', {
    id: BANK,
    data: {
      plaidItemId: 'plaid-item-secret-id',
      accessToken: 'access-sandbox-very-secret',
      institutionId: 'ins_1',
      institutionName: 'First Platypus Bank',
      cursor: 'cursor-very-secret',
      status: 'ok',
      newAccountsAvailable: false,
      linkedAt: NOW.toISOString(),
      lastSyncAt: NOW.toISOString(),
      lastErrorCode: null,
    },
  });
  await store.putMany(
    'txn',
    Array.from({ length: 3000 }, (_, i) => ({
      id: `txn${String(i).padStart(19, '0')}`,
      month: '2026-11',
      data: {
        itemId: BANK,
        plaid: {
          accountId: 'acctAAAAAAAAAAAAAAAAAA',
          date: '2026-11-20',
          authorizedDate: null,
          name: `PURCHASE ${String(i)}`,
          merchant: null,
          cents: -100 - i,
          currency: 'USD',
          pending: false,
          category: 'FOOD_AND_DRINK',
          categoryDetailed: null,
        },
        user: {},
      },
    })),
  );
});

const get = (action: string, withCookie = true, method = 'GET') =>
  handler(
    new Request(`https://finance.example.test/api/download?action=${action}`, {
      method,
      headers: withCookie ? { cookie } : {},
    }),
  );

describe('downloads', () => {
  it('need a session', async () => {
    expect((await get('export', false)).status).toBe(401);
    expect((await get('backup', false)).status).toBe(401);
  });

  it('answer only GET and known actions', async () => {
    expect((await get('backup', true, 'POST')).status).toBe(405);
    expect((await get('everything')).status).toBe(404);
  });
});

describe('JSON export', () => {
  it('streams every transaction as a dated attachment, never sent to a cache', async () => {
    const res = await get('export');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="household-finance-export-2026-11-23.json"',
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = JSON.parse(await res.text()) as {
      format: string;
      banks: { id: string; name: string }[];
      transactions: { plaid: { cents: number } }[];
      settings: Record<string, unknown>;
    };
    expect(body.format).toBe('household-finance-export');
    expect(body.banks).toEqual([
      expect.objectContaining({ id: BANK, name: 'First Platypus Bank' }),
    ]);
    expect(body.transactions).toHaveLength(3000);
    expect(body.transactions[0]?.plaid.cents).toBe(-100);
    expect(Object.keys(body.settings).sort()).toEqual([
      'categories',
      'savingTargetCents',
      'savingsOrders',
      'unusualThresholdCents',
    ]);
  });

  it('leaves out access tokens, sync cursors and Plaid item ids', async () => {
    const text = await (await get('export')).text();
    expect(text).not.toContain('access-sandbox-very-secret');
    expect(text).not.toContain('cursor-very-secret');
    expect(text).not.toContain('plaid-item-secret-id');
  });

  it('fails the download, rather than ending it short, when a record is damaged', async () => {
    const raw = backend.records.get('txn0000000000000002000');
    if (!raw) throw new Error('setup');
    raw.ct[0] = (raw.ct[0] ?? 0) ^ 1;
    const res = await get('export');
    expect(res.status).toBe(200);
    await expect(res.text()).rejects.toThrow();
  });
});

describe('encrypted backup', () => {
  it('streams a backup the restore accepts, and remembers when it was made', async () => {
    expect(await readLastBackupAt(store)).toBeNull();
    const res = await get('backup');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="household-finance-backup-2026-11-23.jsonl"',
    );
    expect(res.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
    const parsed = parseBackup(await res.text());
    expect(parsed.manifest.counts).toMatchObject({ item: 1, txn: 3000 });
    expect(verifyRecords(parsed.records, ring).txn).toBe(3000);
    expect(await readLastBackupAt(store)).toBe(NOW.toISOString());
  });

  it('never rewrites the settings record, so it cannot undo signing out everywhere', async () => {
    await store.put('settings', { id: 'settings', data: { sessionEpoch: 4 } });
    const before = structuredClone(backend.records.get('settings'));
    await (await get('backup')).text();
    expect(backend.records.get('settings')).toEqual(before);
    expect((await readSettings(store)).sessionEpoch).toBe(4);
  });

  it('does not count a failed backup as made', async () => {
    const raw = backend.records.get('txn0000000000000002000');
    if (!raw) throw new Error('setup');
    // A backup copies ciphertext as stored, so only a read failure can stop it.
    backend.scan = async function* () {
      yield await Promise.resolve(raw);
      throw new Error('connection lost');
    };
    const res = await get('backup');
    await expect(res.text()).rejects.toThrow();
    expect(await readLastBackupAt(store)).toBeNull();
  });
});

// The facts are built from 3,000 seeded charges: a few seconds when every test file runs at once
// on a slow machine, which the default 5 seconds doesn't always cover.
describe('report data', { timeout: 20_000 }, () => {
  it('downloads the weekly facts as a dated JSON file', async () => {
    const res = await handler(
      new Request('https://finance.example.test/api/download?action=report-facts&kind=weekly', {
        headers: { cookie },
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="report-data-weekly-2026-11-23.json"',
    );
    const facts = (await res.json()) as { kind: string; period: { from: string; to: string } };
    expect(facts.kind).toBe('weekly');
    expect(facts.period).toEqual({ from: '2026-11-17', to: '2026-11-23' });
  });

  it('rebuilds the facts as of an earlier day, to update a report written then', async () => {
    const url = (asOf: string) =>
      `https://finance.example.test/api/download?action=report-facts&kind=weekly&asOf=${asOf}`;
    const res = await handler(new Request(url('2026-11-20'), { headers: { cookie } }));
    expect(res.status).toBe(200);
    const facts = (await res.json()) as {
      today: string;
      period: { from: string; to: string };
      ledger: { transactions: unknown[] };
    };
    expect(facts.today).toBe('2026-11-20');
    expect(facts.period).toEqual({ from: '2026-11-14', to: '2026-11-20' });
    expect(facts.ledger.transactions).toHaveLength(3000);
    // Nothing after the day it's rebuilt for (every seeded charge is on November 20).
    const before = await handler(new Request(url('2026-11-19'), { headers: { cookie } }));
    const earlier = (await before.json()) as { ledger: { transactions: unknown[] } };
    expect(earlier.ledger.transactions).toHaveLength(0);
    for (const bad of ['2026-11-24', '2024-01-01', 'yesterday']) {
      expect((await handler(new Request(url(bad), { headers: { cookie } }))).status).toBe(422);
    }
  });

  it('refuses an unknown kind, and needs a session', async () => {
    const url = 'https://finance.example.test/api/download?action=report-facts&kind=daily';
    expect((await handler(new Request(url, { headers: { cookie } }))).status).toBe(422);
    expect((await handler(new Request(url))).status).toBe(401);
  });
});
