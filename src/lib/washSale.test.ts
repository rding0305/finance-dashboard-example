import { describe, expect, it } from 'vitest';
import type { LotRecord } from './shares';
import { washSaleNote, washSaleText, WASH_DAYS } from './washSale';

const lot = (id: string, date: string, costCents: number, over: Partial<LotRecord> = {}) => ({
  id,
  data: {
    ticker: 'BNKA',
    owner: 'p1' as const,
    date,
    sharesE4: 100_000,
    costCents,
    aspp: false,
    sales: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  },
});
const TODAY = '2026-12-01';
/** Ten shares are worth $1,838.70: a lot that cost $2,000 is at a loss. */
const PRICE = 18_387;
const loss = lot('loss', '2026-06-30', 200_000);
const short = (date: string) => `on ${date}`;

describe('washSaleNote', () => {
  it('is 30 days on each side', () => {
    expect(WASH_DAYS).toBe(30);
  });

  it('warns when the same stock was bought in the last 30 days', () => {
    const bought = lot('other', '2026-11-10', 190_000);
    expect(washSaleNote(loss, [loss, bought], TODAY, PRICE)).toEqual({
      boughtOn: '2026-11-10',
      boughtInRoth: false,
      planBuysAgain: false,
    });
    // Thirty days back is inside the window; thirty-one is outside.
    const edge = (date: string) => washSaleNote(loss, [loss, lot('o', date, 1)], TODAY, PRICE);
    expect(edge('2026-11-01')?.boughtOn).toBe('2026-11-01');
    expect(edge('2026-10-31')).toBeNull();
  });

  it('counts the stock purchase plan as a purchase to come', () => {
    // The plan bought a month ago: it will buy again inside the next 30 days.
    const plan = lot('plan', '2026-10-31', 190_000, { aspp: true });
    expect(washSaleNote(loss, [loss, plan], TODAY, PRICE)).toEqual({
      boughtOn: null,
      boughtInRoth: false,
      planBuysAgain: true,
    });
    // A plan lot from long ago says nothing about next month.
    const old = lot('plan', '2026-03-31', 190_000, { aspp: true });
    expect(washSaleNote(loss, [loss, old], TODAY, PRICE)).toBeNull();
  });

  it('says so when the recent purchase was in a Roth IRA', () => {
    const roth = lot('roth', '2026-11-20', 190_000, { account: 'roth' });
    expect(washSaleNote(loss, [loss, roth], TODAY, PRICE)).toMatchObject({ boughtInRoth: true });
  });

  it("counts anyone's purchase of the stock, but not another stock's", () => {
    const partner = lot('theirs', '2026-11-20', 190_000, { owner: 'p2' });
    expect(washSaleNote(loss, [loss, partner], TODAY, PRICE)?.boughtOn).toBe('2026-11-20');
    const other = lot('nvda', '2026-11-20', 190_000, { ticker: 'NVDA' });
    expect(washSaleNote(loss, [loss, other], TODAY, PRICE)).toBeNull();
  });

  it('has nothing to say about a gain, a Roth IRA lot, a sold-out lot or a lot with no price', () => {
    const bought = lot('other', '2026-11-10', 190_000);
    const gain = lot('gain', '2026-06-30', 150_000);
    expect(washSaleNote(gain, [gain, bought], TODAY, PRICE)).toBeNull();
    const roth = lot('r', '2026-06-30', 200_000, { account: 'roth' });
    expect(washSaleNote(roth, [roth, bought], TODAY, PRICE)).toBeNull();
    const gone = lot('g', '2026-06-30', 200_000, {
      sales: [{ date: '2026-07-01', sharesE4: 100_000, proceedsCents: 1 }],
    });
    expect(washSaleNote(gone, [gone, bought], TODAY, PRICE)).toBeNull();
    expect(washSaleNote(loss, [loss, bought], TODAY, null)).toBeNull();
    // The lot itself isn't a purchase that washes its own sale.
    const fresh = lot('fresh', '2026-11-20', 200_000);
    expect(washSaleNote(fresh, [fresh], TODAY, PRICE)).toBeNull();
  });
});

describe('washSaleText', () => {
  it('names the purchase, the plan, and what happens to the loss', () => {
    expect(
      washSaleText(
        'BNKA',
        { boughtOn: '2026-11-10', boughtInRoth: false, planBuysAgain: true },
        short,
      ),
    ).toBe(
      'A sale at a loss now may fall under the wash-sale rule: BNKA was bought on on 2026-11-10, and the stock purchase plan buys it again within 30 days. If so, the loss on as many shares as are bought is put off until those shares are sold.',
    );
    expect(
      washSaleText(
        'VOO',
        { boughtOn: '2026-11-20', boughtInRoth: true, planBuysAgain: false },
        short,
      ),
    ).toBe(
      'A sale at a loss now may fall under the wash-sale rule: VOO was bought on on 2026-11-20, in a Roth IRA. If so, the loss on as many shares as were bought there can be lost for good.',
    );
  });
});
