/**
 * Paychecks: deposits that repeat, found the way recurring charges are (insights.ts) but for money
 * in. A paycheck is a deposit filed under an income category (not interest, dividends or a tax
 * refund) from the same payer into the same account, 3+ times, evenly spaced: every week, every 2
 * weeks, twice a month or every month. Pay can vary a little (overtime, a benefits change), so all
 * but one of 4+ deposits must be within 20% of the usual (median) amount; and the usual must be at
 * least $100, so a little monthly cash-back isn't pay. Same-day deposits from one payer to one
 * account count as one.
 *
 * What's found is what lands in the bank: pay after taxes and whatever comes out first (401(k),
 * insurance). Regular take-home spreads each paycheck over a year: every 2 weeks is 26 a year,
 * so 26 ÷ 12 a month, never "however many fell in this month". A month with more than the usual
 * number of paydays (a third biweekly paycheck) is called out, not counted as a raise.
 */
import { categoryOf, categoryParts, type CategoryIndex } from './categories.js';
import { addMonths, daysInMonth, monthOf } from './dates.js';
import { merchantKey } from './insights.js';
import type { TxnRecord } from './plaidSchemas.js';

type Txn = Pick<TxnRecord, 'user' | 'plaid'>;

/**
 * A payer's name to show: Plaid's merchant, else the bank's direct-deposit description without
 * its ids and account holder ("ACME DES:PAYROLL ID:123 INDN:SMITH J CO ID:9 PPD" → "ACME PAYROLL").
 */
export function payerName(p: Pick<TxnRecord['plaid'], 'merchant' | 'name'>): string {
  if (p.merchant) return p.merchant;
  const ach = /^(.+?)\s+DES:\s*(.+?)\s+(?:ID:|INDN:|CO ID:)/.exec(p.name);
  return ach?.[1] && ach[2] ? `${ach[1]} ${ach[2]}` : p.name;
}

/** The smallest usual amount that counts as pay. */
export const MIN_PAYCHECK_CENTS = 10_000;

/** Income Plaid knows isn't pay. */
const NOT_PAY = new Set(['INCOME_INTEREST_EARNED', 'INCOME_DIVIDENDS', 'INCOME_TAX_REFUND']);

export const PAY_CADENCES = [
  // `gap`: how far one gap may stray (weekends, holidays); `mean`: how far their average may.
  { name: 'weekly', label: 'Every week', days: 7, gap: 2, mean: 0.75, perYear: 52 },
  { name: 'biweekly', label: 'Every 2 weeks', days: 14, gap: 3, mean: 0.75, perYear: 26 },
  // The 1st and 15th, or the 15th and the last day: gaps of 13 to 17 days, 15.2 on average.
  {
    name: 'semimonthly',
    label: 'Twice a month',
    days: 365.25 / 24,
    gap: 5,
    mean: 0.75,
    perYear: 24,
  },
  { name: 'monthly', label: 'Every month', days: 365.25 / 12, gap: 4, mean: 2, perYear: 12 },
] as const;
export type PayCadence = (typeof PAY_CADENCES)[number];

