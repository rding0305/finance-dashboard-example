import { createHash, randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { DEFAULT_CATEGORIES } from '../../src/lib/categories.js';
import { txnRecordSchema } from '../../src/lib/plaidSchemas.js';
import { snapshotRecordSchema } from '../../src/lib/snapshots.js';
import {
  BACKUP_ORDER,
  backupLines,
  BackupError,
  isEmpty,
  parseBackup,
  restoreRecords,
  verifyRecords,
} from './backup.js';
import { loadKeyring, type Keyring } from './crypto.js';
import { itemRecordId } from './items.js';
import { MemoryBackend } from './memoryBackend.js';
import { recordBackup } from './settings.js';
import { KINDS, RecordStore, type RawRecord, type RecordBackend } from './store.js';

const NOW = new Date('2026-11-23T12:00:00Z');
const key = () => randomBytes(32).toString('base64');
const keys = { DATA_KEY_V1: key(), ID_HMAC_KEY: key() };
const ring = loadKeyring(keys);

/** One of every kind, shaped like the real records. */
async function seed(store: RecordStore, r: Keyring = ring) {
  const bankId = itemRecordId(r, 'plaid-item-1');
  await store.put('item', {
    id: bankId,
    data: {
      plaidItemId: 'plaid-item-1',
      accessToken: 'access-sandbox-secret',
      institutionId: 'ins_1',
      institutionName: 'First Platypus Bank',
      cursor: 'cursor-secret',
      status: 'ok',
      newAccountsAvailable: false,
      linkedAt: NOW.toISOString(),
      lastSyncAt: NOW.toISOString(),
      lastErrorCode: null,
    },
  });
  await store.put('account', {
    id: 'acctAAAAAAAAAAAAAAAAAA',
    data: {
      itemId: bankId,
      plaid: {
        name: 'Checking',
        officialName: null,
        mask: '0000',
        type: 'depository',
        subtype: 'checking',
        currentCents: 123456,
        availableCents: null,
        limitCents: null,
        currency: 'USD',
      },
      user: { hidden: false },
      closed: false,
    },
  });
  const txn = (cents: number, date: string) => ({
    itemId: bankId,
    plaid: {
      accountId: 'acctAAAAAAAAAAAAAAAAAA',
      date,
      authorizedDate: null,
      name: 'WHOLE FOODS',
      merchant: 'Whole Foods',
      cents,
      currency: 'USD',
      pending: false,
      category: 'FOOD_AND_DRINK',
      categoryDetailed: null,
    },
    user: { notes: 'weekly shop' },
  });
  await store.putMany('txn', [
    { id: 'txn1AAAAAAAAAAAAAAAAAA', data: txn(-8412, '2026-11-20'), month: '2026-11' },
    { id: 'txn2AAAAAAAAAAAAAAAAAA', data: txn(-1999, '2026-10-02'), month: '2026-10' },
  ]);
  await store.put('rule', {
    id: 'rule-1',
    data: {
      field: 'merchant',
      op: 'contains',
      text: 'Whole',
      category: 'FOOD_AND_DRINK',
      order: 0,
      createdAt: NOW.toISOString(),
    },
  });
  await store.put('budget', {
    id: 'budget-2026-11',
    data: { month: '2026-11', limits: { FOOD_AND_DRINK: 60000 } },
    month: '2026-11',
  });
  await store.put('settings', {
    id: 'settings',
    data: { sessionEpoch: 2, categories: DEFAULT_CATEGORIES, unusualThresholdCents: 20000 },
  });
  await recordBackup(store, NOW);
  await store.put('plan', {
    id: 'planAAAAAAAAAAAAAAAAAA',
    data: {
      type: 'promo',
      name: 'Card 0% APR',
      balanceCents: 240_000,
      endDate: '2027-06-15',
      status: 'active',
      createdAt: NOW.toISOString(),
    },
  });
  await store.put('snapshot', {
    id: 'snapshotOctAAAAAAAAAAA',
    data: { month: '2026-10', takenAt: '2026-11-01T08:00:30.000Z', stocks: [] },
    month: '2026-10',
  });
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const asHex = (r: RawRecord) => ({ ...r, iv: hex(r.iv), ct: hex(r.ct), tag: hex(r.tag) });

async function backupOf(store: RecordStore): Promise<string> {
  let text = '';
  for await (const line of backupLines(store, NOW)) text += line;
  return text;
}

/** Rewrite record lines and recompute the checksum, as a careful attacker could. */
function rewrite(text: string, edit: (lines: string[]) => string[]): string {
  const lines = text.slice(0, -1).split('\n');
  const manifest = JSON.parse(lines.pop() ?? '') as Record<string, unknown>;
  const body = `${edit(lines).join('\n')}\n`;
  manifest['sha256'] = createHash('sha256').update(body).digest('hex');
  return `${body}${JSON.stringify(manifest)}\n`;
}

async function sourceBackup() {
  const backend = new MemoryBackend();
  const store = new RecordStore(backend, ring, () => NOW);
  await seed(store);
  return { backend, text: await backupOf(store) };
}

/** Restore behaves the same on every backend: memory always, real MongoDB when configured. */
function restoreContract(name: string, emptyBackend: () => Promise<RecordBackend>) {
  describe(`restore on ${name}`, () => {
    it('round-trips: every record comes back byte for byte and decrypts', async () => {
      const { backend: source, text } = await sourceBackup();
      const parsed = parseBackup(text);
      const target = await emptyBackend();
      const counts = await restoreRecords(target, parsed.records, ring);
      expect(counts).toEqual({
        item: 1,
        account: 1,
        txn: 2,
        rule: 1,
        budget: 1,
        settings: 2,
        plan: 1,
        log: 0,
        report: 0,
        lot: 0,
        watch: 0,
        quote: 0,
        snapshot: 1,
      });

      for (const original of source.records.values()) {
        const [copy] = await target.getMany(original.kind, [original._id]);
        // Compare bytes, not types: MongoDB returns Buffers where memory keeps Uint8Arrays.
        expect(copy && asHex(copy)).toEqual(asHex(original));
      }
      // The app reads the restored data like the original, month filter included.
      const restored = new RecordStore(target, ring);
      const november = await restored.list('txn', txnRecordSchema, {
        months: ['2026-11'],
      });
      expect(november.map((t) => t.data.plaid.cents)).toEqual([-8412]);
      const october = await restored.list('snapshot', snapshotRecordSchema, {
        months: ['2026-10'],
      });
      expect(october.map((s) => s.data.month)).toEqual(['2026-10']);
    });

    it('refuses a database that already has data, and writes nothing', async () => {
      const { text } = await sourceBackup();
      const target = await emptyBackend();
      const store = new RecordStore(target, ring);
      await store.put('rule', {
        id: 'existing',
        data: {
          field: 'merchant',
          op: 'equals',
          text: 'x',
          category: 'OTHER',
          order: 0,
          createdAt: NOW.toISOString(),
        },
      });
      await expect(restoreRecords(target, parseBackup(text).records, ring)).rejects.toThrow(
        'already has data',
      );
      expect(await target.getMany('txn', ['txn1AAAAAAAAAAAAAAAAAA'])).toEqual([]);
    });
  });
}

restoreContract('memory', () => Promise.resolve(new MemoryBackend()));

const mongoUri = process.env['MONGODB_TEST_URI'];
if (!mongoUri && process.env['REQUIRE_MONGO_TESTS']) {
  throw new Error('REQUIRE_MONGO_TESTS is set but MONGODB_TEST_URI is not: refusing to skip.');
}
if (mongoUri) {
  const { MongoClient } = await import('mongodb');
  const { MongoBackend } = await import('./mongoBackend.js');
  const client = await new MongoClient(mongoUri).connect();
  const names: string[] = [];
  restoreContract('mongodb', () => {
    const name = `test_restore_${randomBytes(4).toString('hex')}`;
    names.push(name);
    return Promise.resolve(new MongoBackend(client.db(name)));
  });
  afterAll(async () => {
    for (const name of names) await client.db(name).dropDatabase();
    await client.close();
  });
}

describe('backup file checks', () => {
  it('describes itself: header, one line per record, manifest with counts and checksum', async () => {
    const { text } = await sourceBackup();
    const lines = text.trimEnd().split('\n');
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      type: 'header',
      format: 'household-finance-backup',
      version: 1,
      createdAt: NOW.toISOString(),
    });
    expect(lines).toHaveLength(1 + 10 + 1);
    const parsed = parseBackup(text);
    expect(parsed.manifest.records).toBe(10);
    expect(parsed.manifest.counts.txn).toBe(2);
  });

  it('keeps every record encrypted: no plaintext secret or merchant in the file', async () => {
    const { text } = await sourceBackup();
    for (const plain of ['access-sandbox-secret', 'cursor-secret', 'Whole Foods', 'weekly shop']) {
      expect(text).not.toContain(plain);
    }
  });

  it('writes banks before transactions, and every kind exactly once', async () => {
    expect([...BACKUP_ORDER].sort()).toEqual([...KINDS].sort());
    const { text } = await sourceBackup();
    const kinds = text
      .trimEnd()
      .split(/\n/)
      .map((l) => (JSON.parse(l) as { kind?: string }).kind);
    expect(kinds.indexOf('item')).toBeLessThan(kinds.indexOf('txn'));
  });

  it('still reads a backup made before plans existed (no plan count in its manifest)', async () => {
    const backend = new MemoryBackend();
    const store = new RecordStore(backend, ring, () => NOW);
    await seed(store);
    await store.delete('plan', ['planAAAAAAAAAAAAAAAAAA']);
    const text = await backupOf(store);
    const nl = String.fromCharCode(10);
    const lines = text.slice(0, -1).split(nl);
    const manifest = JSON.parse(lines.pop() ?? '') as { counts: Record<string, number> };
    delete manifest.counts['plan'];
    const legacy = `${lines.join(nl)}${nl}${JSON.stringify(manifest)}${nl}`;
    expect(parseBackup(legacy).manifest.counts.plan).toBe(0);
  });

  it('backs up an empty database', async () => {
    const text = await backupOf(new RecordStore(new MemoryBackend(), ring));
    expect(parseBackup(text).records).toEqual([]);
  });

  it('refuses a file changed after it was made', async () => {
    const { text } = await sourceBackup();
    const i = text.indexOf('"ct":"') + 8;
    const changed = `${text.slice(0, i)}${text[i] === 'A' ? 'B' : 'A'}${text.slice(i + 1)}`;
    expect(() => parseBackup(changed)).toThrow("checksum doesn't match");
  });

  it('refuses a truncated file: cut mid-line or missing the manifest', async () => {
    const { text } = await sourceBackup();
    expect(() => parseBackup(text.slice(0, text.length - 40))).toThrow('ends part-way');
    const withoutManifest = text.slice(0, text.slice(0, -1).lastIndexOf('\n') + 1);
    expect(() => parseBackup(withoutManifest)).toThrow('manifest is missing');
  });

  it('refuses counts that disagree with the manifest even when the checksum is redone', async () => {
    const { text } = await sourceBackup();
    const dropped = rewrite(text, (lines) => lines.slice(0, -1));
    expect(() => parseBackup(dropped)).toThrow("counts don't match");
  });

  it('refuses a JSON export or any other file', () => {
    expect(() => parseBackup('{"format":"household-finance-export"}\n')).toThrow("isn't a backup");
    expect(() => parseBackup('')).toThrow("isn't a backup");
  });

  it('catches a ciphertext moved onto another record, even with a recomputed checksum', async () => {
    const { text } = await sourceBackup();
    const swapped = rewrite(text, (lines) => {
      const txns = lines.map((l, i) => [l, i] as const).filter(([l]) => l.includes('"kind":"txn"'));
      const [a, b] = txns;
      if (!a || !b) throw new Error('setup');
      const ct = (l: string) => /"ct":"[^"]*"/.exec(l)?.[0] ?? '';
      const tag = (l: string) => /"tag":"[^"]*"/.exec(l)?.[0] ?? '';
      const iv = (l: string) => /"iv":"[^"]*"/.exec(l)?.[0] ?? '';
      const moved = a[0]
        .replace(ct(a[0]), ct(b[0]))
        .replace(tag(a[0]), tag(b[0]))
        .replace(iv(a[0]), iv(b[0]));
      return lines.map((l, i) => (i === a[1] ? moved : l));
    });
    expect(() => verifyRecords(parseBackup(swapped).records, ring)).toThrow("didn't decrypt");
  });
});

