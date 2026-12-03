/**
 * Insights, all deterministic and tested (no AI):
 * - spending per month;
 * - recurring charges: the same merchant 3+ times, evenly spaced (weekly, every 2 weeks, monthly,
 *   quarterly or yearly, give or take a few days), amounts within 10% of each other. Credit card
 *   payments don't count: what was bought on the card is already counted;
 * - unusual charges: at least 3× the merchant's usual (median) amount, and at least $25 more,
 *   once there are 3+ earlier charges there, or at least the threshold (default $200) at a
 *   merchant never used before.
 *
 * Only money out counts; pending charges are left out of recurring detection (they may change).
 */
import { spendingByCategory } from './budget.js';
import { categoryOf, type CategoryIndex } from './categories.js';
import { addMonths, daysInMonth } from './dates.js';
import type { TxnRecord } from './plaidSchemas.js';

type Txn = Pick<TxnRecord, 'user' | 'plaid'>;

/** A "large" charge must be at least this much over the usual, so a $17 lunch isn't flagged. */
export const MIN_UNUSUAL_EXTRA_CENTS = 2_500;

/** Paying off a card, unless the person filed it under another category. */
function isCardPayment(t: Txn): boolean {
  return (
    t.user.category === undefined &&
    t.plaid.categoryDetailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'
  );
}
export interface IdTxn {
  id: string;
  data: Txn;
}

/** Spending (positive cents) for each month, in the given order. */
export function spendingByMonth(
  txns: readonly Txn[],
  months: readonly string[],
  categories: CategoryIndex,
): { month: string; cents: number }[] {
  return months.map((month) => {
    let cents = 0;
    for (const v of spendingByCategory(txns, month, categories).values()) cents += v;
    return { month, cents };
  });
}

