/**
 * What a credit card's own transactions show, worked out the same way for the Accounts screen and
 * the reports: purchases, payments, interest and fees by month, the recent payments, the day they
 * usually land, and, on a card that carries a balance (a 0% offer), the likely minimum payment:
 * minimums drift down a few dollars as the balance falls, so the latest small payment (autopay of
 * the minimum) is the best estimate there is without the statement. Pure.
 */
import { addDays } from './compare.js';
import { addMonths, monthOf } from './dates.js';
import { monthsBetween } from './periods.js';
import type { TxnRecord } from './plaidSchemas.js';

type Txn = Pick<TxnRecord, 'plaid' | 'user'>;

/** Months of activity shown per card, the current one last. */
export const CARD_MONTHS = 6;
/** A payment counts as "small" (a minimum, not a paydown) up to this, or 5% of the balance. */
const SMALL_PAYMENT_FLOOR_CENTS = 10_000;
/** A minimum older than this says little about the next one. */
const MINIMUM_LOOKBACK_DAYS = 100;
/** Payments within this many days of each other in the month share a usual day. */
const PAYMENT_DAY_SPREAD = 4;

/** Money paid onto the card: Plaid files it as a card payment or a transfer in. */
export function isPaymentToCard(t: Txn): boolean {
  return (
    t.plaid.cents > 0 &&
    (t.plaid.categoryDetailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' ||
      t.plaid.category === 'LOAN_PAYMENTS' ||
      t.plaid.category === 'TRANSFER_IN')
  );
}
const isInterest = (t: Txn) => t.plaid.categoryDetailed === 'BANK_FEES_INTEREST_CHARGE';
const isFee = (t: Txn) => t.plaid.category === 'BANK_FEES' && !isInterest(t);

export interface CardMonth {
  month: string;
  /** Charges less refunds, interest and fees not included. */
  purchasesCents: number;
  paymentsCents: number;
  interestCents: number;
  feesCents: number;
}

export interface CardActivity {
  months: CardMonth[];
  /** Newest first, up to 6. */
  payments: { date: string; cents: number }[];
  interestLast12MonthsCents: number;
  feesLast12MonthsCents: number;
  /** The day of the month payments land on, when the recent ones agree within a few days. */
  usualPaymentDay: number | null;
  /** On a card that carries a balance: the latest small payment and the ones before it. */
  likelyMinimum: { cents: number; date: string; earlierCents: number[] } | null;
  /** The card's earliest transaction in the data: a bank may give only about 90 days. */
  historyFrom: string | null;
}

export function cardActivity(input: {
  accountId: string;
  balanceCents: number | null;
  /** True when the card carries a balance on purpose (a 0% offer): only then is a minimum read. */
  carriesBalance: boolean;
  today: string;
  txns: readonly Txn[];
}): CardActivity {
  const mine = input.txns.filter(
    (t) => t.plaid.accountId === input.accountId && !t.plaid.pending && t.plaid.date <= input.today,
  );
  const thisMonth = monthOf(input.today);
  const months = monthsBetween(addMonths(thisMonth, -(CARD_MONTHS - 1)), thisMonth).map(
    (month): CardMonth => {
      const row = { month, purchasesCents: 0, paymentsCents: 0, interestCents: 0, feesCents: 0 };
      for (const t of mine) {
        if (monthOf(t.plaid.date) !== month) continue;
        if (isPaymentToCard(t)) row.paymentsCents += t.plaid.cents;
        else if (isInterest(t)) row.interestCents -= t.plaid.cents;
        else if (isFee(t)) row.feesCents -= t.plaid.cents;
        else row.purchasesCents -= t.plaid.cents;
      }
      return row;
    },
  );

  const yearAgo = `${addMonths(thisMonth, -11)}-01`;
  const lastYear = mine.filter((t) => t.plaid.date >= yearAgo);
  const payments = mine
    .filter(isPaymentToCard)
    .sort((a, b) => b.plaid.date.localeCompare(a.plaid.date))
    .map((t) => ({ date: t.plaid.date, cents: t.plaid.cents }));

  const days = payments.slice(0, 6).map((p) => Number(p.date.slice(8, 10)));
  const sorted = [...days].sort((a, b) => a - b);
  const usualPaymentDay =
    sorted.length >= 2 && (sorted.at(-1) ?? 0) - (sorted[0] ?? 0) <= PAYMENT_DAY_SPREAD
      ? (sorted[Math.floor((sorted.length - 1) / 2)] ?? null)
      : null;

  let likelyMinimum: CardActivity['likelyMinimum'] = null;
  if (input.carriesBalance && (input.balanceCents ?? 0) > 0) {
    const limit = Math.max(SMALL_PAYMENT_FLOOR_CENTS, Math.round((input.balanceCents ?? 0) * 0.05));
    const small = payments.filter((p) => p.cents <= limit);
    const latest = small[0];
    if (latest && latest.date >= addDays(input.today, -MINIMUM_LOOKBACK_DAYS)) {
      likelyMinimum = {
        cents: latest.cents,
        date: latest.date,
        earlierCents: small.slice(1, 4).map((p) => p.cents),
      };
    }
  }

  return {
    months,
    payments: payments.slice(0, 6),
    interestLast12MonthsCents: lastYear.filter(isInterest).reduce((s, t) => s - t.plaid.cents, 0),
    feesLast12MonthsCents: lastYear.filter(isFee).reduce((s, t) => s - t.plaid.cents, 0),
    usualPaymentDay,
    likelyMinimum,
    historyFrom: mine.reduce<string | null>(
      (first, t) => (first === null || t.plaid.date < first ? t.plaid.date : first),
      null,
    ),
  };
}
