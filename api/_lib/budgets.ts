/**
 * Budget limits per month, kept separately for each person and for joint (shared) spending; the
 * household (Combined) budget is them added up (the joint limits only while an account is joint:
 * see householdLimits in src/lib/budget.ts), so every dollar is budgeted once. A month
 * without its own limits uses the most recent earlier month's, for each owner on its own; saving a
 * month stores that owner's own copy.
 *
 * Limits saved before per-person budgets have no owner and an id without one: they are the joint
 * budget, so nothing needed migrating.
 *
 * A month's record can also hold moves: amounts taken from one flexible line and given to another
 * for that month only (docs/BUDGET_SPEC.md section 6). The limits read for that month include
 * them. A later month reads the record's limits as they were set, without the moves.
 */
import { z } from 'zod';
import {
  householdLimits,
  withMoves,
  type BudgetMove,
  type Limits,
  type OwnerLimits,
} from '../../src/lib/budget.js';
import { BUDGET_OWNERS, type BudgetOwner } from '../../src/lib/commonSchemas.js';
import {
  budgetMoveSchema,
  categoryKeySchema,
  centsLimitSchema,
} from '../../src/lib/editSchemas.js';
import { monthSchema } from '../../src/lib/commonSchemas.js';
import type { RecordStore } from './store.js';

/** Moves kept on one owner's month: a weekly report proposes a handful at most. */
export const MAX_MOVES = 20;

export const budgetRecordSchema = z.object({
  month: monthSchema,
  /** Whose budget; absent on records from before per-person budgets, which are the joint one. */
  owner: z.enum(BUDGET_OWNERS).optional(),
  /** The limits as set. */
  limits: z.record(categoryKeySchema, centsLimitSchema),
  /** Moves between flexible lines, for this record's own month only. */
  moves: z.array(budgetMoveSchema).max(MAX_MOVES).optional(),
});
export type BudgetRecord = z.infer<typeof budgetRecordSchema>;
export type OwnerMoves = Record<BudgetOwner, BudgetMove[]>;

/** The joint budget keeps the original id, so limits saved before per-person budgets are it. */
export const budgetId = (month: string, owner: BudgetOwner = 'joint') =>
  owner === 'joint' ? `budget-${month}` : `budget-${owner}-${month}`;

/**
 * Each owner's limits in force for each requested month, carrying earlier months forward per
 * owner, and the moves in them. A month's own moves count in that month only.
 */
export async function budgetsForMonths(
  store: RecordStore,
  months: readonly string[],
): Promise<{ limits: Record<string, OwnerLimits>; moves: Record<string, OwnerMoves> }> {
  const saved = (await store.list('budget', budgetRecordSchema))
    .map((r) => r.data)
    .sort((a, b) => a.month.localeCompare(b.month));
  const limits: Record<string, OwnerLimits> = {};
  const moves: Record<string, OwnerMoves> = {};
  for (const month of months) {
    const latest = (owner: BudgetOwner) =>
      saved.filter((b) => (b.owner ?? 'joint') === owner && b.month <= month).at(-1);
    const movesOf = (owner: BudgetOwner) => {
      const record = latest(owner);
      return record?.month === month ? (record.moves ?? []) : [];
    };
    const pick = (owner: BudgetOwner) => withMoves(latest(owner)?.limits ?? {}, movesOf(owner));
    limits[month] = { p1: pick('p1'), p2: pick('p2'), joint: pick('joint') };
    const made = { p1: movesOf('p1'), p2: movesOf('p2'), joint: movesOf('joint') };
    if (made.p1.length + made.p2.length + made.joint.length > 0) moves[month] = made;
  }
  return { limits, moves };
}

/** Each owner's limits in force for each requested month (budgetsForMonths, the limits alone). */
export async function limitsByOwnerForMonths(
  store: RecordStore,
  months: readonly string[],
): Promise<Record<string, OwnerLimits>> {
  return (await budgetsForMonths(store, months)).limits;
}

/** One owner's record as it would be saved for `month`: its limits as set, and its own moves. */
export async function budgetAsSet(
  store: RecordStore,
  month: string,
  owner: BudgetOwner,
): Promise<{ limits: Limits; moves: BudgetMove[] }> {
  const own = await store.get('budget', budgetId(month, owner), budgetRecordSchema);
  if (own) return { limits: own.limits, moves: own.moves ?? [] };
  // No record of its own: the latest earlier month's limits carry in, and its moves don't.
  const carried = (await store.list('budget', budgetRecordSchema))
    .map((r) => r.data)
    .filter((b) => (b.owner ?? 'joint') === owner && b.month <= month)
    .sort((a, b) => a.month.localeCompare(b.month))
    .at(-1);
  return { limits: carried?.limits ?? {}, moves: [] };
}

/** The household (Combined) limits for each requested month. */
export async function limitsForMonths(
  store: RecordStore,
  months: readonly string[],
  withJoint = true,
): Promise<Record<string, Limits>> {
  const byOwner = await limitsByOwnerForMonths(store, months);
  return Object.fromEntries(
    months.map((m) => [m, householdLimits(byOwner[m] ?? { p1: {}, p2: {}, joint: {} }, withJoint)]),
  );
}

/**
 * Saves one owner's limits as set for `month`. The month's moves are kept as they are unless
 * `moves` gives new ones.
 */
export async function saveLimits(
  store: RecordStore,
  month: string,
  limits: Limits,
  owner: BudgetOwner = 'joint',
  moves?: readonly BudgetMove[],
): Promise<void> {
  const kept =
    moves ?? (await store.get('budget', budgetId(month, owner), budgetRecordSchema))?.moves ?? [];
  const data = budgetRecordSchema.parse({
    month,
    ...(owner === 'joint' ? {} : { owner }),
    limits,
    ...(kept.length > 0 ? { moves: kept } : {}),
  });
  await store.put('budget', { id: budgetId(month, owner), data, month });
}
