/** In-memory RecordBackend for tests. Behaves like the MongoDB backend, per the contract tests. */
import type { Kind, ListFilter, RawRecord, RecordBackend } from './store.js';

export class MemoryBackend implements RecordBackend {
  /** Exposed so tests can inspect or tamper with what was stored. */
  readonly records = new Map<string, RawRecord>();

  get(kind: Kind, id: string): Promise<RawRecord | null> {
    const raw = this.records.get(id);
    return Promise.resolve(raw?.kind === kind ? structuredClone(raw) : null);
  }

  getMany(kind: Kind, ids: readonly string[]): Promise<RawRecord[]> {
    const out = ids
      .map((id) => this.records.get(id))
      .filter((r): r is RawRecord => r?.kind === kind);
    return Promise.resolve(out.map((r) => structuredClone(r)));
  }

  list(kind: Kind, filter?: ListFilter): Promise<RawRecord[]> {
    const months = filter?.months;
    const out = [...this.records.values()].filter(
      (r) => r.kind === kind && (!months || (r.month !== undefined && months.includes(r.month))),
    );
    return Promise.resolve(out.map((r) => structuredClone(r)));
  }

  putMany(records: readonly RawRecord[]): Promise<void> {
    for (const r of records) this.records.set(r._id, structuredClone(r));
    return Promise.resolve();
  }

  async *scan(kind: Kind): AsyncGenerator<RawRecord> {
    const ids = [...this.records.keys()].sort();
    for (const id of ids) {
      const raw = this.records.get(id);
      // Await between records, like a real cursor, so callers can't depend on it being sync.
      if (raw?.kind === kind) yield await Promise.resolve(structuredClone(raw));
    }
  }

  deleteMany(kind: Kind, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (this.records.get(id)?.kind === kind) this.records.delete(id);
    }
    return Promise.resolve();
  }
}
