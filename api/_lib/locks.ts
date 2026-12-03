/**
 * Short-lived locks so two syncs of the same bank never run at once. A lock expires on its own,
 * so a crashed function can't hold one forever, and only the holder (by its token) can release it.
 * Lock documents hold no personal data: keys are record ids, which are already opaque.
 */
import { randomBytes } from 'node:crypto';
import { MongoServerError, type Db } from 'mongodb';

export interface Locks {
  /** Take the lock if it is free or expired. Returns a release token, or null if it is held. */
  acquire(key: string, ttlMs: number, now: Date): Promise<string | null>;
  /** Release the lock, but only if this token still holds it. */
  release(key: string, token: string): Promise<void>;
}

const newToken = () => randomBytes(12).toString('base64url');

export class MemoryLocks implements Locks {
  private readonly held = new Map<string, { token: string; until: Date }>();

  acquire(key: string, ttlMs: number, now: Date): Promise<string | null> {
    const current = this.held.get(key);
    if (current && current.until > now) return Promise.resolve(null);
    const token = newToken();
    this.held.set(key, { token, until: new Date(now.getTime() + ttlMs) });
    return Promise.resolve(token);
  }

  release(key: string, token: string): Promise<void> {
    if (this.held.get(key)?.token === token) this.held.delete(key);
    return Promise.resolve();
  }
}

interface LockDoc {
  _id: string;
  token: string;
  until: Date;
}

const DUPLICATE_KEY = 11000;

export class MongoLocks implements Locks {
  private ready: Promise<unknown> | undefined;

  constructor(private readonly db: Db) {}

  private async col() {
    const col = this.db.collection<LockDoc>('locks');
    // MongoDB deletes each lock shortly after it expires.
    this.ready ??= col.createIndex({ until: 1 }, { expireAfterSeconds: 0 }, undefined);
    await this.ready;
    return col;
  }

  async acquire(key: string, ttlMs: number, now: Date): Promise<string | null> {
    const token = newToken();
    try {
      // Matches only a free or expired lock. If a live lock exists, the upsert tries to insert a
      // second document with the same _id and fails with a duplicate-key error: the lock is held.
      await (
        await this.col()
      ).updateOne(
        { _id: key, until: { $lte: now } },
        { $set: { token, until: new Date(now.getTime() + ttlMs) } },
        { upsert: true },
      );
      return token;
    } catch (error) {
      if (error instanceof MongoServerError && error.code === DUPLICATE_KEY) return null;
      throw error;
    }
  }

  async release(key: string, token: string): Promise<void> {
    await (await this.col()).deleteOne({ _id: key, token });
  }
}