export interface Paycheck {
  /** The account and payer it's found by. */
  key: string;
  payer: string;
  accountId: string;
  cadence: PayCadence;
  /** The usual (median) amount, positive cents. */
  typicalCents: number;
  /** The latest amount: a raise or a change in deductions shows here first. */
  latestCents: number;
  /** Spread over a year: typical × paychecks a year ÷ 12. */
  perMonthCents: number;
  /** The number of paydays most months have (2 for every 2 weeks; some months have 3). */
  usualPerMonth: number;
  lastDate: string;
  /** About when the next one lands (pay moves for weekends and holidays). */
  nextDate: string;
  /** Each payday found, oldest first. */
  dates: string[];
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const dateOfDay = (day: number) =>
  new Date(Math.round(day) * 86_400_000).toISOString().slice(0, 10);

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : Math.round(((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
}

/** What a deposit is grouped by: the account it lands in and who pays it. */
export const paycheckKey = (t: Txn) => `${t.plaid.accountId}|${merchantKey(t)}`;

function nextDateFor(cadence: PayCadence, last: string): string {
  if (cadence.name === 'monthly') {
    const month = addMonths(last.slice(0, 7), 1);
    const day = Math.min(Number(last.slice(8, 10)), daysInMonth(month));
    return `${month}-${String(day).padStart(2, '0')}`;
  }
  return dateOfDay(dayNumber(last) + cadence.days);
}

function cadenceOf(dates: readonly string[]): PayCadence | undefined {
  const days = dates.map(dayNumber);
  const gaps = days.slice(1).map((d, i) => d - (days[i] ?? d));
  const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
  return PAY_CADENCES.find(
    (c) => Math.abs(mean - c.days) <= c.mean && gaps.every((g) => Math.abs(g - c.days) <= c.gap),
  );
}

/** Paychecks still coming as of `today`, the biggest per month first. */
export function findPaychecks(
  txns: readonly Txn[],
  today: string,
  categories: CategoryIndex,
): Paycheck[] {
  /** Per account and payer: cents by date, with a name to show. */
  const groups = new Map<
    string,
    { payer: string; accountId: string; byDate: Map<string, number> }
  >();
  for (const t of txns) {
    const p = t.plaid;
    if (p.cents <= 0 || p.pending || t.user.split) continue;
    if (categories.get(categoryOf(t)).kind !== 'income') continue;
    if (p.categoryDetailed && NOT_PAY.has(p.categoryDetailed)) continue;
    const key = paycheckKey(t);
    const g = groups.get(key) ?? {
      payer: payerName(p),
      accountId: p.accountId,
      byDate: new Map<string, number>(),
    };
    g.byDate.set(p.date, (g.byDate.get(p.date) ?? 0) + p.cents);
    groups.set(key, g);
  }

  const out: Paycheck[] = [];
  for (const [key, g] of groups) {
    const all = [...g.byDate].sort((a, b) => a[0].localeCompare(b[0]));
    // The longest recent run that fits one cadence (an older job or schedule may come before it).
    for (let k = all.length; k >= 3; k--) {
      const run = all.slice(-k);
      const dates = run.map(([d]) => d);
      const cadence = cadenceOf(dates);
      if (!cadence) continue;
      const amounts = run.map(([, c]) => c);
      const typical = median(amounts);
      const near = amounts.filter((a) => Math.abs(a - typical) <= typical * 0.2).length;
      if (near < (k >= 4 ? k - 1 : k) || typical < MIN_PAYCHECK_CENTS) continue;
      const last = dates.at(-1) ?? '';
      // Stopped (a job ended) if it's well past when the next one was due.
      if (dayNumber(today) - dayNumber(last) > cadence.days * 1.5 + cadence.gap) break;
      out.push({
        key,
        payer: g.payer,
        accountId: g.accountId,
        cadence,
        typicalCents: typical,
        latestCents: amounts.at(-1) ?? typical,
        perMonthCents: Math.round((typical * cadence.perYear) / 12),
        usualPerMonth: Math.floor(cadence.perYear / 12),
        lastDate: last,
        nextDate: nextDateFor(cadence, last),
        dates,
      });
      break;
    }
  }
  return out.sort((a, b) => b.perMonthCents - a.perMonthCents || a.payer.localeCompare(b.payer));
}

/** Regular take-home per month: every paycheck spread over a year. */
export const takeHomePerMonth = (paychecks: readonly Paycheck[]) =>
  paychecks.reduce((s, p) => s + p.perMonthCents, 0);

/** Paydays found in `month` ("2026-09"), and the pay beyond the usual number of them. */
export function paydaysIn(p: Paycheck, month: string): { count: number; extraCents: number } {
  const count = p.dates.filter((d) => d.startsWith(`${month}-`)).length;
  return { count, extraCents: Math.max(0, count - p.usualPerMonth) * p.typicalCents };
}

/** Income in a transaction: its parts filed under an income category (as the period totals count). */
function incomeIn(t: Txn, categories: CategoryIndex): number {
  return categoryParts(t)
    .filter((part) => categories.get(part.category).kind === 'income')
    .reduce((s, part) => s + part.cents, 0);
}

export interface IncomeMonth {
  month: string;
  /** All income, as the period totals count it. */
  cents: number;
  /** The part from paychecks, and how many paydays. */
  paycheckCents: number;
  paydays: number;
}

/** Income per month, with the part from paychecks (a third payday shows as 3). */
export function incomeByMonth(
  txns: readonly Txn[],
  months: readonly string[],
  categories: CategoryIndex,
  paychecks: readonly Paycheck[],
): IncomeMonth[] {
  const keys = new Set(paychecks.map((p) => p.key));
  const byMonth = new Map(
    months.map((m) => [m, { month: m, cents: 0, paycheckCents: 0, days: new Set<string>() }]),
  );
  for (const t of txns) {
    const row = byMonth.get(monthOf(t.plaid.date));
    if (!row) continue;
    const cents = incomeIn(t, categories);
    if (cents === 0) continue;
    row.cents += cents;
    if (keys.has(paycheckKey(t))) {
      row.paycheckCents += cents;
      row.days.add(`${paycheckKey(t)}|${t.plaid.date}`);
    }
  }
  return [...byMonth.values()].map(({ days, ...row }) => ({ ...row, paydays: days.size }));
}

export interface IncomeSource {
  name: string;
  cents: number;
  /** A paycheck found by findPaychecks. */
  paycheck: boolean;
}

/** How many sources to name before the rest is "Everything else". */
const SOURCES_SHOWN = 6;

/**
 * Income over `months` by where it came from: each paycheck by payer, interest and dividends, tax
 * refunds, then other payers by name; the biggest first, the small ones together at the end.
 */
export function incomeBySource(
  txns: readonly Txn[],
  months: readonly string[],
  categories: CategoryIndex,
  paychecks: readonly Paycheck[],
): IncomeSource[] {
  const payers = new Map(paychecks.map((p) => [p.key, p.payer]));
  const inPeriod = new Set(months);
  const totals = new Map<string, IncomeSource>();
  for (const t of txns) {
    if (!inPeriod.has(monthOf(t.plaid.date))) continue;
    const cents = incomeIn(t, categories);
    if (cents === 0) continue;
    const detailed = t.plaid.categoryDetailed;
    const payer = payers.get(paycheckKey(t));
    const name =
      payer ??
      (detailed === 'INCOME_INTEREST_EARNED' || detailed === 'INCOME_DIVIDENDS'
        ? 'Interest and dividends'
        : detailed === 'INCOME_TAX_REFUND'
          ? 'Tax refunds'
          : payerName(t.plaid));
    const row = totals.get(name) ?? { name, cents: 0, paycheck: payer !== undefined };
    row.cents += cents;
    totals.set(name, row);
  }
  const sorted = [...totals.values()]
    .filter((r) => r.cents !== 0)
    .sort((a, b) => Number(b.paycheck) - Number(a.paycheck) || b.cents - a.cents);
  if (sorted.length <= SOURCES_SHOWN + 1) return sorted;
  const rest = sorted.slice(SOURCES_SHOWN);
  return [
    ...sorted.slice(0, SOURCES_SHOWN),
    { name: 'Everything else', cents: rest.reduce((s, r) => s + r.cents, 0), paycheck: false },
  ];
}
