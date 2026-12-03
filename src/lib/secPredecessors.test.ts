import { describe, expect, it } from 'vitest';
import type { SecFact } from './fundamentals.js';
import { joinPredecessors, PREDECESSOR_CIKS, type FiledFigures } from './secPredecessors.js';

const fact = (end: string, filed: string, val: number, form = '10-K'): SecFact => ({
  end,
  filed,
  val,
  form,
});

const now: FiledFigures = {
  eps: [{ start: '2024-07-01', end: '2024-09-30', filed: '2024-11-06', val: 11 }],
  facts: {
    // A comparative for the year before, then its own first quarter.
    Assets: [fact('2023-12-31', '2024-11-06', 120, '10-Q'), fact('2024-09-30', '2024-11-06', 130)],
  },
};
const before: FiledFigures = {
  eps: [
    { start: '2023-01-01', end: '2023-12-31', filed: '2024-02-23', val: 40 },
    // Still filing as a subsidiary once the new registrant has started:
    { start: '2024-07-01', end: '2024-09-30', filed: '2024-11-06', val: 1 },
  ],
  facts: {
    Assets: [
      fact('2022-12-31', '2023-02-24', 100),
      fact('2023-12-31', '2024-02-23', 118),
      fact('2024-09-30', '2024-11-06', 50),
      fact('2024-12-31', '2025-02-25', 55),
    ],
    InventoryNet: [fact('2023-12-31', '2024-02-23', 7)],
  },
};

describe('joinPredecessors', () => {
  it("puts the earlier registrant's filings in front, up to the new one's first report", () => {
    const joined = joinPredecessors(now, [before]);
    expect(joined?.facts['Assets']?.map((f) => [f.end, f.val])).toEqual([
      ['2022-12-31', 100],
      ['2023-12-31', 118],
      ['2023-12-31', 120],
      ['2024-09-30', 130],
    ]);
    expect(joined?.facts['InventoryNet']?.map((f) => f.val)).toEqual([7]);
    expect(joined?.eps.map((e) => e.val)).toEqual([40, 11]);
    expect(now.facts['Assets']).toHaveLength(2); // the input isn't changed
  });

  it('uses the earlier filings in full until the new registrant has reported', () => {
    for (const current of [null, { eps: [], facts: {} }]) {
      const joined = joinPredecessors(current, [before]);
      expect(joined?.facts['Assets']?.map((f) => f.val)).toEqual([100, 118, 50, 55]);
      expect(joined?.eps.map((e) => e.val)).toEqual([40, 1]);
    }
  });

  it("isn't ended early by a prospectus from the new registrant", () => {
    const withProspectus: FiledFigures = {
      ...now,
      facts: {
        ...now.facts,
        'dei:EntityCommonStockSharesOutstanding': [fact('2023-06-30', '2023-07-01', 9, 'S-4')],
      },
    };
    const assets = joinPredecessors(withProspectus, [before])?.facts['Assets']?.map((f) => f.val);
    expect(assets).toContain(118); // the earlier registrant's 10-K of February 2024 still counts
    expect(assets).not.toContain(50);
  });

  it('leaves a company alone when there is nothing earlier', () => {
    expect(joinPredecessors(now, [])).toBe(now);
    expect(joinPredecessors(now, [null])).toBe(now);
    expect(joinPredecessors(null, [null])).toBeNull();
  });

  it('orders several earlier registrants oldest first', () => {
    const oldest: FiledFigures = {
      eps: [],
      facts: { Assets: [fact('2019-12-31', '2020-02-20', 60)] },
    };
    const joined = joinPredecessors(now, [before, oldest]);
    expect(joined?.facts['Assets']?.map((f) => f.val)).toEqual([60, 100, 118, 120, 130]);
  });
});

describe('PREDECESSOR_CIKS', () => {
  it('matches the list in scripts/build_historical_panel.py', () => {
    expect(PREDECESSOR_CIKS).toEqual({ XOM: [34088], BLK: [1364742], APO: [1411494] });
  });
});
