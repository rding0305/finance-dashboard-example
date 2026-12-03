import { describe, expect, it } from 'vitest';
import type { RawRecord } from '../api/_lib/store.js';
import { describeCounts, keyVersions, parseRestoreArgs, USAGE } from './restorePlan.js';

describe('parseRestoreArgs', () => {
  it('takes one file and an optional --check', () => {
    expect(parseRestoreArgs(['backup.jsonl'])).toEqual({ file: 'backup.jsonl', checkOnly: false });
    expect(parseRestoreArgs(['--check', 'backup.jsonl'])).toEqual({
      file: 'backup.jsonl',
      checkOnly: true,
    });
  });

  it('refuses no file, two files, or an unknown option', () => {
    expect(parseRestoreArgs([])).toEqual({ error: USAGE });
    expect(parseRestoreArgs(['a', 'b'])).toEqual({ error: USAGE });
    expect(parseRestoreArgs(['a', '--force'])).toEqual({
      error: `Unknown option --force. ${USAGE}`,
    });
  });
});

describe('keyVersions', () => {
  it('lists each data key version once, lowest first', () => {
    const r = (k: number) => ({ k }) as RawRecord;
    expect(keyVersions([r(2), r(1), r(2)])).toEqual([1, 2]);
    expect(keyVersions([])).toEqual([]);
  });
});

describe('describeCounts', () => {
  it('names what the backup holds, singular or plural, skipping empty kinds', () => {
    expect(
      describeCounts({
        item: 1,
        account: 3,
        txn: 412,
        rule: 0,
        budget: 2,
        settings: 1,
        plan: 0,
        log: 0,
        report: 0,
        lot: 0,
        watch: 0,
        quote: 0,
        snapshot: 0,
      }),
    ).toBe('1 bank, 3 accounts, 412 transactions, 2 months of budgets, 1 settings record');
    expect(
      describeCounts({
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
      }),
    ).toBe('no records');
  });
});
