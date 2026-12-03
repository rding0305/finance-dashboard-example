/** Helpers for accounts typed in by hand (see MANUAL_KINDS and manualSaveSchema in editSchemas.ts). */
import type { AccountRow } from './dataSchemas.js';
import { MANUAL_KINDS, type ManualKind } from './editSchemas.js';

/** The kind a stored account was saved as (its Plaid type and subtype); "loan" if none match. */
export function kindOf(account: Pick<AccountRow, 'plaid'>): ManualKind {
  const found = (Object.keys(MANUAL_KINDS) as ManualKind[]).find(
    (k) =>
      MANUAL_KINDS[k].type === account.plaid.type &&
      MANUAL_KINDS[k].subtype === account.plaid.subtype,
  );
  return found ?? 'loan';
}

/** "5.45" or "5.45%" → 545 (hundredths of a percent); null when it isn't a rate from 0 to 100. */
export function parseRate(text: string): number | null {
  const t = text.trim().replace(/%$/, '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const bps = Math.round(Number(t) * 100);
  return bps <= 10_000 ? bps : null;
}

/** 545 → "5.45%". */
export const rateText = (bps: number) => `${String(bps / 100)}%`;

/** Days after which a typed balance gets an "update it" nudge. */
export const MANUAL_STALE_DAYS = 30;

/** True when a typed balance is more than 30 days old. */
export function balanceIsStale(updatedAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(updatedAt) > MANUAL_STALE_DAYS * 24 * 60 * 60 * 1000;
}
