/**
 * Encrypted record store. Callers read and write plain, schema-validated objects; this layer seals
 * them before they reach the backend and opens and validates them on the way back.
 *
 * Only `_id`, `kind`, `k` (key version), `month` (transactions, snapshots) and `updatedAt` are stored in the
 * clear, so the database can be queried without decrypting everything.
 */
import type { z } from 'zod';
import { openRecord, sealRecord, type Keyring } from './crypto.js';

export const KINDS = [
  'item',
  'account',
  'txn',
  'rule',
  'budget',
  'settings',
  'plan',
  'log',
  'report',
  'lot',
  'watch',
  'quote',
  'snapshot',
] as const;
export type Kind = (typeof KINDS)[number];

/** A record as the backend stores it. */
export interface RawRecord {
  _id: string;
  kind: Kind;
  k: number;
  iv: Uint8Array;
  ct: Uint8Array;
  tag: Uint8Array;
  month?: string;
  updatedAt: Date;
}

export interface ListFilter {
  /** Only records whose plaintext `month` is one of these. */
  months?: readonly string[];
}

/** Where sealed records live: MongoDB in production, memory in tests. */
export interface RecordBackend {
  get(kind: Kind, id: string): Promise<RawRecord | null>;
  /** Records of this kind with any of these ids; missing ids are simply absent. */
  getMany(kind: Kind, ids: readonly string[]): Promise<RawRecord[]>;
  list(kind: Kind, filter?: ListFilter): Promise<RawRecord[]>;
  /** Insert or replace by `_id`. */
  putMany(records: readonly RawRecord[]): Promise<void>;
  deleteMany(kind: Kind, ids: readonly string[]): Promise<void>;
  /** Every record of a kind in `_id` order, one at a time, so a large kind never sits in memory. */
  scan(kind: Kind): AsyncIterable<RawRecord>;
}

export interface PutEntry<T> {
  id: string;
  data: T;
  month?: string;
}

export class RecordStore {
  constructor(
    private readonly backend: RecordBackend,
    private readonly ring: Keyring,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Read one record, or null if absent. Throws if it fails to decrypt or validate. */
  async get<T>(kind: Kind, id: string, schema: z.ZodType<T>): Promise<T | null> {
    const raw = await this.backend.get(kind, id);
    return raw ? this.open(raw, schema) : null;
  }

  /** Read many records by id. The map holds only the ids that exist. */
  async getMany<T>(
    kind: Kind,
    ids: readonly string[],
    schema: z.ZodType<T>,
  ): Promise<Map<string, T>> {
    if (ids.length === 0) return new Map();
    const raws = await this.backend.getMany(kind, [...new Set(ids)]);
    return new Map(raws.map((raw) => [raw._id, this.open(raw, schema)]));
  }

  /** Read all records of a kind, optionally limited to some months. */
  async list<T>(
    kind: Kind,
    schema: z.ZodType<T>,
    filter?: ListFilter,
  ): Promise<{ id: string; data: T }[]> {
    const raws = await this.backend.list(kind, filter);
    return raws.map((raw) => ({ id: raw._id, data: this.open(raw, schema) }));
  }

  async put<T>(kind: Kind, entry: PutEntry<T>): Promise<void> {
    await this.putMany(kind, [entry]);
  }

  /** Insert or replace many records of one kind. Safe to repeat: same input, same end state. */
  async putMany<T>(kind: Kind, entries: readonly PutEntry<T>[]): Promise<void> {
    if (entries.length === 0) return;
    const updatedAt = this.now();
    const records = entries.map(({ id, data, month }): RawRecord => {
      const sealed = sealRecord(this.ring, id, kind, data);
      return { _id: id, kind, ...sealed, ...(month === undefined ? {} : { month }), updatedAt };
    });
    await this.backend.putMany(records);
  }

  async delete(kind: Kind, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.backend.deleteMany(kind, ids);
  }

  /** Every record of a kind, decrypted and validated, streamed in `_id` order. */
  async *scan<T>(kind: Kind, schema: z.ZodType<T>): AsyncGenerator<{ id: string; data: T }> {
    for await (const raw of this.backend.scan(kind)) {
      yield { id: raw._id, data: this.open(raw, schema) };
    }
  }

  /** Every record of a kind exactly as stored (still encrypted), for backups. */
  scanRaw(kind: Kind): AsyncIterable<RawRecord> {
    return this.backend.scan(kind);
  }

  private open<T>(raw: RawRecord, schema: z.ZodType<T>): T {
    return schema.parse(openRecord(this.ring, raw._id, raw.kind, raw));
  }
}
