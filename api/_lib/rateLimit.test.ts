import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryCounters, type Counters } from './rateLimit.js';

const WINDOW = 15 * 60 * 1000;
// Far future on purpose: MongoDB's TTL sweep deletes counters whose resetAt is past by real time,
// which would reset a live test window mid-test.
const T0 = new Date('2099-01-01T12:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

/** The login limiter relies on these exact semantics, so every backend must pass them. */
function countersContract(name: string, make: () => Counters) {
  describe(`Counters on ${name}`, () => {
    // Fresh key per test: the MongoDB database is shared across tests in this file.
    const key = () => `test:${randomBytes(6).toString('hex')}`;

    it('starts a window at 1 and keeps its reset time while it is live', async () => {
      const c = make();
      const k = key();
      expect(await c.hit(k, WINDOW, T0)).toEqual({ count: 1, resetAt: at(WINDOW) });
      expect(await c.hit(k, WINDOW, at(1000))).toEqual({ count: 2, resetAt: at(WINDOW) });
    });

    it('starts a new window once the old one has ended', async () => {
      const c = make();
      const k = key();
      await c.hit(k, WINDOW, T0);
      await c.hit(k, WINDOW, T0);
      expect(await c.hit(k, WINDOW, at(WINDOW))).toEqual({ count: 1, resetAt: at(2 * WINDOW) });
    });

    it('gives back a slot, but never below zero', async () => {
      const c = make();
      const k = key();
      await c.hit(k, WINDOW, T0);
      await c.undo(k, at(1));
      await c.undo(k, at(2));
      expect((await c.hit(k, WINDOW, at(3))).count).toBe(1);
    });

    it('ignores an undo after the window has ended', async () => {
      const c = make();
      const k = key();
      await c.hit(k, WINDOW, T0);
      await c.hit(k, WINDOW, T0);
      await c.undo(k, at(WINDOW));
      expect((await c.hit(k, WINDOW, at(WINDOW))).count).toBe(1);
    });

    it('counts parallel hits exactly once each', async () => {
      const c = make();
      const k = key();
      const results = await Promise.all(Array.from({ length: 10 }, () => c.hit(k, WINDOW, T0)));
      expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
    });
  });
}

countersContract('memory', () => new MemoryCounters());

const mongoUri = process.env['MONGODB_TEST_URI'];
if (!mongoUri && process.env['REQUIRE_MONGO_TESTS']) {
  throw new Error('REQUIRE_MONGO_TESTS is set but MONGODB_TEST_URI is not: refusing to skip.');
}
if (mongoUri) {
  const { closeDb, getDb } = await import('./mongoBackend.js');
  const { MongoCounters } = await import('./rateLimit.js');
  const db = await getDb(mongoUri, `test_${randomBytes(4).toString('hex')}`);
  countersContract('mongodb', () => new MongoCounters(db));
  afterAll(async () => {
    await db.dropDatabase();
    await closeDb();
  });
}
