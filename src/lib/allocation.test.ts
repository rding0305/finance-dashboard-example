import { describe, expect, it } from 'vitest';
import { allocate, setupProblems, withContribution, type Bucket } from './allocation';

const bucket = (b: Partial<Bucket> & Pick<Bucket, 'id' | 'name' | 'targetBps'>): Bucket => ({
  tickers: [],
  catchAll: false,
  ...b,
});

/** The example: Core 50% (VOO), Factor Tilt 20% (AVUV), Active Satellite 30% (everything else). */
const example = [
  bucket({ id: 'core', name: 'Core', targetBps: 5000, tickers: ['VOO'] }),
  bucket({ id: 'tilt', name: 'Factor Tilt', targetBps: 2000, tickers: ['AVUV'] }),
  bucket({ id: 'sat', name: 'Active Satellite', targetBps: 3000, catchAll: true }),
];

describe('setupProblems', () => {
  it('accepts targets that add up to 100% and one catch-all', () => {
    expect(setupProblems(example)).toEqual([]);
  });

  it('names each problem', () => {
    expect(setupProblems([])).toEqual(['Add at least one bucket.']);
    expect(
      setupProblems([
        bucket({ id: 'a', name: 'A', targetBps: 6000, tickers: ['VOO'], catchAll: true }),
        bucket({ id: 'b', name: 'a', targetBps: 2750, tickers: ['VOO'], catchAll: true }),
        bucket({ id: 'c', name: ' ', targetBps: 0 }),
      ]),
    ).toEqual([
      'Give every bucket a name.',
      'Give each bucket its own name.',
      'The targets add up to 87.5%; they must add up to 100%.',
      'Only one bucket can take everything else.',
      'VOO is in both A and a; put it in one.',
    ]);
  });
});

describe('allocate', () => {
  const holdings = [
    { ticker: 'VOO', worthCents: 300_000 },
    { ticker: 'AVUV', worthCents: 200_000 },
    { ticker: 'BNKA', worthCents: 400_000 },
    { ticker: 'NVDA', worthCents: 100_000 },
    { ticker: 'NEW', worthCents: null },
  ];

  it('sorts holdings into buckets, with the rest in the catch-all', () => {
    const a = allocate(example, holdings);
    expect(a.totalCents).toBe(1_000_000);
    expect(a.unpriced).toEqual(['NEW']);
    expect(a.unassigned).toBeNull();
    expect(a.rows).toEqual([
      {
        id: 'core',
        name: 'Core',
        valueCents: 300_000,
        currentBps: 3000,
        targetBps: 5000,
        driftBps: -2000,
        toTargetCents: 200_000,
        tickers: ['VOO'],
      },
      {
        id: 'tilt',
        name: 'Factor Tilt',
        valueCents: 200_000,
        currentBps: 2000,
        targetBps: 2000,
        driftBps: 0,
        toTargetCents: 0,
        tickers: ['AVUV'],
      },
      {
        id: 'sat',
        name: 'Active Satellite',
        valueCents: 500_000,
        currentBps: 5000,
        targetBps: 3000,
        driftBps: 2000,
        toTargetCents: -200_000,
        tickers: ['BNKA', 'NVDA'],
      },
    ]);
    expect(a.underweight).toBe('core');
  });

  it('shows holdings in no bucket on their own line, with a target of 0, when nothing catches them', () => {
    const noCatchAll = example.map((b) => ({ ...b, catchAll: false }));
    const a = allocate(noCatchAll, holdings);
    expect(a.unassigned).toMatchObject({
      name: 'Not in a bucket',
      valueCents: 500_000,
      currentBps: 5000,
      targetBps: 0,
      driftBps: 5000,
      tickers: ['BNKA', 'NVDA'],
    });
    expect(a.rows.find((r) => r.id === 'sat')).toMatchObject({ valueCents: 0, driftBps: -3000 });
    // Core is 20 points under and Satellite 30: Satellite is furthest below.
    expect(a.underweight).toBe('sat');
  });

  it('has no furthest-below bucket when every bucket is on target, and copes with nothing priced', () => {
    const on = allocate(example, [
      { ticker: 'VOO', worthCents: 500 },
      { ticker: 'AVUV', worthCents: 200 },
      { ticker: 'X', worthCents: 300 },
    ]);
    expect(on.underweight).toBeNull();
    const none = allocate(example, [{ ticker: 'VOO', worthCents: null }]);
    expect(none.totalCents).toBe(0);
    expect(none.rows.map((r) => r.currentBps)).toEqual([0, 0, 0]);
    expect(none.underweight).toBe('core'); // 50 points under, the most
  });
});

