import { describe, expect, it } from 'vitest';
import { longTermSummary } from './stockText';

const next = { date: '2026-10-01', longTermFrom: '2027-10-02' };

describe('longTermSummary', () => {
  it('counts long-term lots and names the next one, as before, when all are taxable', () => {
    expect(longTermSummary({ lots: 2, longTermLots: 0, untaxedLots: 0, next })).toBe(
      'No lots are long-term yet. Next: the Oct 1, 2026 lot, long-term from Oct 2, 2027.',
    );
    expect(longTermSummary({ lots: 2, longTermLots: 2, untaxedLots: 0, next: null })).toBe(
      '2 of 2 lots are long-term.',
    );
  });

  it('says there is no wait when every lot is in a Roth IRA', () => {
    expect(longTermSummary({ lots: 1, longTermLots: 0, untaxedLots: 1, next: null })).toBe(
      "The lot is in a Roth IRA: a sale isn't taxed, so there is no one-year wait.",
    );
    expect(longTermSummary({ lots: 3, longTermLots: 0, untaxedLots: 3, next: null })).toBe(
      "All 3 lots are in a Roth IRA: a sale isn't taxed, so there is no one-year wait.",
    );
  });

  it('counts the taxable lots and says the rest are in a Roth IRA when mixed', () => {
    expect(longTermSummary({ lots: 3, longTermLots: 1, untaxedLots: 1, next })).toBe(
      '1 of 2 taxable lots are long-term. Next: the Oct 1, 2026 lot, long-term from Oct 2, 2027. 1 more is in a Roth IRA.',
    );
    expect(longTermSummary({ lots: 4, longTermLots: 0, untaxedLots: 2, next: null })).toBe(
      'No taxable lots are long-term yet. 2 more are in a Roth IRA.',
    );
  });
});
