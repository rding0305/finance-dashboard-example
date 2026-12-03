/**
 * The live record on paper (src/lib/paperRecord.ts), worked out on the server from every saved
 * month-end and stored as one small `settings` record. The record runs for years, and the read
 * API sends only the last 13 month-ends, so the browser is sent this summary instead. It is
 * worked out again after each nightly save and each manual price refresh: nothing in it is
 * carried from one run to the next, so a corrected month-end corrects the record.
 */
import { todayIn } from '../../src/lib/dates.js';
import {
  paperRecord,
  paperRecordStoredSchema,
  type PaperRecord,
} from '../../src/lib/paperRecord.js';
import { snapshotRecordSchema } from '../../src/lib/snapshots.js';
import type { RecordStore } from './store.js';

export const PAPER_RECORD_ID = 'paper-record';

/** Works the record out from every saved month-end and stores it. */
export async function savePaperRecord(deps: {
  store: RecordStore;
  now: () => Date;
}): Promise<{ monthEnds: number; months: number | null }> {
  const snapshots = (await deps.store.list('snapshot', snapshotRecordSchema)).map((s) => s.data);
  const now = deps.now();
  const asOf = todayIn(now);
  const record = paperRecord(snapshots, asOf);
  const data = paperRecordStoredSchema.parse({ computedAt: now.toISOString(), asOf, record });
  await deps.store.put('settings', { id: PAPER_RECORD_ID, data });
  return { monthEnds: snapshots.length, months: record?.months ?? null };
}

/** The stored record; null before the first run, or until a month-end has settled. */
export async function readPaperRecord(store: RecordStore): Promise<PaperRecord | null> {
  const saved = await store.get('settings', PAPER_RECORD_ID, paperRecordStoredSchema);
  return saved?.record ?? null;
}
