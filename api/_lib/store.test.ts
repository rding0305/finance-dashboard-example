import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DecryptError, loadKeyring } from './crypto.js';
import { MemoryBackend } from './memoryBackend.js';
import { RecordStore, type RecordBackend } from './store.js';

const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});

const txnSchema = z.object({ cents: z.number().int(), name: z.string() });

/**
 * The same behavior must hold for every backend. Runs against memory always, and against a real
 * MongoDB only when MONGODB_TEST_URI points at a disposable dev database.
 */
function backendContract(name: string, makeBackend: () => Promise<RecordBackend>) {
  describe(`RecordStore on ${name}`, () => {
    it('returns null for a missing record', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      expect(await store.get('txn', 'missing', txnSchema)).toBeNull();
    });

    it('round-trips a record', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.put('txn', { id: 't1', data: { cents: -500, name: 'Cafe' }, month: '2026-11' });
      expect(await store.get('txn', 't1', txnSchema)).toEqual({ cents: -500, name: 'Cafe' });
    });

    it('replaces on a repeated put, so a re-run leaves the same state', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      const entry = { id: 't2', data: { cents: -1, name: 'A' }, month: '2026-11' };
      await store.putMany('txn', [entry, { ...entry, id: 't3' }]);
      await store.putMany('txn', [entry, { ...entry, id: 't3' }]);
      await store.put('txn', { ...entry, data: { cents: -2, name: 'B' } });
      const all = await store.list('txn', txnSchema, { months: ['2026-11'] });
      expect(all.filter((r) => r.id === 't2' || r.id === 't3')).toHaveLength(2);
      expect(await store.get('txn', 't2', txnSchema)).toEqual({ cents: -2, name: 'B' });
    });

    it('filters a list by month', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.putMany('txn', [
        { id: 'oct', data: { cents: 1, name: 'x' }, month: '2026-10' },
        { id: 'nov', data: { cents: 1, name: 'x' }, month: '2026-11' },
      ]);
      const ids = (await store.list('txn', txnSchema, { months: ['2026-10'] })).map((r) => r.id);
      expect(ids).toContain('oct');
      expect(ids).not.toContain('nov');
    });

    it('scans every record of a kind in id order, decrypted, and only that kind', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.putMany('txn', [
        { id: 'scan-b', data: { cents: 2, name: 'b' }, month: '2026-11' },
        { id: 'scan-a', data: { cents: 1, name: 'a' }, month: '2026-10' },
      ]);
      await store.put('budget', { id: 'scan-c', data: { cents: 3, name: 'c' } });
      const seen: { id: string; data: unknown }[] = [];
      for await (const r of store.scan('txn', txnSchema)) {
        if (r.id.startsWith('scan-')) seen.push(r);
      }
      expect(seen).toEqual([
        { id: 'scan-a', data: { cents: 1, name: 'a' } },
        { id: 'scan-b', data: { cents: 2, name: 'b' } },
      ]);
      const raw: string[] = [];
      for await (const r of store.scanRaw('txn')) if (r._id.startsWith('scan-')) raw.push(r._id);
      expect(raw).toEqual(['scan-a', 'scan-b']);
    });

    it('does not return a record under the wrong kind', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.put('rule', { id: 'r1', data: { cents: 0, name: 'rule' } });
      expect(await store.get('txn', 'r1', txnSchema)).toBeNull();
    });

    it('reads many records by id, skipping missing ones and other kinds', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.putMany('txn', [
        { id: 'm1', data: { cents: 1, name: 'one' } },
        { id: 'm2', data: { cents: 2, name: 'two' } },
      ]);
      await store.put('rule', { id: 'm3', data: { cents: 3, name: 'rule' } });
      const found = await store.getMany('txn', ['m1', 'm2', 'm3', 'missing'], txnSchema);
      expect([...found.keys()].sort()).toEqual(['m1', 'm2']);
      expect(found.get('m2')).toEqual({ cents: 2, name: 'two' });
      expect((await store.getMany('txn', [], txnSchema)).size).toBe(0);
    });

    it('deletes only the named records of that kind', async () => {
      const store = new RecordStore(await makeBackend(), ring);
      await store.putMany('txn', [
        { id: 'd1', data: { cents: 1, name: 'x' } },
        { id: 'd2', data: { cents: 1, name: 'x' } },
      ]);
      await store.delete('txn', ['d1']);
      expect(await store.get('txn', 'd1', txnSchema)).toBeNull();
      expect(await store.get('txn', 'd2', txnSchema)).not.toBeNull();
    });
  });
}

backendContract('memory', () => Promise.resolve(new MemoryBackend()));

const mongoUri = process.env['MONGODB_TEST_URI'];
// CI sets REQUIRE_MONGO_TESTS so a missing database fails the run instead of silently skipping.
if (!mongoUri && process.env['REQUIRE_MONGO_TESTS']) {
  throw new Error('REQUIRE_MONGO_TESTS is set but MONGODB_TEST_URI is not: refusing to skip.');
}
if (mongoUri) {
  const { closeDb, getDb, MongoBackend } = await import('./mongoBackend.js');
  const dbName = `test_${randomBytes(4).toString('hex')}`;
  const db = await getDb(mongoUri, dbName);
  backendContract('mongodb', () => Promise.resolve(new MongoBackend(db)));
  afterAll(async () => {
    await db.dropDatabase();
    await closeDb();
  });
}

describe('RecordStore protections', () => {
  it('stores only ciphertext and the allowed plaintext fields', async () => {
    const backend = new MemoryBackend();
    const store = new RecordStore(backend, ring, () => new Date('2026-11-23T12:00:00Z'));
    await store.put('txn', {
      id: 't',
      data: { cents: -8412, name: 'Whole Foods' },
      month: '2026-11',
    });
    const raw = backend.records.get('t');
    expect(Object.keys(raw ?? {}).sort()).toEqual(
      ['_id', 'ct', 'iv', 'k', 'kind', 'month', 'tag', 'updatedAt'].sort(),
    );
    expect(JSON.stringify(raw)).not.toContain('Whole Foods');
  });

  it('refuses a record whose ciphertext was swapped from another record', async () => {
    const backend = new MemoryBackend();
    const store = new RecordStore(backend, ring);
    await store.put('item', { id: 'a', data: { cents: 1, name: 'bank A' } });
    await store.put('item', { id: 'b', data: { cents: 2, name: 'bank B' } });
    const a = backend.records.get('a');
    const b = backend.records.get('b');
    if (!a || !b) throw new Error('setup failed');
    backend.records.set('b', { ...a, _id: 'b' });
    await expect(store.get('item', 'b', txnSchema)).rejects.toThrow(DecryptError);
  });

  it('refuses a decrypted record that does not match the schema', async () => {
    const store = new RecordStore(new MemoryBackend(), ring);
    await store.put('txn', { id: 't', data: { cents: 1.5, name: 'x' } });
    await expect(store.get('txn', 't', txnSchema)).rejects.toThrow();
  });
});
