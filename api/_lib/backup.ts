/**
 * Encrypted backups: every record exactly as stored (still encrypted), one JSON object per line.
 *
 *   {"type":"header","format":"household-finance-backup","version":1,"createdAt":"…"}
 *   {"type":"record","_id":"…","kind":"txn","k":1,"iv":"…","ct":"…","tag":"…","month":"…",…}
 *   …
 *   {"type":"manifest","records":412,"counts":{"item":1,…},"sha256":"…"}
 *
 * The manifest's SHA-256 covers every byte before it, so a truncated or edited file is refused.
 * A backup is useless without DATA_KEY_V1 (and any later DATA_KEY_Vn) to decrypt it, and restoring
 * it for real use also needs the same ID_HMAC_KEY, so future syncs find the same records.
 *
 * Writing streams (the route never holds the whole database); reading is for the restore script,
 * which runs locally and can hold a file in memory.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { monthSchema } from '../../src/lib/commonSchemas.js';
import { accountRecordSchema, txnRecordSchema } from '../../src/lib/plaidSchemas.js';
import { logRecordSchema } from '../../src/lib/log.js';
import { reportRecordSchema } from '../../src/lib/reports.js';
import { planRecordSchema } from '../../src/lib/plans.js';
import { ruleRecordSchema } from '../../src/lib/rules.js';
import { budgetRecordSchema } from './budgets.js';
import { DecryptError, openRecord, type Keyring } from './crypto.js';
import { itemRecordId, itemRecordSchema } from './items.js';
import { factorsRecordSchema } from './factors.js';
import { backupStatusRecordSchema, settingsRecordSchema } from './settings.js';
import { lotRecordSchema, watchRecordSchema } from '../../src/lib/shares.js';
import { quoteRecordSchema } from './quotes.js';
import { snapshotRecordSchema } from '../../src/lib/snapshots.js';
import { KINDS, type Kind, type RawRecord, type RecordBackend, type RecordStore } from './store.js';

export const BACKUP_FORMAT = 'household-finance-backup';
export const BACKUP_VERSION = 1;

/** What each kind must decrypt to. A restore checks every record against these. */
const KIND_SCHEMAS: Record<Kind, z.ZodType> = {
  item: itemRecordSchema,
  account: accountRecordSchema,
  txn: txnRecordSchema,
  rule: ruleRecordSchema,
  budget: budgetRecordSchema,
  // The household settings record, the record of when the last backup was made, or the public
  // market factors kept for residual momentum.
  settings: z.union([settingsRecordSchema, backupStatusRecordSchema, factorsRecordSchema]),
  plan: planRecordSchema,
  log: logRecordSchema,
  report: reportRecordSchema,
  lot: lotRecordSchema,
  watch: watchRecordSchema,
  quote: quoteRecordSchema,
  snapshot: snapshotRecordSchema,
};

/** A problem with a backup file or a restore, in words the person running the script can act on. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

const headerSchema = z.strictObject({
  type: z.literal('header'),
  format: z.literal(BACKUP_FORMAT),
  version: z.literal(BACKUP_VERSION),
  createdAt: z.iso.datetime(),
});

const recordLineSchema = z.strictObject({
  type: z.literal('record'),
  _id: z.string().min(1).max(200),
  kind: z.enum(KINDS),
  k: z.number().int().positive(),
  iv: z.base64().max(64),
  ct: z.base64().max(16 * 1024 * 1024),
  tag: z.base64().max(64),
  month: monthSchema.optional(),
  updatedAt: z.iso.datetime(),
});

const count = z.number().int().nonnegative();
const manifestSchema = z.strictObject({
  type: z.literal('manifest'),
  records: count,
  counts: z.strictObject({
    item: count,
    account: count,
    txn: count,
    rule: count,
    budget: count,
    settings: count,
    // Backups made before plans existed have no plan count.
    plan: count.default(0),
    // Backups made before the Log existed have no log count.
    log: count.default(0),
    report: count.default(0),
    // Backups made before Shares existed have none of these.
    lot: count.default(0),
    watch: count.default(0),
    quote: count.default(0),
    // Backups made before month-end snapshots existed have none.
    snapshot: count.default(0),
  }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type Counts = Record<Kind, number>;

/**
 * The order kinds are written in. Banks come first on purpose: a sync can run while a backup
 * streams, and a bank's cursor saved before its transactions can only be older than them, so after
 * a restore the next sync re-sends some transactions (applied idempotently) rather than skipping
 * any. Transactions before banks could pair a newer cursor with missing transactions.
 */
