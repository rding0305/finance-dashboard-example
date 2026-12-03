/**
 * Fixed-window counters for login rate limiting. Keys are already opaque (an HMAC of the IP), so
 * these counters hold no personal data and are stored unencrypted, expiring on their own.
 *
 * Callers reserve a slot with `hit` BEFORE doing the expensive check, so parallel requests can't
 * all slip under the limit, and give the slot back with `undo` when the attempt succeeds.
 */
import type { Db } from 'mongodb';

export interface CounterState {
  count: number;
  resetAt: Date;
}

export interface Counters {
  /** Atomically add one to key's window, starting a new window of windowMs if it expired. */
  hit(key: string, windowMs: number, now: Date): Promise<CounterState>;
  /** Give back one slot in key's current window (never below zero). */
  undo(key: string, now: Date): Promise<void>;
}

export class MemoryCounters implements Counters {
  private readonly windows = new Map<string, CounterState>();

  hit(key: string, windowMs: number, now: Date): Promise<CounterState> {
    const w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      const fresh = { count: 1, resetAt: new Date(now.getTime() + windowMs) };
      this.windows.set(key, fresh);
      return Promise.resolve({ ...fresh });
    }
    w.count += 1;
    return Promise.resolve({ ...w });
  }

  undo(key: string, now: Date): Promise<void> {
    const w = this.windows.get(key);
    if (w && w.resetAt > now && w.count > 0) w.count -= 1;
    return Promise.resolve();
  }
}

interface CounterDoc {
  _id: string;
  count: number;
  resetAt: Date;
}

export class MongoCounters implements Counters {
  private ready: Promise<unknown> | undefined;

  constructor(private readonly db: Db) {}

  private async col() {
    const col = this.db.collection<CounterDoc>('ratelimits');
    // MongoDB deletes each document shortly after its window ends.
    this.ready ??= col.createIndex({ resetAt: 1 }, { expireAfterSeconds: 0 }, undefined);
    await this.ready;
    return col;
  }

  async hit(key: string, windowMs: number, now: Date): Promise<CounterState> {
    const live = { $gt: ['$resetAt', now] };
    const fresh = new Date(now.getTime() + windowMs);
    // One atomic update: increment within a live window, or start a new one.
    const doc = await (
      await this.col()
    ).findOneAndUpdate(
      { _id: key },
      [
        {
          $set: {
            count: { $cond: [live, { $add: ['$count', 1] }, 1] },
            resetAt: { $cond: [live, '$resetAt', fresh] },
          },
        },
      ],
      { upsert: true, returnDocument: 'after' },
    );
    return { count: doc?.count ?? 1, resetAt: doc?.resetAt ?? fresh };
  }

  async undo(key: string, now: Date): Promise<void> {
    await (
      await this.col()
    ).updateOne({ _id: key, resetAt: { $gt: now }, count: { $gt: 0 } }, { $inc: { count: -1 } });
  }
}
