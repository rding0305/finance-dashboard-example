import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compareSnapshots,
  makeSnapshot,
  MAX_SNAPSHOT_CHARS,
  MAX_SNAPSHOTS_CHARS,
  MAX_SNAPSHOTS,
  readSnapshots,
  snapshotRows,
  SNAPSHOTS_KEY,
  withoutSnapshot,
  withSnapshot,
  writeSnapshots,
  type Snapshot,
} from './regressionSnapshots';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const NOW = new Date('2026-11-29T12:00:00.000Z');

const input = {
  id: 'a',
  label: 'Bills, Nov 29, 2026',
  source: 'bills.csv',
  target: 'bill',
  alpha: 0.1,
  l1Ratio: 0.5,
  r2: 0.9,
  rmse: 2.5,
  cvRmse: 3.1,
  spearman: 0.8,
  settings: 'Huber pass.',
  rawIntercept: 200,
  weights: [{ feature: 'temp', weight: -20, rawWeight: -2, mean: 50, sd: 10, constant: false }],
  labelColumn: 'month',
  badgeRules: [],
  rows: [
    { rowLabel: 'Jan', actual: 140, fitted: 141.5, residual: -1.5 },
    { rowLabel: 'Feb', actual: 130, fitted: 0.1 + 0.2, residual: 130 - (0.1 + 0.2) },
  ],
  now: NOW,
};

function snap(id: string): Snapshot {
  const made = makeSnapshot({ ...input, id, label: `Run ${id}` });
  if (!made.ok) throw new Error(made.error);
  return made.snapshot;
}