/** A merchant identity that ignores store numbers and punctuation ("NETFLIX.COM #123" → "netflix com"). */
export function merchantKey(txn: Txn): string {
  const raw = (txn.plaid.merchant ?? txn.plaid.name).toLowerCase();
  const cleaned = raw
    .replace(/[0-9#*]+/g, ' ')
    .replace(/[^a-z& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw.trim();
}

function displayName(txn: Txn): string {
  return txn.plaid.merchant ?? txn.plaid.name;
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const dateOfDay = (day: number) =>
  new Date(Math.round(day) * 86_400_000).toISOString().slice(0, 10);

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : Math.round(((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
}

export const CADENCES = [
  { name: 'weekly', label: 'Every week', days: 7, tolerance: 2, perMonth: 52 / 12 },
  { name: 'biweekly', label: 'Every 2 weeks', days: 14, tolerance: 3, perMonth: 26 / 12 },
  { name: 'monthly', label: 'Every month', days: 30.44, tolerance: 4, perMonth: 1 },
  { name: 'quarterly', label: 'Every 3 months', days: 91.31, tolerance: 8, perMonth: 1 / 3 },
  { name: 'yearly', label: 'Every year', days: 365.25, tolerance: 12, perMonth: 1 / 12 },
] as const;
export type Cadence = (typeof CADENCES)[number];

export interface Recurring {
  key: string;
  merchant: string;
  cadence: Cadence;
  /** The usual (median) charge, positive cents. */
  typicalCents: number;
  /** What it costs per month on average, positive cents. */
  monthlyCents: number;
  lastDate: string;
  nextDate: string;
  count: number;
}

function nextDateFor(cadence: Cadence, last: string): string {
  if (cadence.name === 'monthly' || cadence.name === 'quarterly' || cadence.name === 'yearly') {
    const step = cadence.name === 'monthly' ? 1 : cadence.name === 'quarterly' ? 3 : 12;
    const month = addMonths(last.slice(0, 7), step);
    const day = Math.min(Number(last.slice(8, 10)), daysInMonth(month));
    return `${month}-${String(day).padStart(2, '0')}`;
  }
  return dateOfDay(dayNumber(last) + cadence.days);
}

/** Recurring charges still active as of `today`, most expensive per month first. */
export function findRecurring(txns: readonly Txn[], today: string): Recurring[] {
  const groups = new Map<string, Txn[]>();
  for (const t of txns) {
    if (t.plaid.cents >= 0 || t.plaid.pending || isCardPayment(t)) continue;
    const key = merchantKey(t);
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }

  const out: Recurring[] = [];
  for (const [key, list] of groups) {
    if (list.length < 3) continue;
    const sorted = [...list].sort((a, b) => a.plaid.date.localeCompare(b.plaid.date));
    // Use the longest recent run that fits one cadence (older history may follow another).
    for (let k = sorted.length; k >= 3; k--) {
      const run = sorted.slice(-k);
      const days = run.map((t) => dayNumber(t.plaid.date));
      const gaps = days.slice(1).map((d, i) => d - (days[i] ?? d));
      const cadence = CADENCES.find((c) => gaps.every((g) => Math.abs(g - c.days) <= c.tolerance));
      if (!cadence) continue;
      const amounts = run.map((t) => -t.plaid.cents);
      const typical = median(amounts);
      if (!amounts.every((a) => Math.abs(a - typical) <= typical * 0.1)) continue;
      const last = run.at(-1);
      if (!last) continue;
      // Stopped if it's well past when the next one was due.
      if (dayNumber(today) - dayNumber(last.plaid.date) > cadence.days * 1.5 + cadence.tolerance)
        break;
      out.push({
        key,
        merchant: displayName(last),
        cadence,
        typicalCents: typical,
        monthlyCents: Math.round(typical * cadence.perMonth),
        lastDate: last.plaid.date,
        nextDate: nextDateFor(cadence, last.plaid.date),
        count: run.length,
      });
      break;
    }
  }
  return out.sort(
    (a, b) => b.monthlyCents - a.monthlyCents || a.merchant.localeCompare(b.merchant),
  );
}

export interface Unusual {
  id: string;
  merchant: string;
  date: string;
  /** Positive cents. */
  cents: number;
  reason: 'large' | 'new';
  /** For 'large': the merchant's usual charge and how many times bigger this one is. */
  usualCents?: number;
  multiple?: number;
}

/** Unusual charges dated on or after `since`, newest first. */
export function findUnusual(
  txns: readonly IdTxn[],
  options: { since: string; thresholdCents: number; categories: CategoryIndex },
): Unusual[] {
  const out: Unusual[] = [];
  // Purchases only: a card payment or transfer is never an "unusual charge".
  const outflows = txns.filter(
    (t) => t.data.plaid.cents < 0 && options.categories.isSpending(categoryOf(t.data)),
  );
  const byKey = new Map<string, IdTxn[]>();
  for (const t of outflows) {
    const key = merchantKey(t.data);
    const list = byKey.get(key) ?? [];
    list.push(t);
    byKey.set(key, list);
  }
  for (const t of outflows) {
    if (t.data.plaid.date < options.since) continue;
    const amount = -t.data.plaid.cents;
    const earlier = (byKey.get(merchantKey(t.data)) ?? [])
      .filter((o) => o.data.plaid.date < t.data.plaid.date)
      .map((o) => -o.data.plaid.cents);
    const base = {
      id: t.id,
      merchant: displayName(t.data),
      date: t.data.plaid.date,
      cents: amount,
    };
    if (earlier.length >= 3) {
      const usual = median(earlier);
      if (usual > 0 && amount >= usual * 3 && amount - usual >= MIN_UNUSUAL_EXTRA_CENTS) {
        out.push({
          ...base,
          reason: 'large',
          usualCents: usual,
          multiple: Math.round((amount / usual) * 10) / 10,
        });
      }
    } else if (earlier.length === 0 && amount >= options.thresholdCents) {
      out.push({ ...base, reason: 'new' });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || b.cents - a.cents);
}
