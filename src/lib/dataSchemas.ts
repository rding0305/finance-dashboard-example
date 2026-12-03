/**
 * Shapes the read API (/api/data) returns, shared by the server (which builds them) and the
 * browser (which validates them before use). Nothing here can carry an access token or a Plaid id.
 */
import { z } from 'zod';
import { categorySchema } from './categories.js';
import { monthSchema, peopleSchema } from './commonSchemas.js';
import { accountRecordSchema, recordIdSchema, txnRecordSchema } from './plaidSchemas.js';
import { logRecordSchema } from './log.js';
import { reportRecordSchema } from './reports.js';
import { planRecordSchema } from './plans.js';
import { ruleRecordSchema } from './rules.js';
import { lotRecordSchema, quoteSummarySchema, watchRecordSchema } from './shares.js';
import { budgetMoveSchema } from './editSchemas.js';
import { paperRecordSchema } from './paperRecord.js';
import { snapshotRecordSchema } from './snapshots.js';

export const bankSummarySchema = z.object({
  id: recordIdSchema,
  name: z.string(),
  status: z.enum(['ok', 'login_required', 'error']),
  /** ISO time of the last successful sync, or null if it has never synced. */
  lastSyncAt: z.iso.datetime().nullable(),
  newAccountsAvailable: z.boolean(),
  accountCount: z.number().int().nonnegative(),
});
export type BankSummary = z.infer<typeof bankSummarySchema>;

export const accountRowSchema = accountRecordSchema.extend({ id: recordIdSchema });
export type AccountRow = z.infer<typeof accountRowSchema>;

export const txnRowSchema = z.object({ id: recordIdSchema, data: txnRecordSchema });

export const ruleRowSchema = ruleRecordSchema.extend({ id: recordIdSchema });
export type RuleRow = z.infer<typeof ruleRowSchema>;

const limitsSchema = z.record(z.string(), z.number().int());

export const dataResponseSchema = z.object({
  /** True while the app talks to Plaid's Sandbox (test banks only); shows the test tools. */
  sandbox: z.boolean(),
  banks: z.array(bankSummarySchema),
  accounts: z.array(accountRowSchema),
  categories: z.array(categorySchema),
  rules: z.array(ruleRowSchema),
  /** The months whose transactions and budgets are included. */
  months: z.array(monthSchema),
  transactions: z.array(txnRowSchema),
  /** Limits per requested month (carried forward from the latest earlier month). */
  /** The Combined budget: each owner's limits added up, per month. */
  budgets: z.record(monthSchema, limitsSchema),
  /** Each owner's own limits, per month. */
  budgetsByOwner: z.record(
    monthSchema,
    z.object({ p1: limitsSchema, p2: limitsSchema, joint: limitsSchema }),
  ),
  /**
   * Each owner's moves in a month (an amount taken from one flexible line and given to another,
   * for that month only). The limits above already include them. Only months with a move appear.
   */
  budgetMoves: z
    .record(
      monthSchema,
      z.object({
        p1: z.array(budgetMoveSchema),
        p2: z.array(budgetMoveSchema),
        joint: z.array(budgetMoveSchema),
      }),
    )
    .default({}),
  unusualThresholdCents: z.number().int(),
  /** What the household means to keep each month, or null until it's set (Month, Combined). */
  savingTargetCents: z.number().int().positive().nullable().default(null),
  /** The two people's names for the switcher, or null until they're set (More > People). */
  people: peopleSchema.nullable(),
  /** Per pool: goal and promotion ids in the order its savings fill them, top first (Plans). */
  savingsOrders: z.object({
    joint: z.array(recordIdSchema),
    p1: z.array(recordIdSchema),
    p2: z.array(recordIdSchema),
  }),
  /** Goals, 0% APR promotions, expected income and expected costs, oldest first. */
  plans: z.array(z.object({ id: recordIdSchema, data: planRecordSchema })),
  /** Log entries, newest first. */
  log: z.array(z.object({ id: recordIdSchema, data: logRecordSchema })),
  /** Reports, newest first. */
  reports: z.array(z.object({ id: recordIdSchema, data: reportRecordSchema })),
  /** When the last encrypted backup was downloaded, or null if never. */
  lastBackupAt: z.iso.datetime().nullable(),
  /** Shares: lots bought (and sold), stocks watched, and the latest numbers for each stock. */
  lots: z.array(z.object({ id: recordIdSchema, data: lotRecordSchema })).default([]),
  watchlist: z.array(z.object({ id: recordIdSchema, data: watchRecordSchema })).default([]),
  quotes: z.array(quoteSummarySchema).default([]),
  /** Month-end figures for the current month and the 12 before it, oldest first. */
  snapshots: z.array(snapshotRecordSchema).default([]),
  /**
   * The live record on paper, worked out on the server from every saved month-end; null until
   * the first one has settled.
   */
  paperRecord: paperRecordSchema.nullable().default(null),
  /** Whether prices (Tiingo) and earnings (SEC) are set up on the server. */
  sharesSetup: z
    .object({ prices: z.boolean(), earnings: z.boolean() })
    .default({ prices: false, earnings: false }),
});
export type DataResponse = z.infer<typeof dataResponseSchema>;

/** At most this many months per read (Insights needs a year plus the current month). */
export const MAX_MONTHS_PER_READ = 13;
