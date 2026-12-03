/**
 * Pure conversion from a Plaid transaction (already validated at the API boundary) to the Plaid
 * part of a stored transaction. Dates stay as Plaid's plain YYYY-MM-DD strings; money becomes
 * signed integer cents with money in positive.
 */
import { plaidAmountToCents } from './money.js';
import { categoryKeySchema, type TxnPlaidPart } from './plaidSchemas.js';

/** The fields of a Plaid transaction the app uses, in camelCase. */
export interface PlaidTransaction {
  transactionId: string;
  accountId: string;
  /** Dollars, positive = money out (Plaid's sign). */
  amount: number;
  isoCurrencyCode: string | null;
  unofficialCurrencyCode: string | null;
  date: string;
  authorizedDate: string | null;
  name: string;
  merchantName: string | null;
  pending: boolean;
  pendingTransactionId: string | null;
  category: { primary: string; detailed: string } | null;
}

/** Map one Plaid transaction. `accountRecordId` is our record id for its account. */
export function mapPlaidTransaction(t: PlaidTransaction, accountRecordId: string): TxnPlaidPart {
  const primary = t.category && categoryKeySchema.safeParse(t.category.primary).success;
  return {
    accountId: accountRecordId,
    date: t.date,
    authorizedDate: t.authorizedDate,
    // An empty description falls back to the merchant (?? alone would keep the empty string).
    name: t.name !== '' ? t.name : (t.merchantName ?? 'Unknown'),
    merchant: t.merchantName,
    cents: plaidAmountToCents(t.amount),
    currency: t.isoCurrencyCode,
    pending: t.pending,
    category: primary && t.category ? t.category.primary : null,
    categoryDetailed: primary && t.category ? t.category.detailed : null,
  };
}

/** The plaintext month a transaction is filed under (from its date, which is already local). */
export function monthOfTxn(plaid: Pick<TxnPlaidPart, 'date'>): string {
  return plaid.date.slice(0, 7);
}
