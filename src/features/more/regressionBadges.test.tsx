import { describe, expect, it } from 'vitest';
import {
  badgeRuleProblem,
  badgeRuleSchema,
  badgesFor,
  fittedRanks,
  ruleText,
  type BadgeRule,
} from './regressionBadges';

const rows = [10, 40, 20, 40, 30].map((fitted, i) => ({
  fitted,
  residual: [2, -3, 0, 5, -1][i] ?? 0,
}));
const rule = (r: Partial<BadgeRule>): BadgeRule => ({
  column: 'fitted',
  kind: 'top',
  value: 20,
  label: 'High',
  tone: 'pine',
  ...r,
});
const labels = (b: ReturnType<typeof badgesFor>) =>
  b.map((list) => list.map((x) => x.label).join('+'));

describe('badge rules', () => {
  it('takes the top and bottom N% of rows, ties broken by row order', () => {
    // 20% of 5 rows is 1 row: the first of the two 40s.
    expect(labels(badgesFor(rows, [rule({})]))).toEqual(['', 'High', '', '', '']);
    // 50% of 5 rounds up to 3.
    expect(labels(badgesFor(rows, [rule({ kind: 'bottom', value: 50, label: 'Low' })]))).toEqual([
      'Low',
      '',
      'Low',
      '',
      'Low',
    ]);
    expect(labels(badgesFor(rows, [rule({ value: 100 })]))).toEqual(Array(5).fill('High'));
  });

  it('applies cutoffs on either column, and stacks badges in rule order', () => {
    const b = badgesFor(rows, [
      rule({ column: 'residual', kind: 'gte', value: 2, label: 'Under' }),
      rule({ column: 'residual', kind: 'lte', value: -1, label: 'Over', tone: 'mulberry' }),
      rule({ kind: 'gte', value: 40, label: 'Big' }),
    ]);
    expect(labels(b)).toEqual(['Under', 'Over+Big', '', 'Under+Big', 'Over']);
    expect(b[1]?.[0]).toEqual({ label: 'Over', tone: 'mulberry' });
  });

  it('refuses a stored rule with an out-of-range percentage', () => {
    expect(badgeRuleSchema.safeParse(rule({ value: -20 })).success).toBe(false);
    expect(badgeRuleSchema.safeParse(rule({ value: 500 })).success).toBe(false);
    expect(badgeRuleSchema.safeParse(rule({ kind: 'lte', value: -20 })).success).toBe(true);
  });

  it('ranks rows by fitted value, highest first', () => {
    expect(fittedRanks(rows)).toEqual([5, 1, 4, 2, 3]);
    expect(fittedRanks([])).toEqual([]);
  });

  it('says why a rule is unusable, and puts rules in words', () => {
    expect(badgeRuleProblem(rule({}))).toBeNull();
    expect(badgeRuleProblem(rule({ label: '  ' }))).toBe('Give the badge a label.');
    expect(badgeRuleProblem(rule({ value: 0 }))).toBe(
      'The percentage must be above 0 and at most 100.',
    );
    expect(badgeRuleProblem(rule({ value: 120 }))).not.toBeNull();
    expect(badgeRuleProblem(rule({ kind: 'lte', value: -5 }))).toBeNull();
    expect(badgeRuleProblem(rule({ kind: 'gte', value: Number.NaN }))).toBe(
      'Type a number for the rule.',
    );
    expect(ruleText(rule({}))).toBe('Top 20% of fitted');
    expect(ruleText(rule({ column: 'residual', kind: 'lte', value: -5 }))).toBe('Residual ≤ -5');
  });
});
