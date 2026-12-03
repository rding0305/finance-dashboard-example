import { describe, expect, it } from 'vitest';
import { netWorth } from './networth.js';
import type { AccountRecord } from './plaidSchemas.js';

function account(
  type: string,
  currentCents: number | null,
  extra: { hidden?: boolean; closed?: boolean; currency?: string | null } = {},
): AccountRecord {
  return {
    itemId: 'i',
    plaid: {
      name: type,
      officialName: null,
      mask: null,
      type,
      subtype: null,
      currentCents,
      availableCents: null,
      limitCents: null,
      currency: extra.currency === undefined ? 'USD' : extra.currency,
    },
    user: { hidden: extra.hidden ?? false },
    closed: extra.closed ?? false,
  };
}

describe('netWorth', () => {
  it('is cash and investments minus card and loan balances', () => {
    expect(
      netWorth([
        account('depository', 500000),
        account('investment', 1200000),
        account('credit', 85000),
        account('loan', 2000000),
      ]),
    ).toEqual({
      netCents: 500000 + 1200000 - 85000 - 2000000,
      assetsCents: 1700000,
      debtsCents: 2085000,
      otherCurrency: 0,
      noBalance: 0,
    });
  });

  it('leaves out hidden and closed accounts', () => {
    const n = netWorth([
      account('depository', 100),
      account('depository', 999, { hidden: true }),
      account('credit', 999, { closed: true }),
    ]);
    expect(n.netCents).toBe(100);
  });

  it('flags other currencies and missing balances instead of counting them', () => {
    const n = netWorth([
      account('depository', 100),
      account('depository', 5000, { currency: 'CAD' }),
      account('depository', 5000, { currency: null }),
      account('depository', null),
    ]);
    expect(n).toMatchObject({ netCents: 100, otherCurrency: 2, noBalance: 1 });
  });
});
