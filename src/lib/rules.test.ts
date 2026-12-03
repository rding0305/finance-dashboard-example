import { describe, expect, it } from 'vitest';
import { describeRule, matchRule, sortRules, type RuleRecord } from './rules.js';

const txn = { name: 'SQ *CORNER CAFE 1234', merchant: 'Corner Cafe' };

function rule(overrides: Partial<RuleRecord> = {}): RuleRecord {
  return {
    field: 'merchant',
    op: 'contains',
    text: 'corner',
    category: 'COFFEE',
    order: 0,
    createdAt: '2026-11-23T12:00:00.000Z',
    ...overrides,
  };
}

describe('matchRule', () => {
  it('matches merchant text case-insensitively', () => {
    expect(matchRule([rule()], txn)).toBe('COFFEE');
  });

  it('requires the whole value for equals, ignoring case and surrounding spaces', () => {
    expect(matchRule([rule({ op: 'equals', text: '  corner cafe ' })], txn)).toBe('COFFEE');
    expect(matchRule([rule({ op: 'equals', text: 'corner' })], txn)).toBeNull();
  });

  it('can match the description instead of the merchant', () => {
    expect(matchRule([rule({ field: 'description', text: 'sq *corner' })], txn)).toBe('COFFEE');
  });

  it('never matches a merchant rule when the transaction has no merchant', () => {
    expect(matchRule([rule()], { name: 'CORNER CAFE', merchant: null })).toBeNull();
  });

  it('uses the first matching rule in order', () => {
    const rules = sortRules([
      rule({ text: 'cafe', category: 'SECOND', order: 2 }),
      rule({ text: 'corner', category: 'FIRST', order: 1 }),
    ]);
    expect(matchRule(rules, txn)).toBe('FIRST');
  });

  it('returns null when nothing matches', () => {
    expect(matchRule([rule({ text: 'grocer' })], txn)).toBeNull();
  });
});

describe('sortRules', () => {
  it('orders by position, then by creation time for ties', () => {
    const a = rule({ order: 1, createdAt: '2026-11-23T12:00:02.000Z', category: 'A' });
    const b = rule({ order: 1, createdAt: '2026-11-23T12:00:01.000Z', category: 'B' });
    const c = rule({ order: 0, category: 'C' });
    expect(sortRules([a, b, c]).map((r) => r.category)).toEqual(['C', 'B', 'A']);
  });
});

describe('describeRule', () => {
  it('reads as a short sentence', () => {
    expect(describeRule(rule({ op: 'equals', text: 'Whole Foods' }), 'Food & drink')).toBe(
      'Merchant is “Whole Foods”: Food & drink',
    );
    expect(describeRule(rule({ field: 'description', text: 'SQ *' }), 'Coffee')).toBe(
      'Description contains “SQ *”: Coffee',
    );
  });
});