export const BACKUP_ORDER = [
  'item',
  'account',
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
  'txn',
] as const satisfies readonly Kind[];
export type BackupManifest = z.infer<typeof manifestSchema>;

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function zeroCounts(): Counts {
  return {
    item: 0,
    account: 0,
    txn: 0,
    rule: 0,
    budget: 0,
    settings: 0,
    plan: 0,
    log: 0,
    report: 0,
    lot: 0,
    watch: 0,
    quote: 0,
    snapshot: 0,
  };
}

/**
 * The backup file, line by line (each ends in "\n"), streamed from the store. Ends with the
 * manifest; a stream that stops early has none, and the restore refuses it.
 */
export async function* backupLines(store: RecordStore, now: Date): AsyncGenerator<string> {
  const hash = createHash('sha256');
  const counts = zeroCounts();
  const line = (value: unknown) => {
    const text = `${JSON.stringify(value)}\n`;
    hash.update(text, 'utf8');
    return text;
  };

  yield line({
    type: 'header',
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: now.toISOString(),
  });
  for (const kind of BACKUP_ORDER) {
    for await (const r of store.scanRaw(kind)) {
      counts[kind]++;
      yield line({
        type: 'record',
        _id: r._id,
        kind: r.kind,
        k: r.k,
        iv: b64(r.iv),
        ct: b64(r.ct),
        tag: b64(r.tag),
        ...(r.month === undefined ? {} : { month: r.month }),
        updatedAt: r.updatedAt.toISOString(),
      });
    }
  }
  const manifest: BackupManifest = {
    type: 'manifest',
    records: Object.values(counts).reduce((s, n) => s + n, 0),
    counts,
    sha256: hash.digest('hex'),
  };
  yield `${JSON.stringify(manifest)}\n`;
}

export interface ParsedBackup {
  createdAt: string;
  manifest: BackupManifest;
  records: RawRecord[];
}

function parseLine<T>(schema: z.ZodType<T>, text: string, what: string): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BackupError(`${what} is not valid JSON.`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BackupError(`${what} is not in the expected format.`);
  return parsed.data;
}

/**
 * Check a backup file's structure, checksum and counts, and decode its records. Doesn't decrypt:
 * see verifyRecords.
 */
export function parseBackup(text: string): ParsedBackup {
  if (!text.startsWith('{"type":"header"')) {
    throw new BackupError(
      "This isn't a backup from this app (an export can't be restored; use the encrypted backup).",
    );
  }
  if (!text.endsWith('\n')) {
    throw new BackupError('The backup is incomplete: it ends part-way. Download it again.');
  }
  const body = text.slice(0, -1);
  const manifestStart = body.lastIndexOf('\n') + 1;
  if (manifestStart === 0) {
    throw new BackupError('The backup is incomplete: the manifest is missing. Download it again.');
  }

  const header = parseLine(headerSchema, body.slice(0, body.indexOf('\n')), 'The first line');
  const manifestText = body.slice(manifestStart);
  if (!manifestText.startsWith('{"type":"manifest"')) {
    throw new BackupError('The backup is incomplete: the manifest is missing. Download it again.');
  }
  const manifest = parseLine(manifestSchema, manifestText, 'The manifest');
  const actual = createHash('sha256').update(text.slice(0, manifestStart), 'utf8').digest('hex');
  if (actual !== manifest.sha256) {
    throw new BackupError(
      "The backup's checksum doesn't match: the file was changed or damaged after it was made.",
    );
  }

  const lines = body
    .slice(0, manifestStart - 1)
    .split('\n')
    .slice(1);
  const counts = zeroCounts();
  const seen = new Set<string>();
  const records = lines.map((text, i): RawRecord => {
    const r = parseLine(recordLineSchema, text, `Record ${String(i + 1)}`);
    if (seen.has(r._id)) throw new BackupError(`Record ${String(i + 1)} repeats an earlier id.`);
    seen.add(r._id);
    counts[r.kind]++;
    return {
      _id: r._id,
      kind: r.kind,
      k: r.k,
      iv: new Uint8Array(Buffer.from(r.iv, 'base64')),
      ct: new Uint8Array(Buffer.from(r.ct, 'base64')),
      tag: new Uint8Array(Buffer.from(r.tag, 'base64')),
      ...(r.month === undefined ? {} : { month: r.month }),
      updatedAt: new Date(r.updatedAt),
    };
  });

  if (records.length !== manifest.records || KINDS.some((k) => counts[k] !== manifest.counts[k])) {
    throw new BackupError("The backup's record counts don't match its manifest.");
  }
  return { createdAt: header.createdAt, manifest, records };
}

