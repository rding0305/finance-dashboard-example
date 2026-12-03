/**
 * Request bodies for /api/edit/:action, shared by the browser (which builds them) and the server
 * (which validates every one before touching data).
 */
import { z } from 'zod';
import { BUDGET_KINDS, categorySchema } from './categories.js';
import {
  BUDGET_OWNERS,
  centsSchema,
  monthSchema,
  notesSchema,
  ownerSchema,
  peopleSchema,
} from './commonSchemas.js';
import { categoryKeySchema, recordIdSchema, splitPartSchema } from './plaidSchemas.js';
import { logInputSchema } from './log.js';
import { planInputSchema } from './plans.js';
import { lotInputSchema, MAX_WATCH, tickerSchema } from './shares.js';
import { ruleRecordSchema } from './rules.js';

export { categoryKeySchema };

/** A budget limit or threshold: whole cents from $0 to $10,000,000. */
export const centsLimitSchema = z.number().int().min(0).max(1_000_000_000);

export const txnEditSchema = z.object({
  id: recordIdSchema,
  /** A category key, or null to go back to Plaid's category. Omit to leave it alone. */
  category: categoryKeySchema.nullable().optional(),
  /** Notes, or null/empty to remove them. */
  notes: notesSchema.nullable().optional(),
  /** Split parts (signed like the charge), or null to remove the split. */
  split: z.array(splitPartSchema).min(2).max(20).nullable().optional(),
});
export type TxnEdit = z.infer<typeof txnEditSchema>;

/**
 * Change an account's net-worth switch, its owner (null: nobody's), whether it counts as savings,
 * or a card's due day (null clears it).
 */
export const accountEditSchema = z
  .object({
    id: recordIdSchema,
    hidden: z.boolean().optional(),
    owner: ownerSchema.nullable().optional(),
    /** Counts as savings for goals; null goes back to the default. */
    savings: z.boolean().nullable().optional(),
    dueDay: z.number().int().min(1).max(31).nullable().optional(),
  })
  .refine(
    (b) =>
      b.hidden !== undefined ||
      b.owner !== undefined ||
      b.savings !== undefined ||
      b.dueDay !== undefined,
    'Nothing to change',
  );

export const ruleCreateSchema = ruleRecordSchema.pick({
  field: true,
  op: true,
  text: true,
  category: true,
});
export const ruleIdSchema = z.object({ id: recordIdSchema });
export const ruleMoveSchema = z.object({ id: recordIdSchema, direction: z.enum(['up', 'down']) });

export const budgetEditSchema = z.object({
  month: monthSchema,
  /** Whose budget; the joint one when left out. */
  owner: z.enum(BUDGET_OWNERS).optional(),
  /** The limits as set: the month's moves stay on top of them. */
  limits: z.record(categoryKeySchema, centsLimitSchema),
});

/** A move's key: the report it came from and its line. */
export const budgetMoveKeySchema = z.string().regex(/^[A-Za-z0-9_:.-]{1,200}$/);
export const budgetMoveSchema = z
  .object({
    key: budgetMoveKeySchema,
    from: categoryKeySchema,
    to: categoryKeySchema,
    cents: centsLimitSchema.min(1),
  })
  .refine((m) => m.from !== m.to, 'A move needs two different lines.');
/** Make a move in this month's budget (`add`), or undo one (`remove`, by its key). */
export const budgetMoveEditSchema = z
  .object({
    month: monthSchema,
    /** Whose budget; the joint one when left out. */
    owner: z.enum(BUDGET_OWNERS).optional(),
    add: budgetMoveSchema.optional(),
    remove: budgetMoveKeySchema.optional(),
  })
  .refine((b) => (b.add === undefined) !== (b.remove === undefined), 'Give add or remove.');

export const categoryCreateSchema = categorySchema.pick({ name: true, kind: true });
export const categoryRenameSchema = z.object({
  key: categoryKeySchema,
  name: categorySchema.shape.name,
});
/** How a spending category sits in the budget: flexible, a set-aside or bills. */
export const categoryBudgetKindSchema = z.object({
  key: categoryKeySchema,
  budgetKind: z.enum(BUDGET_KINDS),
});
export const categoryDeleteSchema = z.object({
  key: categoryKeySchema,
  /** Where this category's transactions, split parts, rules and limits go. */
  moveTo: categoryKeySchema,
});

