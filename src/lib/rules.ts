/**
 * Categorization rules. The first matching rule (by its position) sets the category of a newly
 * synced transaction. Rules never touch a transaction the person has edited, and never re-run on
 * transactions that already exist (see api/_lib/sync.ts).
 */
import { z } from 'zod';
import { categoryKeySchema, type TxnPlaidPart } from './plaidSchemas.js';

export const ruleRecordSchema = z.object({
  /** Which text to look at: the merchant name or the bank's description. */
  field: z.enum(['merchant', 'description']),
  op: z.enum(['contains', 'equals']),
  text: z.string().trim().min(1).max(100),
  category: categoryKeySchema,
  /** Position in the list; lower runs first. */
  order: z.number().int().min(0),
  createdAt: z.iso.datetime(),
});
export type RuleRecord = z.infer<typeof ruleRecordSchema>;

/** Rules in the order they run. */
export function sortRules(rules: readonly RuleRecord[]): RuleRecord[] {
  return [...rules].sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

function normalize(s: string): string {
  return s.trim().toLocaleLowerCase('en-US');
}

function matches(rule: RuleRecord, txn: Pick<TxnPlaidPart, 'name' | 'merchant'>): boolean {
  const value = rule.field === 'merchant' ? txn.merchant : txn.name;
  if (value === null) return false;
  const have = normalize(value);
  const want = normalize(rule.text);
  return rule.op === 'equals' ? have === want : have.includes(want);
}

/** The category of the first rule (in the given order) that matches, or null. */
export function matchRule(
  sortedRules: readonly RuleRecord[],
  txn: Pick<TxnPlaidPart, 'name' | 'merchant'>,
): string | null {
  return sortedRules.find((r) => matches(r, txn))?.category ?? null;
}

/** A rule as a short sentence, e.g. 'Merchant is “Whole Foods”: Food & drink'. */
export function describeRule(
  rule: Pick<RuleRecord, 'field' | 'op' | 'text'>,
  categoryName: string,
): string {
  const what = rule.field === 'merchant' ? 'Merchant' : 'Description';
  const how = rule.op === 'equals' ? 'is' : 'contains';
  return `${what} ${how} “${rule.text}”: ${categoryName}`;
}
