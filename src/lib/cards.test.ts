import { describe, expect, it } from 'vitest';
import { cardActivity } from './cards.js';
import type { TxnRecord } from './plaidSchemas.js';

const card = 'card1';
const txn = (
  date: string,
  cents: number,
  category: string | null,
  detailed: string | null = null,
  accountId = card,
): Pick<TxnRecord, 'plaid' | 'user'> => ({
  user: {},
  plaid: {
    accountId,
    date,
    authorizedDate: null,
    name: 'X',
    merchant: null,
    cents,
    currency: 'USD',
    pending: false,
    category,
    categoryDetailed: detailed,
  },
});
const pay = (date: string, cents: number) =>
  txn(date, cents, 'LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT');

describe('cardActivity', () => {
  const today = '2026-11-24';

  it('sums purchases, payments, interest and fees by month, newest month last', () => {
    const a = cardActivity({
      accountId: card,
      balanceCents: 50_000,
      carriesBalance: false,
      today,
      txns: [
        txn('2026-10-03', -12_000, 'FOOD_AND_DRINK'),
        txn('2026-10-09', 2_000, 'FOOD_AND_DRINK'), // a refund nets off purchases
        pay('2026-10-20', 30_000),
        txn('2026-10-25', -1_500, 'BANK_FEES', 'BANK_FEES_INTEREST_CHARGE'),
        txn('2026-10-25', -900, 'BANK_FEES', 'BANK_FEES_FOREIGN_TRANSACTION_FEES'),
        txn('2026-11-02', -5_000, 'SHOPPING', null, 'other card'),
      ],
    });
    expect(a.months.map((m) => m.month)).toEqual([
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
    expect(a.months[4]).toEqual({
      month: '2026-10',
      purchasesCents: 10_000,
      paymentsCents: 30_000,
      interestCents: 1_500,
      feesCents: 900,
    });
    expect(a.months[5]?.purchasesCents).toBe(0);
    expect(a.interestLast12MonthsCents).toBe(1_500);
    expect(a.feesLast12MonthsCents).toBe(900);
    expect(a.payments).toEqual([{ date: '2026-10-20', cents: 30_000 }]);
    expect(a.historyFrom).toBe('2026-10-03');
  });

  it('finds the usual payment day only when payments land within a few days of each other', () => {
    const steady = cardActivity({
      accountId: card,
      balanceCents: 0,
      carriesBalance: false,
      today,
      txns: [pay('2026-08-27', 100), pay('2026-09-28', 100), pay('2026-10-27', 100)],
    });
    expect(steady.usualPaymentDay).toBe(27);
    const scattered = cardActivity({
      accountId: card,
      balanceCents: 0,
      carriesBalance: false,
      today,
      txns: [pay('2026-09-03', 100), pay('2026-10-20', 100)],
    });
    expect(scattered.usualPaymentDay).toBeNull();
  });

  it('reads the likely minimum on a card that carries a balance from its latest small payment', () => {
    const a = cardActivity({
      accountId: card,
      balanceCents: 512_340,
      carriesBalance: true,
      today,
      txns: [
        pay('2026-08-15', 6_900),
        pay('2026-09-15', 6_700),
        pay('2026-09-30', 200_000), // a lump paydown is not a minimum
        pay('2026-10-15', 6_500),
      ],
    });
    expect(a.likelyMinimum).toEqual({
      cents: 6_500,
      date: '2026-10-15',
      earlierCents: [6_700, 6_900],
    });
  });

  it('gives no likely minimum for a card paid in full, or with no recent small payment', () => {
    const inFull = cardActivity({
      accountId: card,
      balanceCents: 482_072,
      carriesBalance: false,
      today,
      txns: [pay('2026-10-15', 6_500)],
    });
    expect(inFull.likelyMinimum).toBeNull();
    const stale = cardActivity({
      accountId: card,
      balanceCents: 512_340,
      carriesBalance: true,
      today,
      txns: [pay('2026-06-15', 6_500)],
    });
    expect(stale.likelyMinimum).toBeNull();
  });

  it('reads nothing after its day, so a rebuilt report sees what was there then', () => {
    const a = cardActivity({
      accountId: card,
      balanceCents: 0,
      carriesBalance: false,
      today: '2026-10-31',
      txns: [pay('2026-10-20', 100), pay('2026-11-02', 200)],
    });
    expect(a.payments).toEqual([{ date: '2026-10-20', cents: 100 }]);
  });

  it('leaves pending transactions out', () => {
    const p = { ...pay('2026-11-20', 9_000) };
    p.plaid = { ...p.plaid, pending: true };
    const a = cardActivity({
      accountId: card,
      balanceCents: 0,
      carriesBalance: false,
      today,
      txns: [p],
    });
    expect(a.payments).toEqual([]);
  });
});