describe('withContribution', () => {
  it('previews the whole contribution going to the bucket furthest below target', () => {
    const a = allocate(example, [
      { ticker: 'VOO', worthCents: 300_000 },
      { ticker: 'AVUV', worthCents: 200_000 },
      { ticker: 'BNKA', worthCents: 500_000 },
    ]);
    const p = withContribution(example, a, 140_000);
    expect(p?.to).toBe('core');
    expect(p?.allocation.totalCents).toBe(1_140_000);
    expect(p?.allocation.rows.map((r) => [r.id, r.valueCents, r.currentBps, r.driftBps])).toEqual([
      ['core', 440_000, 3860, -1140],
      ['tilt', 200_000, 1754, -246],
      ['sat', 500_000, 4386, 1386],
    ]);
    // The real figures are untouched.
    expect(a.rows[0]?.valueCents).toBe(300_000);
    expect(withContribution(example, a, 0)).toBeNull();
  });

  it('has nothing to preview when no bucket is below target', () => {
    const on = allocate(example, [
      { ticker: 'VOO', worthCents: 500 },
      { ticker: 'AVUV', worthCents: 200 },
      { ticker: 'X', worthCents: 300 },
    ]);
    expect(withContribution(example, on, 140_000)).toBeNull();
  });
});

describe('stocks held apart', () => {
  const held = [
    { ticker: 'VOO', worthCents: 30_000 },
    { ticker: 'NVDA', worthCents: 10_000 },
    { ticker: 'BNKA', worthCents: 960_000 },
  ];

  it('are in no bucket and in no share', () => {
    const a = allocate(example, held, ['BNKA']);
    expect(a.apart).toEqual({ valueCents: 960_000, tickers: ['BNKA'] });
    expect(a.totalCents).toBe(40_000);
    // Core is 75% of the buckets, not 3% of everything.
    expect(a.rows.map((r) => [r.id, r.currentBps])).toEqual([
      ['core', 7500],
      ['tilt', 0],
      ['sat', 2500],
    ]);
    expect(a.rows.find((r) => r.id === 'sat')?.tickers).toEqual(['NVDA']);
    // Counted as usual when not held apart.
    expect(allocate(example, held).apart).toBeNull();
    expect(allocate(example, held).totalCents).toBe(1_000_000);
  });

  it('stay apart in the contribution preview', () => {
    const a = allocate(example, held, ['BNKA']);
    const next = withContribution(example, a, 10_000);
    expect(next?.allocation.apart).toEqual({ valueCents: 960_000, tickers: ['BNKA'] });
    expect(next?.allocation.totalCents).toBe(50_000);
  });

  it("can't also be named in a bucket", () => {
    expect(setupProblems(example, ['BNKA'])).toEqual([]);
    expect(setupProblems(example, ['VOO'])).toEqual([
      'VOO is held apart and also in Core; take it out of one.',
    ]);
  });

  it('leaves every bucket at 0% when they are all you hold', () => {
    const a = allocate(example, [{ ticker: 'BNKA', worthCents: 960_000 }], ['BNKA']);
    expect(a.totalCents).toBe(0);
    // The largest target is then the one furthest below.
    expect(a.underweight).toBe('core');
  });
});