/**
 * Decrypt every record and check it against its kind's schema. Also checks ID_HMAC_KEY against
 * the linked banks: their record ids are an HMAC of Plaid's id, so a different key would make the
 * next sync create duplicates.
 */
export function verifyRecords(records: readonly RawRecord[], ring: Keyring): Counts {
  const counts = zeroCounts();
  records.forEach((raw, i) => {
    const where = `Record ${String(i + 1)} of ${String(records.length)} (${raw.kind})`;
    if (!ring.dataKeys.has(raw.k)) {
      throw new BackupError(`${where} needs DATA_KEY_V${String(raw.k)}, which wasn't provided.`);
    }
    let value: unknown;
    try {
      value = openRecord(ring, raw._id, raw.kind, raw);
    } catch (error) {
      if (error instanceof DecryptError) {
        throw new BackupError(
          `${where} didn't decrypt. Check DATA_KEY_V${String(raw.k)} against your password manager.`,
        );
      }
      throw error;
    }
    const parsed = KIND_SCHEMAS[raw.kind].safeParse(value);
    if (!parsed.success) throw new BackupError(`${where} decrypted but isn't a valid record.`);
    if (raw.kind === 'item') {
      const item = parsed.data as z.infer<typeof itemRecordSchema>;
      if (itemRecordId(ring, item.plaidItemId) !== raw._id) {
        throw new BackupError(
          "ID_HMAC_KEY doesn't match the one this backup was made with. Use the one from your password manager.",
        );
      }
    }
    counts[raw.kind]++;
  });
  return counts;
}

const RESTORE_BATCH = 500;

/** True when the database holds no record of any kind. */
export async function isEmpty(backend: RecordBackend): Promise<boolean> {
  for (const kind of KINDS) {
    const records = backend.scan(kind)[Symbol.asyncIterator]();
    const first = await records.next();
    await records.return?.();
    if (!first.done) return false;
  }
  return true;
}

/**
 * Load verified records into an empty database, then read everything back and decrypt it again.
 * Refuses a database that already has any record, so a restore never merges or overwrites.
 */
export async function restoreRecords(
  backend: RecordBackend,
  records: readonly RawRecord[],
  ring: Keyring,
): Promise<Counts> {
  if (!(await isEmpty(backend))) {
    throw new BackupError('That database already has data. Restore only into an empty database.');
  }
  for (let i = 0; i < records.length; i += RESTORE_BATCH) {
    await backend.putMany(records.slice(i, i + RESTORE_BATCH));
  }
  const readBack: RawRecord[] = [];
  for (const kind of KINDS) for await (const r of backend.scan(kind)) readBack.push(r);
  if (readBack.length !== records.length) {
    throw new BackupError(
      `Only ${String(readBack.length)} of ${String(records.length)} records were written.`,
    );
  }
  return verifyRecords(readBack, ring);
}
