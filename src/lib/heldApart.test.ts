import { describe, expect, it } from 'vitest';
import { apartStocks, DEFAULT_TAX_BPS, NEW_PLAN_LOT_DAYS, taxOn } from './heldApart';
import type { LotRecord } from './shares';

const lot = (id: string, date: string, costCents: number, over: Partial<LotRecord> = {}) => ({
  id,
  data: {
    ticker: 'BNKA',
    owner: 'p1' as const,
    date,
    sharesE4: 100_000,
    costCents,
    aspp: true,
    sales: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  },
});
const TODAY = '2026-12-01';
/** $183.87 a share: ten shares are worth $1,838.70. */
const price = () => 18_387;

describe('the registered figures', () => {
  it('are 15% tax on a long-term gain and 35 days for a new plan lot', () => {
    expect([DEFAULT_TAX_BPS, NEW_PLAN_LOT_DAYS]).toEqual([1500, 35]);
    expect(taxOn(64_000, 1500)).toBe(9_600);
    expect(taxOn(-500, 1500)).toBe(0);
    expect(taxOn(0, 1500)).toBe(0);
  });
});

describe('apartStocks', () => {
  it('lists a lot to sell only when it is long-term and worth at least its cost', () => {
    const [bnka] = apartStocks(
      [
        // Long-term and above its cost: listed, with its tax.
        lot('old-up', '2025-06-30', 150_000),
        // Long-term but below its cost: stays.
        lot('old-down', '2025-08-29', 200_000),
        // Above its cost but not long-term: stays.
        lot('young-up', '2026-03-31', 180_000),
        // Neither.
        lot('young-down', '2026-08-31', 214_510),
      ],
      ['BNKA'],
      TODAY,
      price,
    );
    expect(bnka?.worthCents).toBe(4 * 183_870);
    expect(bnka?.newPlanLots).toEqual([]);
    expect(bnka?.toSell).toEqual([
      {
        id: 'old-up',
        date: '2025-06-30',
        sharesE4: 100_000,
        costCents: 150_000,
        worthCents: 183_870,
        gainCents: 33_870,
        longTermFrom: '2026-07-01',
        taxed: true,
        // 15% of the $338.70 gain.
        taxCents: 5_081,
        keepCents: 178_789,
      },
    ]);
    expect(bnka?.waiting).toEqual({
      lots: 3,
      notLongTerm: 2,
      nextLongTerm: '2027-04-01',
      belowCost: 2,
      unpriced: 0,
    });
  });

  it('sells a new stock purchase plan lot at once, whatever its price', () => {
    const [bnka] = apartStocks(
      [lot('new', '2026-11-30', 190_000), lot('older', '2026-10-20', 190_000)],
      ['BNKA'],
      TODAY,
      price,
    );
    // Bought yesterday through the plan: new. Bought six weeks ago: not new any more.
    expect(bnka?.newPlanLots.map((l) => l.id)).toEqual(['new']);
    expect(bnka?.waiting.lots).toBe(1);
    // A lot bought the same day outside the plan isn't a plan lot.
    const [own] = apartStocks(
      [lot('mine', '2026-11-30', 190_000, { aspp: false })],
      ['BNKA'],
      TODAY,
      price,
    );
    expect(own?.newPlanLots).toEqual([]);
  });

  it('lists the highest cost a share first, so the least tax comes first', () => {
    const [bnka] = apartStocks(
      [lot('cheap', '2025-01-31', 100_000), lot('dear', '2025-02-28', 180_000)],
      ['BNKA'],
      TODAY,
      price,
    );
    expect(bnka?.toSell.map((l) => [l.id, l.taxCents])).toEqual([
      ['dear', 581],
      ['cheap', 12_581],
    ]);
  });

  it('has no one-year wait and no tax for a lot in a Roth IRA', () => {
    const [x] = apartStocks(
      [lot('roth', '2026-11-03', 150_000, { aspp: false, account: 'roth', ticker: 'XYZ' })],
      ['XYZ'],
      TODAY,
      price,
    );
    expect(x?.toSell).toMatchObject([
      { id: 'roth', taxed: false, taxCents: 0, keepCents: 183_870 },
    ]);
  });

  it('leaves out stocks not held apart, sold-out lots and stocks you no longer hold', () => {
    const sold = lot('gone', '2025-01-31', 100_000, {
      sales: [{ date: '2026-02-01', sharesE4: 100_000, proceedsCents: 200_000 }],
    });
    expect(apartStocks([sold], ['BNKA'], TODAY, price)).toEqual([]);
    expect(apartStocks([lot('a', '2025-01-31', 100_000)], [], TODAY, price)).toEqual([]);
    expect(apartStocks([lot('a', '2025-01-31', 100_000)], ['NVDA'], TODAY, price)).toEqual([]);
  });

  it("can't judge a lot without a price", () => {
    const [bnka] = apartStocks([lot('a', '2025-01-31', 100_000)], ['BNKA'], TODAY, () => null);
    expect(bnka).toMatchObject({ worthCents: null, toSell: [] });
    expect(bnka?.waiting).toMatchObject({ lots: 1, unpriced: 1, belowCost: 0, notLongTerm: 0 });
  });
});
