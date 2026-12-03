/**
 * A linked bank ("item" in Plaid's terms). Server-only: it holds the access token, which never
 * leaves the API. Stored encrypted like every other record.
 */
import { z } from 'zod';
import { recordId, type Keyring } from './crypto.js';

export const itemRecordSchema = z.object({
  plaidItemId: z.string().min(1),
  accessToken: z.string().min(1),
  institutionId: z.string().nullable(),
  institutionName: z.string().min(1),
  /** Plaid's /transactions/sync cursor; null before the first sync. Saved only after writes. */
  cursor: z.string().nullable(),
  /** login_required means the person must reconnect in Link (update mode). */
  status: z.enum(['ok', 'login_required', 'error']),
  newAccountsAvailable: z.boolean(),
  linkedAt: z.iso.datetime(),
  lastSyncAt: z.iso.datetime().nullable(),
  /** Plaid error code from the last failed sync, if any. */
  lastErrorCode: z.string().nullable(),
});
export type ItemRecord = z.infer<typeof itemRecordSchema>;

/** Our record id for a Plaid item id (an HMAC, so Plaid ids never appear in the database). */
export function itemRecordId(ring: Keyring, plaidItemId: string): string {
  return recordId(ring, 'item', plaidItemId);
}
