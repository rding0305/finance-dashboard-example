import { describe, expect, it } from 'vitest';
import {
  accountOf,
  formatShares,
  isTaxed,
  lotInputSchema,
  lotNow,
  longTermFrom,
  parseSharesInput,
  realizedSales,
  tickerSchema,
  totalsByStock,
  whatIf,
  type LotRecord,
} from './shares.js';

const lot = (over: Partial<LotRecord> = {}): LotRecord => ({
  ticker: 'BNKA',
  owner: 'p1',
  date: '2026-03-01',
  sharesE4: 40_000,
  costCents: 68_000,
  marketCents: 80_000,
  aspp: true,
  sales: [],
  createdAt: '2026-11-28T00:00:00.000Z',
  ...over,
});

describe('longTermFrom', () => {
  it('is the day after the one-year anniversary', () => {
    expect(longTermFrom('2026-03-01')).toBe('2027-03-02');
    expect(longTermFrom('2026-12-31')).toBe('2028-01-01');
  });

  it('treats a February 29 purchase as long-term from March 1', () => {
    expect(longTermFrom('2028-02-29')).toBe('2029-03-01');
  });
});

describe('lotNow', () => {
  it('turns long-term on the day, not the day before', () => {
    expect(lotNow(lot(), '2027-03-01', 20_000)).toMatchObject({
      longTerm: false,
      daysToLongTerm: 1,
    });
    expect(lotNow(lot(), '2027-03-02', 20_000)).toMatchObject({
      longTerm: true,
      daysToLongTerm: 0,
    });
  });

  it('works out worth and gain on the shares still held', () => {
    const sold = lot({ sales: [{ date: '2026-06-01', sharesE4: 10_000, proceedsCents: 19_000 }] });
    expect(lotNow(sold, '2026-11-28', 22_000)).toMatchObject({
      sharesE4: 30_000,
      costCents: 51_000,
      worthCents: 66_000,
      gainCents: 15_000,
      gainBps: 2941,
    });
  });

  it('has no worth without a price', () => {
    expect(lotNow(lot(), '2026-11-28', null)).toMatchObject({ worthCents: null, gainCents: null });
  });
});

describe('realizedSales', () => {
  it('splits the cost by shares sold and says whether each sale was long-term', () => {
    const l = lot({
      sales: [
        { date: '2026-06-01', sharesE4: 10_000, proceedsCents: 19_000 },
        { date: '2027-03-02', sharesE4: 10_000, proceedsCents: 25_000 },
      ],
    });
    expect(realizedSales(l).map((s) => [s.costCents, s.gainCents, s.longTerm])).toEqual([
      [17_000, 2_000, false],
      [17_000, 8_000, true],
    ]);
  });
});

describe('lotInputSchema', () => {
  const input = { ...lot(), createdAt: undefined };

  it('refuses selling more shares than the lot has, or before it was bought', () => {
    expect(
      lotInputSchema.safeParse({
        ...input,
        sales: [{ date: '2026-06-01', sharesE4: 40_001, proceedsCents: 1 }],
      }).success,
    ).toBe(false);
    expect(
      lotInputSchema.safeParse({
        ...input,
        sales: [{ date: '2026-02-01', sharesE4: 1, proceedsCents: 1 }],
      }).success,
    ).toBe(false);
  });

  it('upper-cases tickers and refuses odd ones', () => {
    expect(tickerSchema.parse(' brk.b ')).toBe('BRK.B');
    expect(tickerSchema.safeParse('1ABC').success).toBe(false);
    expect(tickerSchema.safeParse('A B').success).toBe(false);
    expect(tickerSchema.safeParse('ABCDEFGHIJK').success).toBe(false);
  });
});

describe('share counts', () => {
  it('formats and parses ten-thousandths', () => {
    expect(formatShares(41_832)).toBe('4.1832');
    expect(formatShares(41_800)).toBe('4.18');
    expect(formatShares(120_000)).toBe('12');
    expect(parseSharesInput('4.1832')).toBe(41_832);
    expect(parseSharesInput('1,200')).toBe(12_000_000);
    expect(parseSharesInput('4.18321')).toBeNull();
    expect(parseSharesInput('0')).toBeNull();
    expect(parseSharesInput('-1')).toBeNull();
  });
});

describe('totalsByStock', () => {
  it('adds up each stock and names the next lot to turn long-term', () => {
    const lots = [
      lot({ date: '2026-03-01' }),
      lot({ date: '2026-04-01' }),
      lot({ ticker: 'NVDA', date: '2025-01-02', sharesE4: 10_000, costCents: 10_000, aspp: false }),
      lot({
        date: '2026-05-01',
        sales: [{ date: '2026-06-01', sharesE4: 40_000, proceedsCents: 1 }],
      }),
    ];
    const totals = totalsByStock(lots, '2026-11-28', (t) => (t === 'BNKA' ? 20_000 : null));
    expect(totals[0]).toMatchObject({
      ticker: 'BNKA',
      lots: 2,
      sharesE4: 80_000,
      costCents: 136_000,
      worthCents: 160_000,
      gainCents: 24_000,
      longTermLots: 0,
      next: { date: '2026-03-01', longTermFrom: '2027-03-02' },
    });
    expect(totals[1]).toMatchObject({
      ticker: 'NVDA',
      worthCents: null,
      longTermLots: 1,
      next: null,
    });
  });
});

