/**
 * Net worth: cash and investment balances minus credit card and loan balances. Hidden and closed
 * accounts are left out, and so are accounts in another currency (flagged, not converted).
 */
import type { AccountRecord } from './plaidSchemas.js';

export interface NetWorth {
  netCents: number;
  assetsCents: number;
  debtsCents: number;
  /** Accounts left out because they aren't in US dollars. */
  otherCurrency: number;
  /** Accounts left out because the bank reported no balance. */
  noBalance: number;
}

const DEBT_TYPES = new Set(['credit', 'loan']);

export function isDebt(account: Pick<AccountRecord, 'plaid'>): boolean {
  return DEBT_TYPES.has(account.plaid.type);
}

export function netWorth(accounts: readonly AccountRecord[]): NetWorth {
  const out: NetWorth = {
    netCents: 0,
    assetsCents: 0,
    debtsCents: 0,
    otherCurrency: 0,
    noBalance: 0,
  };
  for (const a of accounts) {
    if (a.user.hidden || a.closed) continue;
    if (a.plaid.currency !== 'USD') {
      out.otherCurrency++;
      continue;
    }
    if (a.plaid.currentCents === null) {
      out.noBalance++;
      continue;
    }
    if (isDebt(a)) out.debtsCents += a.plaid.currentCents;
    else out.assetsCents += a.plaid.currentCents;
  }
  out.netCents = out.assetsCents - out.debtsCents;
  return out;
}
