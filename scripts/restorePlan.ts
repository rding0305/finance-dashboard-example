/** The testable parts of `npm run restore`: arguments, key versions and the summary wording. */
import type { Counts } from '../api/_lib/backup.js';
import type { RawRecord } from '../api/_lib/store.js';

export interface RestoreArgs {
  file: string;
  /** Verify the file and keys only; write nothing. */
  checkOnly: boolean;
}

export const USAGE =
  'Usage: npm run restore:check <backup file> (check only), or npm run restore <backup file>';

export function parseRestoreArgs(argv: readonly string[]): RestoreArgs | { error: string } {
  const files = argv.filter((a) => !a.startsWith('--'));
  const flags = argv.filter((a) => a.startsWith('--'));
  const unknown = flags.find((f) => f !== '--check');
  if (unknown) return { error: `Unknown option ${unknown}. ${USAGE}` };
  if (files.length !== 1 || !files[0]) return { error: USAGE };
  return { file: files[0], checkOnly: flags.includes('--check') };
}

/** Data key versions the records were sealed with, lowest first. */
export function keyVersions(records: readonly RawRecord[]): number[] {
  return [...new Set(records.map((r) => r.k))].sort((a, b) => a - b);
}

const NAMES: [keyof Counts, string, string][] = [
  ['item', 'bank', 'banks'],
  ['account', 'account', 'accounts'],
  ['txn', 'transaction', 'transactions'],
  ['rule', 'rule', 'rules'],
  ['budget', 'month of budgets', 'months of budgets'],
  ['settings', 'settings record', 'settings records'],
  ['plan', 'plan', 'plans'],
  ['log', 'log entry', 'log entries'],
  ['report', 'report', 'reports'],
];

/** "1 bank, 3 accounts, 412 transactions, …", skipping kinds with none. */
export function describeCounts(counts: Counts): string {
  const parts = NAMES.filter(([kind]) => counts[kind] > 0).map(
    ([kind, one, many]) => `${String(counts[kind])} ${counts[kind] === 1 ? one : many}`,
  );
  return parts.length > 0 ? parts.join(', ') : 'no records';
}
