/**
 * MongoDB RecordBackend. The client is cached on the module so warm serverless invocations reuse
 * one connection pool instead of opening a new one per request.
 */
import { Binary, MongoClient, type Collection, type Db } from 'mongodb';
import type { Kind, ListFilter, RawRecord, RecordBackend } from './store.js';

export interface StoredDoc {
  _id: string;
  kind: Kind;
  k: number;
  iv: Binary;
  ct: Binary;
  tag: Binary;
  month?: string;
  updatedAt: Date;
}

const cache: { client?: MongoClient; db?: Promise<Db> } = {};

/** Connect once per process. Fails fast (5 s) rather than hanging a function until its timeout. */
export function getDb(uri: string, dbName: string): Promise<Db> {
  if (!cache.db) {
    const client = new MongoClient(uri, {
      appName: 'household-finance',
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 5_000,
    });
    cache.client = client;
    cache.db = client.connect().then((c) => c.db(dbName));
    // Let a later request retry instead of caching a failed connection forever, and close the
    // failed client so retries don't pile up sockets and timers.
    cache.db.catch(() => {
      delete cache.db;
      if (cache.client === client) delete cache.client;
      void client.close().catch(() => undefined);
    });
  }
  return cache.db;
}

/**
 * Close the cached client (tests and scripts; serverless functions keep it open). The cache is one
 * per process, so this relies on each test file having its own module copy (vitest's default).
 */
export async function closeDb(): Promise<void> {
  const client = cache.client;
  delete cache.db;
  delete cache.client;
  await client?.close();
}

function toDoc(r: RawRecord): StoredDoc {
  return {
    _id: r._id,
    kind: r.kind,
    k: r.k,
    iv: new Binary(r.iv),
    ct: new Binary(r.ct),
    tag: new Binary(r.tag),
    ...(r.month === undefined ? {} : { month: r.month }),
    updatedAt: r.updatedAt,
  };
}

/** Exported for tests. Uses Binary.value(): Binary.buffer may extend past the content. */
export function fromDoc(d: StoredDoc): RawRecord {
  return {
    _id: d._id,
    kind: d.kind,
    k: d.k,
    iv: d.iv.value(),
    ct: d.ct.value(),
    tag: d.tag.value(),
    ...(d.month === undefined ? {} : { month: d.month }),
    updatedAt: d.updatedAt,
  };
}

export class MongoBackend implements RecordBackend {
  private indexesReady: Promise<unknown> | undefined;

  constructor(private readonly db: Db) {}

  private async collection(): Promise<Collection<StoredDoc>> {
    const col = this.db.collection<StoredDoc>('records');
    this.indexesReady ??= col.createIndex({ kind: 1, month: 1 });
    await this.indexesReady;
    return col;
  }

  async get(kind: Kind, id: string): Promise<RawRecord | null> {
    const doc = await (await this.collection()).findOne({ _id: id, kind });
    return doc ? fromDoc(doc) : null;
  }

  async getMany(kind: Kind, ids: readonly string[]): Promise<RawRecord[]> {
    if (ids.length === 0) return [];
    const docs = await (await this.collection()).find({ kind, _id: { $in: [...ids] } }).toArray();
    return docs.map(fromDoc);
  }

  async list(kind: Kind, filter?: ListFilter): Promise<RawRecord[]> {
    const query = filter?.months ? { kind, month: { $in: [...filter.months] } } : { kind };
    const docs = await (await this.collection()).find(query).toArray();
    return docs.map(fromDoc);
  }

  async putMany(records: readonly RawRecord[]): Promise<void> {
    if (records.length === 0) return;
    await (
      await this.collection()
    ).bulkWrite(
      records.map((r) => ({
        replaceOne: { filter: { _id: r._id }, replacement: toDoc(r), upsert: true },
      })),
      { ordered: false },
    );
  }

  async deleteMany(kind: Kind, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await (await this.collection()).deleteMany({ kind, _id: { $in: [...ids] } });
  }

  async *scan(kind: Kind): AsyncGenerator<RawRecord> {
    const cursor = (await this.collection()).find({ kind }).sort({ _id: 1 }).batchSize(500);
    try {
      for await (const doc of cursor) yield fromDoc(doc);
    } finally {
      await cursor.close();
    }
  }
}
