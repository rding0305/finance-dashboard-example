/**
 * Stored shapes for bank accounts and transactions, shared by the API and the browser.
 *
 * Each record has a Plaid part, replaced on every sync, and a user part (hide, category, split,
 * notes) that a sync never overwrites. Linked-bank records (which hold access tokens) are
 * server-only and live in api/_lib/items.ts.
 */
import { z } from 'zod';
import { centsSchema, isoDateSchema, notesSchema, ownerSchema } from './commonSchemas.js';

/** A category key: one of Plaid's primary categories (e.g. FOOD_AND_DRINK) or a custom id. */
export const categoryKeySchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Invalid category');

export const accountRecordSchema = z.object({
  /** Record id of the linked bank this account belongs to. */
  itemId: z.string().min(1),
  plaid: z.object({
    name: z.string(),
    officialName: z.string().nullable(),
    mask: z.string().nullable(),
    type: z.string(),
    subtype: z.string().nullable(),
    /** Balances in cents, as Plaid reports them (current is the amount owed for credit and loans). */
    currentCents: centsSchema.nullable(),
    availableCents: centsSchema.nullable(),
    limitCents: centsSchema.nullable(),
    /** ISO code, or null when Plaid only has an unofficial code (e.g. crypto). */
    currency: z.string().nullable(),
  }),
  /** Set here, never by Plaid: left out of net worth, and whose account it is (unset: nobody's yet). */
  user: z.object({
    hidden: z.boolean(),
    owner: ownerSchema.optional(),
    /** Whether its balance counts as savings for goals; unset follows the default (plans.ts). */
    savings: z.boolean().optional(),
    /** A card's payment due day of the month, typed on Accounts (Plaid doesn't send it). */
    dueDay: z.number().int().min(1).max(31).optional(),
  }),
  /** True once the bank stops reporting this account. Kept, not deleted, so history stays. */
  closed: z.boolean(),
  /**
   * Set on accounts typed in by hand (a lender Plaid can't reach, like a student loan servicer).
   * Their balance is whatever was last typed; no bank syncs them. Their itemId is MANUAL_ITEM_ID.
   */
  manual: z
    .object({
      /** When the balance was last typed. */
      updatedAt: z.iso.datetime(),
      /** Interest rate in hundredths of a percent (6.54% is 654). */
      aprBps: z.number().int().min(0).max(10_000).optional(),
      minimumCents: centsSchema.refine((c) => c >= 0, 'Out of range').optional(),
      /** Day of the month the payment is due. */
      dueDay: z.number().int().min(1).max(31).optional(),
    })
    .optional(),
});

/** The itemId of accounts typed in by hand: not a bank, so no sync or bank removal touches them. */
export const MANUAL_ITEM_ID = 'manual';
export type AccountRecord = z.infer<typeof accountRecordSchema>;

export const txnPlaidPartSchema = z.object({
  /** Record id of the account. */
  accountId: z.string().min(1),
  date: isoDateSchema,
  authorizedDate: isoDateSchema.nullable(),
  name: z.string(),
  merchant: z.string().nullable(),
  /** Signed cents: money in is positive. */
  cents: centsSchema,
  currency: z.string().nullable(),
  pending: z.boolean(),
  /** Plaid's primary personal-finance category, e.g. FOOD_AND_DRINK. */
  category: categoryKeySchema.nullable(),
  categoryDetailed: z.string().nullable(),
});
export type TxnPlaidPart = z.infer<typeof txnPlaidPartSchema>;

export const splitPartSchema = z.object({ category: categoryKeySchema, cents: centsSchema });

export const txnUserPartSchema = z.object({
  /** Set by a rule or by hand; when absent, Plaid's category applies. */
  category: categoryKeySchema.optional(),
  categorySource: z.enum(['rule', 'manual']).optional(),
  split: z.array(splitPartSchema).min(2).max(20).optional(),
  notes: notesSchema.optional(),
});
export type TxnUserPart = z.infer<typeof txnUserPartSchema>;

export const txnRecordSchema = z.object({
  itemId: z.string().min(1),
  plaid: txnPlaidPartSchema,
  user: txnUserPartSchema,
});
export type TxnRecord = z.infer<typeof txnRecordSchema>;

/** True when the person has changed anything on the transaction (rules don't count). */
export function hasManualEdits(user: TxnUserPart): boolean {
  return user.categorySource === 'manual' || user.split !== undefined || user.notes !== undefined;
}

/** Our opaque record id (base64url HMAC), as the browser refers to a bank or account. */
export const recordIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, 'Invalid id');

/** Request bodies for /api/plaid-link. The browser never sends or receives an access token. */
export const linkUpdateRequestSchema = z.object({
  itemId: recordIdSchema,
  /** Open Link with account selection, to add accounts the bank newly reports. */
  accountSelection: z.boolean().optional(),
});
export const exchangeRequestSchema = z.object({
  publicToken: z.string().regex(/^public-(sandbox|production)-[A-Za-z0-9-]{8,100}$/),
});
export const itemRequestSchema = z.object({ itemId: recordIdSchema });
export const removeItemRequestSchema = z.object({
  itemId: recordIdSchema,
  /** Removing deletes the bank's history here, so the browser must confirm explicitly. */
  confirm: z.literal(true),
});

/** Responses from /api/plaid-link, validated by the browser before use. */
export const linkTokenResponseSchema = z.object({
  linkToken: z.string().regex(/^link-(sandbox|production)-/),
  expiration: z.string(),
});
export const exchangeResponseSchema = z.object({
  itemId: recordIdSchema,
  institutionName: z.string(),
  duplicate: z.boolean(),
});

/** Sandbox-only test actions on a linked bank (refused unless PLAID_ENV is sandbox). */
export const sandboxTestRequestSchema = z.object({
  itemId: recordIdSchema,
  test: z.enum(['sync-webhook', 'new-accounts-webhook', 'reset-login']),
});
export type SandboxTest = z.infer<typeof sandboxTestRequestSchema>['test'];
