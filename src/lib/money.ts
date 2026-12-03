/**
 * Money is always integer cents. Inflows are positive, outflows negative (bank-statement sign).
 * Floats appear only at the Plaid boundary (converted once, here) and in display formatting.
 */
import { CURRENCY } from './config.js';

const MINUS = '−';

/** Largest amount a user may type, in cents ($10,000,000). Anything above is almost surely a typo. */
const MAX_INPUT_CENTS = 1_000_000_000;

/**
 * Convert a Plaid amount (dollars as a float, positive = money out) to signed integer cents
 * (positive = money in). Rounds half away from zero; never returns -0.
 * @throws RangeError for NaN, infinities or values outside the safe integer range.
 */
export function plaidAmountToCents(amount: number): number {
  if (!Number.isFinite(amount)) throw new RangeError('Amount must be a finite number');
  // Number.EPSILON nudges values like 0.125 (stored as 0.12499999…) to round the way a person expects.
  const magnitude = Math.round((Math.abs(amount) + Number.EPSILON) * 100);
  if (!Number.isSafeInteger(magnitude)) throw new RangeError('Amount is out of range');
  if (magnitude === 0) return 0;
  return amount > 0 ? -magnitude : magnitude;
}

/**
 * Convert a Plaid balance (dollars, keeping Plaid's sign: a card's `current` is what you owe) to
 * integer cents without flipping the sign. Never returns -0.
 */
export function balanceToCents(dollars: number): number {
  return plaidAmountToCents(-dollars);
}

/**
 * Sum integer cents.
 * @throws RangeError if any value is not a safe integer, or the total overflows.
 */
export function sumCents(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) throw new RangeError('Cents must be safe integers');
    total += value;
  }
  if (!Number.isSafeInteger(total)) throw new RangeError('Total is out of range');
  return total;
}

export interface FormatCentsOptions {
  /** `auto` shows a minus for negatives; `always` adds + for positives; `never` shows magnitude. */
  sign?: 'auto' | 'always' | 'never';
  /** Round to whole dollars (for headlines and chart axes). */
  wholeDollars?: boolean;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(wholeDollars: boolean): Intl.NumberFormat {
  const key = String(wholeDollars);
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: CURRENCY,
      minimumFractionDigits: wholeDollars ? 0 : 2,
      maximumFractionDigits: wholeDollars ? 0 : 2,
    });
    formatters.set(key, f);
  }
  return f;
}

/** Format signed cents for display, e.g. 123456 → "$1,234.56", -8412 → "−$84.12". */
export function formatCents(cents: number, options: FormatCentsOptions = {}): string {
  const { sign = 'auto', wholeDollars = false } = options;
  const magnitude = Math.abs(cents);
  const rounded = wholeDollars ? Math.round(magnitude / 100) : magnitude / 100;
  const body = formatter(wholeDollars).format(rounded);
  const isZero = wholeDollars ? rounded === 0 : magnitude === 0;
  if (isZero || sign === 'never') return body;
  if (cents < 0) return MINUS + body;
  return sign === 'always' ? `+${body}` : body;
}

const DOLLARS_INPUT = /^\$?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d{1,2})?$/;

/**
 * Parse a dollar amount typed by a person ("12", "12.5", "$1,234.56") into non-negative cents.
 * Returns null for anything ambiguous: more than two decimals, signs, exponents, empty input.
 */
export function parseDollarsInput(input: string): number | null {
  const text = input.trim();
  if (!DOLLARS_INPUT.test(text) || !/\d/.test(text)) return null;
  const [whole = '', fraction = ''] = text.replace(/[$,]/g, '').split('.');
  const cents = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents >= MAX_INPUT_CENTS) return null;
  return cents;
}
