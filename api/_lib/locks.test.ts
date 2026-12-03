import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryLocks, type Locks } from './locks.js';

const TTL = 5 * 60 * 1000;
// Far future so MongoDB's TTL sweep never deletes a lock mid-test.
const T0 = new Date('2099-01-01T12:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

function locksContract(name: string, make: () => Locks) {
  describe(`Locks on ${name}`, () => {
    const key = () => `sync:${randomBytes(6).toString('hex')}`;

    it('gives the lock to one caller until it is released', async () => {
      const locks = make();
      const k = key();
      const token = await locks.acquire(k, TTL, T0);
      expect(token).not.toBeNull();
      expect(await locks.acquire(k, TTL, at(1000))).toBeNull();
      await locks.release(k, token ?? '');
      expect(await locks.acquire(k, TTL, at(2000))).not.toBeNull();
    });

    it('lets a new caller take an expired lock', async () => {
      const locks = make();
      const k = key();
      await locks.acquire(k, TTL, T0);
      expect(await locks.acquire(k, TTL, at(TTL))).not.toBeNull();
    });

    it('ignores a release by a caller whose lock expired and was taken over', async () => {
      const locks = make();
      const k = key();
      const stale = await locks.acquire(k, TTL, T0);
      const fresh = await locks.acquire(k, TTL, at(TTL));
      await locks.release(k, stale ?? '');
      expect(fresh).not.toBeNull();
      expect(await locks.acquire(k, TTL, at(TTL + 1))).toBeNull();
    });

    it('grants exactly one of many parallel attempts', async () => {
      const locks = make();
      const k = key();
      const tokens = await Promise.all(Array.from({ length: 8 }, () => locks.acquire(k, TTL, T0)));
      expect(tokens.filter((t) => t !== null)).toHaveLength(1);
    });
  });
}

locksContract('memory', () => new MemoryLocks());

const mongoUri = process.env['MONGODB_TEST_URI'];
if (!mongoUri && process.env['REQUIRE_MONGO_TESTS']) {
  throw new Error('REQUIRE_MONGO_TESTS is set but MONGODB_TEST_URI is not: refusing to skip.');
}
if (mongoUri) {
  const { closeDb, getDb } = await import('./mongoBackend.js');
  const { MongoLocks } = await import('./locks.js');
  const db = await getDb(mongoUri, `test_${randomBytes(4).toString('hex')}`);
  locksContract('mongodb', () => new MongoLocks(db));
  afterAll(async () => {
    await db.dropDatabase();
    await closeDb();
  });
}
