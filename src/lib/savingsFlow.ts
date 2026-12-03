/**
 * What moved into savings in a month: money that went into the savings accounts (transfers,
 * deposits) less money that came out of them, with interest counted apart because nobody moved
 * it. The savings accounts are the ones Plans counts (countsAsSavings), so a transfer between two
 * of them goes out of one and into the other and nets to nothing. Pure.
 */
import { monthOf } from './dates.js';
import { countsAsSavings, type SavingsAccount } from './plans.js';
import type { TxnRecord } from './plaidSchemas.js';

/** Plaid's codes for what a bank pays on cash: interest, and a credit union's "dividend". */
export const CASH_INTEREST = new Set(['INCOME_INTEREST_EARNED', 'INCOME_DIVIDENDS']);

export const isCashInterest = (t: Pick<TxnRecord, 'plaid'>) =>
  t.plaid.cents > 0 && CASH_INTEREST.has(t.plaid.categoryDetailed ?? '');

export interface SavingsFlow {
  month: string;
  /** Into the savings accounts, interest not included. */
  inCents: number;
  /** Out of them (a positive number). */
  outCents: number;
  /** In less out: what was actually set aside. */
  netCents: number;
  /** Interest the savings accounts earned, apart from what was moved. */
  interestCents: number;
}

export function movedToSavings(
  accounts: readonly SavingsAccount[],
  txns: readonly Pick<TxnRecord, 'plaid'>[],
  month: string,
): SavingsFlow {
  const savings = new Set(accounts.filter(countsAsSavings).map((a) => a.id));
  let inCents = 0;
  let outCents = 0;
  let interestCents = 0;
  for (const t of txns) {
    if (!savings.has(t.plaid.accountId) || monthOf(t.plaid.date) !== month) continue;
    if (isCashInterest(t)) interestCents += t.plaid.cents;
    else if (t.plaid.cents > 0) inCents += t.plaid.cents;
    else outCents -= t.plaid.cents;
  }
  return { month, inCents, outCents, netCents: inCents - outCents, interestCents };
}