export const settingsEditSchema = z
  .object({
    unusualThresholdCents: centsLimitSchema.min(100).optional(),
    people: peopleSchema.optional(),
    /** One pool's goal and promotion ids, top first: the order its savings fill them. */
    savingsOrder: z.object({ pool: ownerSchema, ids: z.array(recordIdSchema).max(500) }).optional(),
    /** What the household means to keep each month, whole cents; null removes the target. */
    savingTargetCents: centsLimitSchema.min(100).nullable().optional(),
  })
  .refine(
    (b) =>
      b.unusualThresholdCents !== undefined ||
      b.people !== undefined ||
      b.savingsOrder !== undefined ||
      b.savingTargetCents !== undefined,
    'Nothing to change',
  );

/** Create a plan (no id) or replace one (its id). */
export const planSaveSchema = z.object({ id: recordIdSchema.optional(), plan: planInputSchema });
export const planDeleteSchema = z.object({ id: recordIdSchema });

/** The kinds of account that can be typed in by hand, as Plaid would type them. */
export const MANUAL_KINDS = {
  student: { label: 'Student loan', type: 'loan', subtype: 'student' },
  mortgage: { label: 'Mortgage', type: 'loan', subtype: 'mortgage' },
  auto: { label: 'Car loan', type: 'loan', subtype: 'auto' },
  loan: { label: 'Other loan', type: 'loan', subtype: 'loan' },
  credit: { label: 'Credit card', type: 'credit', subtype: 'credit card' },
  cash: { label: 'Cash or savings', type: 'depository', subtype: 'savings' },
  investment: { label: 'Investment', type: 'investment', subtype: 'brokerage' },
} as const;
export type ManualKind = keyof typeof MANUAL_KINDS;

/** Add (no id) or update (its id) an account typed in by hand. Balances are owed for loans and cards. */
export const manualSaveSchema = z.object({
  id: recordIdSchema.optional(),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(Object.keys(MANUAL_KINDS) as [ManualKind, ...ManualKind[]]),
  balanceCents: centsSchema.refine((c) => c >= 0 && c <= 100_000_000_00, 'Out of range'),
  aprBps: z.number().int().min(0).max(10_000).optional(),
  minimumCents: centsSchema.refine((c) => c >= 0 && c <= 100_000_000_00, 'Out of range').optional(),
  dueDay: z.number().int().min(1).max(31).optional(),
  owner: ownerSchema.nullable().optional(),
});
export const manualDeleteSchema = z.object({ id: recordIdSchema });

/** A card's own transactions export (Apple Card CSV), imported onto a card added by hand. */
export const cardImportSchema = z.object({
  id: recordIdSchema,
  csv: z.string().min(1).max(1_000_000),
});

/** Add a log entry (no id) or replace one (its id). */
export const logSaveSchema = z.object({ id: recordIdSchema.optional(), entry: logInputSchema });
export const logDeleteSchema = z.object({ id: recordIdSchema });

/** A decision on a report's step; null clears it. */
export const reportDecisionSchema = z.object({
  id: recordIdSchema,
  stepId: z.string().regex(/^[a-z0-9-]{1,40}$/),
  decision: z.enum(['done', 'notnow']).nullable(),
  /** Why not, for "Not now": the next report reads it. Empty clears it; absent keeps it. */
  reason: z.string().trim().max(300).optional(),
});
export const reportDeleteSchema = z.object({ id: recordIdSchema });

/** Add a lot of shares (no id) or replace one (its id), sales included. */
export const lotSaveSchema = z.object({ id: recordIdSchema.optional(), lot: lotInputSchema });
export const lotDeleteSchema = z.object({ id: recordIdSchema });

/** Watch a stock, or stop watching it. */
export const watchAddSchema = z.object({ ticker: tickerSchema });
/** Watch several at once (a pasted list), each checked like a single one. */
export const watchAddManySchema = z.object({
  tickers: z.array(tickerSchema).min(1).max(MAX_WATCH),
});
export const watchDeleteSchema = z.object({ id: recordIdSchema });