describe('regression snapshots', () => {
  it('keeps the run and gives back the same rows, residuals included', () => {
    const made = makeSnapshot(input);
    if (!made.ok) throw new Error(made.error);
    expect(made.snapshot).toMatchObject({
      id: 'a',
      savedAt: NOW.toISOString(),
      label: 'Bills, Nov 29, 2026',
      alpha: 0.1,
      l1Ratio: 0.5,
      r2: 0.9,
      cvRmse: 3.1,
      rows: { labels: ['Jan', 'Feb'], actual: [140, 130], fitted: [141.5, 0.1 + 0.2] },
    });
    expect(writeSnapshots([made.snapshot])).toBe(true);
    const [back] = readSnapshots();
    expect(back && snapshotRows(back)).toEqual(
      input.rows.map((r, i) => ({ ...r, rank: i + 1, badges: [] })),
    );
    expect(back?.weights).toEqual(input.weights);
  });

  it('keeps the newest 50, and says which old ones went', () => {
    let list: Snapshot[] = [];
    for (let i = 0; i < MAX_SNAPSHOTS; i++) {
      const out = withSnapshot(list, snap(String(i)));
      expect(out.dropped).toEqual([]);
      list = out.snapshots;
    }
    const out = withSnapshot(list, snap('new'));
    expect(out.snapshots).toHaveLength(MAX_SNAPSHOTS);
    expect(out.snapshots[0]?.id).toBe('new');
    expect(out.dropped.map((s) => s.id)).toEqual(['0']);
    expect(withoutSnapshot(out.snapshots, 'new')).toHaveLength(MAX_SNAPSHOTS - 1);
  });

  it('keeps each row’s rank and badges with the rules, and works them out for older snapshots', () => {
    const rules = [
      {
        column: 'fitted' as const,
        kind: 'top' as const,
        value: 50,
        label: 'High',
        tone: 'pine' as const,
      },
    ];
    const made = makeSnapshot({ ...input, badgeRules: rules });
    if (!made.ok) throw new Error(made.error);
    expect(made.snapshot.rows.rank).toEqual([1, 2]);
    expect(made.snapshot.rows.badges).toEqual([[0], []]);
    const rows = snapshotRows(made.snapshot);
    expect(rows.map((r) => [r.rank, r.badges.map((b) => b.label)])).toEqual([
      [1, ['High']],
      [2, []],
    ]);
    // Saved before ranks and badges: worked out from the fitted values and the rules.
    const older = { ...made.snapshot.rows };
    delete older.rank;
    delete older.badges;
    expect(snapshotRows({ ...made.snapshot, rows: older })).toEqual(rows);
  });

  it('compares with an earlier snapshot: rank movers, badge changes, weight shifts', () => {
    const run = (
      id: string,
      fitted: number[],
      labels: string[],
      weights: [string, number][],
      rules = [
        {
          column: 'fitted' as const,
          kind: 'gte' as const,
          value: 50,
          label: 'Big',
          tone: 'pine' as const,
        },
      ],
    ) => {
      const made = makeSnapshot({
        ...input,
        id,
        label: id,
        badgeRules: rules,
        weights: weights.map(([feature, weight]) => ({
          feature,
          weight,
          rawWeight: weight,
          mean: 0,
          sd: 1,
          constant: false,
        })),
        rows: fitted.map((f, i) => ({
          rowLabel: labels[i] ?? '',
          actual: f,
          fitted: f,
          residual: 0,
        })),
      });
      if (!made.ok) throw new Error(made.error);
      return made.snapshot;
    };
    const earlier = run(
      'before',
      [10, 60, 30, 20, 40],
      ['A', 'B', 'C', 'D', 'A'],
      [
        ['x', 1],
        ['y', -0.5],
        ['gone', 0.3],
      ],
    );
    const later = run(
      'after',
      [70, 20, 30, 25, 5, 55],
      ['A', 'B', 'C', 'D', 'A', 'E'],
      [
        ['x', 0.2],
        ['y', -0.5],
        ['new', 0.4],
      ],
    );
    const diff = compareSnapshots(later, earlier);
    expect(diff.matched).toBe(5);
    // Earlier ranks: A 5, B 1, C 3, D 4, A(2) 2. Later: A 1, B 5, C 3, D 4, A(2) 6, E 2.
    expect(diff.movers).toEqual([
      { label: 'A', before: 5, after: 1, change: 4 },
      { label: 'A (2)', before: 2, after: 6, change: -4 },
      { label: 'B', before: 1, after: 5, change: -4 },
    ]);
    expect(diff.badgeChanges).toEqual([
      { label: 'A', entered: ['Big'], exited: [] },
      { label: 'B', entered: [], exited: ['Big'] },
      { label: 'E', entered: ['Big'], exited: [] },
    ]);
    expect(diff.weightShifts).toEqual([
      { feature: 'x', before: 1, after: 0.2, change: -0.8 },
      { feature: 'new', before: null, after: 0.4, change: 0.4 },
      { feature: 'gone', before: 0.3, after: null, change: -0.3 },
    ]);
    // The same inputs always give the same answer.
    expect(compareSnapshots(later, earlier)).toEqual(diff);
  });

  it('drops the oldest to stay within the storage allowance, on save and on read', () => {
    const big = (id: string) => {
      const rows = Array.from({ length: 8000 }, (_, i) => ({
        rowLabel: `r${String(i)}`,
        actual: i / 3,
        fitted: i / 7,
        residual: i / 3 - i / 7,
      }));
      const made = makeSnapshot({ ...input, id, label: id, rows });
      if (!made.ok) throw new Error(made.error);
      return made.snapshot;
    };
    const size = JSON.stringify(big('x')).length;
    expect(size).toBeLessThan(MAX_SNAPSHOT_CHARS);
    const fits = Math.floor((MAX_SNAPSHOTS_CHARS - 2) / (size + 1));
    let list: Snapshot[] = [];
    for (let i = 0; i < fits; i++) {
      const out = withSnapshot(list, big(`b${String(i)}`));
      expect(out.dropped).toEqual([]);
      list = out.snapshots;
    }
    const out = withSnapshot(list, big('last'));
    expect(out.dropped.map((s) => s.id)).toEqual(['b0']);
    expect(JSON.stringify(out.snapshots).length).toBeLessThanOrEqual(MAX_SNAPSHOTS_CHARS);

    // Stored before the allowance: all shown; the next save trims to fit and names what went.
    localStorage.setItem(SNAPSHOTS_KEY, JSON.stringify([big('n'), ...out.snapshots]));
    const read = readSnapshots();
    expect(read.map((s) => s.id)).toEqual(['n', ...out.snapshots.map((s) => s.id)]);
    const next = withSnapshot(read, big('after'));
    expect(next.dropped.length).toBeGreaterThan(0);
    expect(JSON.stringify(next.snapshots).length).toBeLessThanOrEqual(MAX_SNAPSHOTS_CHARS);
  });

  it('skips malformed entries and treats unreadable storage as empty', () => {
    const good = snap('good');
    localStorage.setItem(
      SNAPSHOTS_KEY,
      JSON.stringify([
        good,
        { ...snap('uneven'), rows: { labels: ['a'], actual: [1, 2], fitted: [1] } },
        { ...snap('bad'), alpha: -1 },
        good,
        7,
      ]),
    );
    expect(readSnapshots().map((s) => s.id)).toEqual(['good']);
    localStorage.setItem(SNAPSHOTS_KEY, 'nope');
    expect(readSnapshots()).toEqual([]);
  });

  it('says why a run cannot be saved', () => {
    expect(makeSnapshot({ ...input, label: '  ' })).toEqual({
      ok: false,
      error: 'Type a name for this snapshot.',
    });
    expect(makeSnapshot({ ...input, rmse: Number.NaN })).toMatchObject({ ok: false });
    const rows = Array.from({ length: 10_000 }, (_, i) => ({
      rowLabel: `row ${String(i)} `.padEnd(80, 'x'),
      actual: i / 3,
      fitted: i / 7,
      residual: i / 3 - i / 7,
    }));
    const big = makeSnapshot({ ...input, rows });
    expect(big.ok).toBe(false);
    if (!big.ok) {
      expect(big.error).toMatch(
        /^This run is too big to keep as a snapshot \(1\.\d MB; the most is 0\.5 MB\)/,
      );
    }
    expect(MAX_SNAPSHOT_CHARS).toBe(500_000);
  });

  it('reports a save the browser refused', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(writeSnapshots([snap('a')])).toBe(false);
  });
});