describe('whatIf', () => {
  it('works out proceeds, gains split by term, and the split before and after', () => {
    const cof1 = lot({ date: '2025-01-02' });
    const cof2 = lot({ date: '2026-03-01' });
    const result = whatIf({
      sell: [{ lot: cof1 }, { lot: cof2, sharesE4: 20_000 }],
      held: [cof1, cof2],
      into: 'NVDA',
      priceOf: () => 20_000,
      today: '2026-11-28',
    });
    expect(result).toMatchObject({
      proceedsCents: 120_000,
      gainLongCents: 12_000,
      gainShortCents: 6_000,
      before: [{ ticker: 'BNKA', bps: 10_000 }],
      after: [
        { ticker: 'NVDA', bps: 7500 },
        { ticker: 'BNKA', bps: 2500 },
      ],
    });
  });

  it('leaves unpriced stocks out and names them', () => {
    const result = whatIf({
      sell: [],
      held: [lot({ ticker: 'XYZ' })],
      into: null,
      priceOf: () => null,
      today: '2026-11-28',
    });
    expect(result.unpriced).toEqual(['XYZ']);
    expect(result.before).toEqual([]);
  });
});

describe('a lot in a Roth IRA', () => {
  const roth = (over: Partial<LotRecord> = {}) =>
    lot({ aspp: false, account: 'roth', ticker: 'COP', ...over });

  it('is in a taxable account unless it says otherwise', () => {
    expect(accountOf(lot())).toBe('taxable');
    expect(isTaxed(lot())).toBe(true);
    expect(accountOf(roth())).toBe('roth');
    expect(isTaxed(roth())).toBe(false);
    expect(lotNow(lot(), '2026-12-01', 20_000).taxed).toBe(true);
    expect(lotNow(roth(), '2026-12-01', 20_000).taxed).toBe(false);
  });

  it("can't be a stock purchase plan lot", () => {
    const base = { ...lot(), createdAt: undefined };
    expect(lotInputSchema.safeParse({ ...base, aspp: false, account: 'roth' }).success).toBe(true);
    const both = lotInputSchema.safeParse({ ...base, aspp: true, account: 'roth' });
    expect(both.success).toBe(false);
    expect(both.error?.issues[0]?.message).toBe(
      "A stock purchase plan lot can't be in a Roth IRA.",
    );
    // A lot saved before accounts existed still reads, as taxable.
    expect(lotInputSchema.safeParse(base).success).toBe(true);
    expect(lotInputSchema.safeParse({ ...base, account: 'ira' }).success).toBe(false);
  });

  it('is counted apart from the lots waiting to turn long-term', () => {
    const [cop] = totalsByStock(
      [
        roth({ date: '2026-11-02' }),
        lot({ ticker: 'COP', aspp: false, date: '2026-10-01' }),
        lot({ ticker: 'COP', aspp: false, date: '2025-06-01' }),
      ],
      '2026-12-01',
      () => 20_000,
    );
    // One taxable lot is long-term, one is waiting; the Roth lot is neither.
    expect(cop).toMatchObject({
      lots: 3,
      longTermLots: 1,
      untaxedLots: 1,
      next: { date: '2026-10-01', longTermFrom: '2027-10-02' },
    });
    const [only] = totalsByStock([roth({ date: '2026-11-02' })], '2026-12-01', () => 20_000);
    expect(only).toMatchObject({ lots: 1, longTermLots: 0, untaxedLots: 1, next: null });
  });

  it('marks its sales as untaxed, and keeps its gain out of the taxed sums', () => {
    const sold = roth({ sales: [{ date: '2026-06-01', sharesE4: 10_000, proceedsCents: 30_000 }] });
    expect(realizedSales(sold)[0]).toMatchObject({ gainCents: 13_000, taxed: false });
    expect(realizedSales(lot())).toEqual([]);
    const result = whatIf({
      held: [roth(), lot()],
      sell: [{ lot: roth() }, { lot: lot() }],
      into: null,
      today: '2026-12-01',
      priceOf: () => 20_000,
    });
    // Each lot is 4 shares that cost $680 and would sell for $800.
    expect(result).toMatchObject({
      gainUntaxedCents: 12_000,
      gainShortCents: 12_000,
      gainLongCents: 0,
    });
  });
});
