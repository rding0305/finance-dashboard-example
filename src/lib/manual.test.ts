import { describe, expect, it } from 'vitest';
import { balanceIsStale, kindOf, parseRate, rateText } from './manual.js';

describe('parseRate and rateText', () => {
  it('reads a percent with up to two decimals, with or without the sign', () => {
    expect(parseRate('5.45')).toBe(545);
    expect(parseRate(' 6.8% ')).toBe(680);
    expect(parseRate('0')).toBe(0);
    expect(parseRate('100')).toBe(10_000);
    expect(rateText(545)).toBe('5.45%');
  });

  it('refuses anything that is not a rate from 0 to 100', () => {
    for (const bad of ['', 'abc', '-1', '5.456', '101', '1,5']) expect(parseRate(bad)).toBeNull();
  });
});

describe('kindOf', () => {
  it('finds the kind from the stored type and subtype', () => {
    expect(kindOf({ plaid: { type: 'loan', subtype: 'student' } } as never)).toBe('student');
    expect(kindOf({ plaid: { type: 'credit', subtype: 'credit card' } } as never)).toBe('credit');
    expect(kindOf({ plaid: { type: 'loan', subtype: 'weird' } } as never)).toBe('loan');
  });
});

describe('balanceIsStale', () => {
  it('nudges after 30 days', () => {
    const now = new Date('2026-11-23T12:00:00Z');
    expect(balanceIsStale('2026-10-25T12:00:00Z', now)).toBe(false);
    expect(balanceIsStale('2026-10-23T11:00:00Z', now)).toBe(true);
  });
});
