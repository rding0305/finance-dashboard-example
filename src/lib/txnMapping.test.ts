import { describe, expect, it } from 'vitest';
import { mapPlaidTransaction, monthOfTxn, type PlaidTransaction } from './txnMapping.js';

function plaidTxn(overrides: Partial<PlaidTransaction> = {}): PlaidTransaction {
  return {
    transactionId: 'plaid-txn-1',
    accountId: 'plaid-acct-1',
    amount: 12.34,
    isoCurrencyCode: 'USD',
    unofficialCurrencyCode: null,
    date: '2026-11-20',
    authorizedDate: '2026-11-19',
    name: 'SQ *CORNER CAFE',
    merchantName: 'Corner Cafe',
    pending: false,
    pendingTransactionId: null,
    category: { primary: 'FOOD_AND_DRINK', detailed: 'FOOD_AND_DRINK_COFFEE' },
    ...overrides,
  };
}

describe('mapPlaidTransaction', () => {
  it('converts a purchase to negative cents and keeps dates as plain dates', () => {
    expect(mapPlaidTransaction(plaidTxn(), 'acct-record')).toEqual({
      accountId: 'acct-record',
      date: '2026-11-20',
      authorizedDate: '2026-11-19',
      name: 'SQ *CORNER CAFE',
      merchant: 'Corner Cafe',
      cents: -1234,
      currency: 'USD',
      pending: false,
      category: 'FOOD_AND_DRINK',
      categoryDetailed: 'FOOD_AND_DRINK_COFFEE',
    });
  });

  it('converts a refund or paycheck to positive cents', () => {
    expect(mapPlaidTransaction(plaidTxn({ amount: -2500 }), 'a').cents).toBe(250000);
  });

  it('keeps a missing merchant, category and authorized date as null', () => {
    const out = mapPlaidTransaction(
      plaidTxn({ merchantName: null, category: null, authorizedDate: null }),
      'a',
    );
    expect(out.merchant).toBeNull();
    expect(out.category).toBeNull();
    expect(out.categoryDetailed).toBeNull();
    expect(out.authorizedDate).toBeNull();
  });

  it('reports a non-USD currency as is, and null when Plaid only has an unofficial code', () => {
    expect(mapPlaidTransaction(plaidTxn({ isoCurrencyCode: 'CAD' }), 'a').currency).toBe('CAD');
    expect(
      mapPlaidTransaction(plaidTxn({ isoCurrencyCode: null, unofficialCurrencyCode: 'BTC' }), 'a')
        .currency,
    ).toBeNull();
  });

  it('falls back to the merchant when the description is empty', () => {
    expect(mapPlaidTransaction(plaidTxn({ name: '' }), 'a').name).toBe('Corner Cafe');
    expect(mapPlaidTransaction(plaidTxn({ name: '', merchantName: null }), 'a').name).toBe(
      'Unknown',
    );
  });

  it('drops a category that is not a plain key rather than storing it', () => {
    expect(
      mapPlaidTransaction(plaidTxn({ category: { primary: 'BAD KEY!', detailed: 'x' } }), 'a')
        .category,
    ).toBeNull();
  });
});

describe('monthOfTxn', () => {
  it('files a transaction under the month of its date', () => {
    expect(monthOfTxn({ date: '2026-11-30' })).toBe('2026-11');
  });
});