describe('verifying with keys', () => {
  it('decrypts and validates every record with the right keys', async () => {
    const { text } = await sourceBackup();
    expect(verifyRecords(parseBackup(text).records, ring).txn).toBe(2);
  });

  it('names the data key when it is wrong', async () => {
    const { text } = await sourceBackup();
    const wrong = loadKeyring({ DATA_KEY_V1: key(), ID_HMAC_KEY: keys.ID_HMAC_KEY });
    expect(() => verifyRecords(parseBackup(text).records, wrong)).toThrow(
      'Check DATA_KEY_V1 against your password manager',
    );
  });

  it('names a missing key version', async () => {
    const backend = new MemoryBackend();
    const v2 = loadKeyring({ ...keys, DATA_KEY_V2: key() });
    await seed(new RecordStore(backend, v2, () => NOW), v2);
    const text = await backupOf(new RecordStore(backend, v2));
    expect(() => verifyRecords(parseBackup(text).records, ring)).toThrow('needs DATA_KEY_V2');
  });

  it('catches a different ID_HMAC_KEY, which would duplicate everything on the next sync', async () => {
    const { text } = await sourceBackup();
    const otherIds = loadKeyring({ DATA_KEY_V1: keys.DATA_KEY_V1, ID_HMAC_KEY: key() });
    expect(() => verifyRecords(parseBackup(text).records, otherIds)).toThrow(BackupError);
    expect(() => verifyRecords(parseBackup(text).records, otherIds)).toThrow('ID_HMAC_KEY');
  });

  it('reports an empty database as empty, and a seeded one as not', async () => {
    const backend = new MemoryBackend();
    expect(await isEmpty(backend)).toBe(true);
    await seed(new RecordStore(backend, ring));
    expect(await isEmpty(backend)).toBe(false);
  });
});
