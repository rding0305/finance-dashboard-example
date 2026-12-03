/**
 * Insights' income: where the money came from over the period, following the person switcher.
 * Regular take-home (each paycheck spread over the year, so a month with a third payday isn't a
 * raise), income per month with the part from paychecks (tap or drag to read a month), income by
 * source, and the paychecks found in the deposits. The math is in src/lib/paychecks.ts.
 */
import { useState } from 'react';
import type { CategoryIndex } from '../../lib/categories';
import type { People } from '../../lib/commonSchemas';
import type { AccountRow } from '../../lib/dataSchemas';
import { monthName } from '../../lib/headline';
import { formatCents } from '../../lib/money';
import {
  findPaychecks,
  incomeByMonth,
  incomeBySource,
  takeHomePerMonth,
  type Paycheck,
} from '../../lib/paychecks';
import type { TxnRecord } from '../../lib/plaidSchemas';
import { longDate } from '../../lib/plans';
import { GroupedList, Section } from '../../app/ui';
import { MonthlyChart } from './MonthlyChart';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });

function whose(account: AccountRow | undefined, people: People | null): string | null {
  const owner = account?.user.owner;
  if (owner === 'joint') return 'Joint';
  return owner && people ? people[owner] : null;
}

/** One paycheck: the usual amount, how often, spread per month, and a change in the latest. */
function PaycheckRow({
  p,
  account,
  people,
}: {
  p: Paycheck;
  account: AccountRow | undefined;
  people: People | null;
}) {
  const change = p.latestCents - p.typicalCents;
  const meta = [
    account && `${account.plaid.name}${account.plaid.mask ? ` ending ${account.plaid.mask}` : ''}`,
    whose(account, people),
  ].filter(Boolean);
  return (
    <li className="flex flex-col gap-1 p-4">
      <p className="font-semibold">{p.payer}</p>
      {meta.length > 0 && <p className="text-small text-ink-2">{meta.join('. ')}.</p>}
      <p>
        <span className="tabular">{formatCents(p.typicalCents)}</span>{' '}
        {p.cadence.label.toLowerCase()}, about{' '}
        <span className="tabular">{money(p.perMonthCents)}</span> a month. Next around{' '}
        {longDate(p.nextDate)}.
      </p>
      {Math.abs(change) > p.typicalCents * 0.02 && (
        <p className="text-ink-2">
          The latest, on {longDate(p.lastDate)}, was{' '}
          <span className="tabular">{formatCents(p.latestCents)}</span>:{' '}
          <span className="tabular">{formatCents(Math.abs(change))}</span>{' '}
          {change > 0 ? 'more' : 'less'} than usual.
        </p>
      )}
    </li>
  );
}

export function IncomeSection({
  records,
  accounts,
  people,
  months,
  chartMonths,
  cats,
  asOf,
  thisMonth,
}: {
  /** The view's transactions: 13 months up to the period's end. */
  records: readonly Pick<TxnRecord, 'user' | 'plaid'>[];
  accounts: readonly AccountRow[];
  people: People | null;
  months: readonly string[];
  chartMonths: readonly string[];
  cats: CategoryIndex;
  /** The period's end, or today when it ends this month. */
  asOf: string;
  thisMonth: string;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const paychecks = findPaychecks(
    records.filter((t) => t.plaid.date <= asOf),
    asOf,
    cats,
  );
  const takeHome = takeHomePerMonth(paychecks);
  const byMonth = incomeByMonth(records, chartMonths, cats, paychecks);
  const sources = incomeBySource(records, months, cats, paychecks);
  const biggest = Math.max(1, ...sources.map((s) => s.cents));
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const fallback = chartMonths.at(-1) ?? thisMonth;
  const month = picked !== null && chartMonths.includes(picked) ? picked : fallback;
  const selected = Math.max(0, chartMonths.indexOf(month));
  const m = byMonth[selected];
  const readout = m
    ? `${monthName(m.month)}${m.month.slice(0, 4) === thisMonth.slice(0, 4) ? '' : ` ${m.month.slice(0, 4)}`}${
        m.month === thisMonth ? ' so far' : ''
      } brought in ${money(m.cents)}${
        m.paycheckCents > 0
          ? `, ${money(m.paycheckCents)} of it from ${String(m.paydays)} ${m.paydays === 1 ? 'paycheck' : 'paychecks'}`
          : ''
      }.`
    : '';

  return (
    <Section id="income-heading" title="Income">
      {paychecks.length > 0 && (
        <p>
          Regular take-home is about{' '}
          <span className="tabular font-semibold">{money(takeHome)}</span> a month, with each
          paycheck spread over the year.
        </p>
      )}
      <p className="text-lead font-semibold" aria-live="polite">
        {readout}
      </p>
      <MonthlyChart
        points={byMonth.map((x) => ({ month: x.month, cents: x.cents }))}
        selected={selected}
        onSelect={(i) => {
          setPicked(chartMonths[i] ?? null);
        }}
        label="Income by month"
        valueLabel="Came in"
      />
      <p className="text-small text-ink-2">
        Tap or drag across the chart to read a month. Most months have 2 paydays for pay every 2
        weeks; 2 months a year have 3.
      </p>

      <h3 className="font-semibold">By source</h3>
      {sources.length === 0 ? (
        <p className="text-ink-2">No income recorded in this period.</p>
      ) : (
        <GroupedList label="Income by source">
          {sources.map((s) => (
            <li key={s.name} className="p-4">
              <div className="flex items-baseline justify-between gap-4">
                <p>
                  {s.name}
                  {s.paycheck && <span className="text-small text-ink-2"> (paycheck)</span>}
                </p>
                <p className="tabular">{money(s.cents)}</p>
              </div>
              <div className="mt-2 h-2 rounded-full bg-hairline" aria-hidden="true">
                <div
                  className="h-2 rounded-full bg-cobalt"
                  style={{ width: `${String(Math.max(0, (s.cents / biggest) * 100))}%` }}
                />
              </div>
            </li>
          ))}
        </GroupedList>
      )}

      <h3 className="font-semibold">Paychecks</h3>
      <p className="text-ink-2">
        Pay that repeats, found in the deposits: what lands in the bank, after taxes and anything
        taken out first, like a 401(k).
      </p>
      {paychecks.length === 0 ? (
        <p>
          No regular paychecks found yet. One shows up after 3 evenly spaced deposits from the same
          payer.
        </p>
      ) : (
        <GroupedList label="Paychecks">
          {paychecks.map((p) => (
            <PaycheckRow key={p.key} p={p} account={byId.get(p.accountId)} people={people} />
          ))}
        </GroupedList>
      )}
    </Section>
  );
}
