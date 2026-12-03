import { describe, expect, it } from 'vitest';
import {
  balanceToCents,
  formatCents,
  parseDollarsInput,
  plaidAmountToCents,
  sumCents,
} from './money.js';

describe('balanceToCents', () => {
  it('keeps the balance sign, unlike transaction amounts', () => {
    expect(balanceToCents(1234.56)).toBe(123456);
    expect(balanceToCents(-20)).toBe(-2000);
  });

  it('never returns negative zero', () => {
    expect(Object.is(balanceToCents(0), 0)).toBe(true);
    expect(Object.is(balanceToCents(-0), 0)).toBe(true);
  });
});

describe('plaidAmountToCents', () => {
  it('turns a Plaid outflow (positive dollars) into negative cents', () => {
    expect(plaidAmountToCents(84.12)).toBe(-8412);
  });

  it('turns a Plaid inflow (negative dollars) into positive cents', () => {
    expect(plaidAmountToCents(-2500)).toBe(250000);
  });

  it('is exact for amounts that are not representable in binary floating point', () => {
    expect(plaidAmountToCents(0.29)).toBe(-29);
    expect(plaidAmountToCents(19.99)).toBe(-1999);
    expect(plaidAmountToCents(-0.07)).toBe(7);
    expect(plaidAmountToCents(1234567.89)).toBe(-123456789);
  });

  it('returns 0, never -0, for a zero amount', () => {
    expect(Object.is(plaidAmountToCents(0), 0)).toBe(true);
    expect(Object.is(plaidAmountToCents(-0), 0)).toBe(true);
  });

  it('rounds sub-cent amounts half away from zero', () => {
    expect(plaidAmountToCents(0.125)).toBe(-13);
    expect(plaidAmountToCents(-0.125)).toBe(13);
  });

  it('rejects non-finite amounts', () => {
    expect(() => plaidAmountToCents(Number.NaN)).toThrow(RangeError);
    expect(() => plaidAmountToCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('sumCents', () => {
  it('adds integer cents', () => {
    expect(sumCents([100, -250, 1])).toBe(-149);
  });

  it('returns 0 for an empty list', () => {
    expect(sumCents([])).toBe(0);
  });

  it('rejects a non-integer value instead of silently producing a float', () => {
    expect(() => sumCents([100, 0.5])).toThrow(RangeError);
  });
});

describe('formatCents', () => {
  it('formats dollars with a thousands separator and two decimals', () => {
    expect(formatCents(123456)).toBe('$1,234.56');
  });

  it('uses a true minus sign for negative amounts', () => {
    expect(formatCents(-8412)).toBe('−$84.12');
  });

  it('can always show the sign, for money in and out', () => {
    expect(formatCents(250000, { sign: 'always' })).toBe('+$2,500.00');
    expect(formatCents(0, { sign: 'always' })).toBe('$0.00');
  });

  it('can hide the sign, for magnitudes', () => {
    expect(formatCents(-8412, { sign: 'never' })).toBe('$84.12');
  });

  it('can round to whole dollars', () => {
    expect(formatCents(4350, { wholeDollars: true })).toBe('$44');
    expect(formatCents(-4349, { wholeDollars: true })).toBe('−$43');
  });
});

describe('parseDollarsInput', () => {
  it.each([
    ['12', 1200],
    ['12.3', 1230],
    ['12.34', 1234],
    ['.5', 50],
    ['$1,234.56', 123456],
    ['  7.00 ', 700],
    ['0', 0],
  ])('parses %j as %i cents', (input, cents) => {
    expect(parseDollarsInput(input)).toBe(cents);
  });

  it.each(['', ' ', 'abc', '12.345', '-5', '1,2,3.4.5', '1e3', '$', '12.'])(
    'rejects %j',
    (input) => {
      expect(parseDollarsInput(input)).toBeNull();
    },
  );

  it('rejects amounts beyond a sane household ceiling', () => {
    expect(parseDollarsInput('100000000')).toBeNull();
  });
});
