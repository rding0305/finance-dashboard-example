/**
 * Insights for a period (this month, the last 3, 6 or 12 months, or any run of up to 13 months):
 * what was spent and earned as a sentence and three figures, spending by month (tap or drag to
 * read a month), income (regular take-home, by month, by source, and paychecks), by category over
 * the period, recurring charges and unusual charges in the period,
 * and a CSV of the period's transactions. Follows the person switcher. All numbers come from
 * src/lib/periods.ts and insights.ts.
 */
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { categoryIndex } from '../../lib/categories';
import { transactionsCsv } from '../../lib/csv';
import { addMonths, daysInMonth, formatDay, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { findRecurring, findUnusual, spendingByMonth } from '../../lib/insights';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { netWorth } from '../../lib/networth';
import { viewName } from '../../lib/people';
import {
  checkCustom,
  monthsBetween,
  periodPhrase,
  periodTotals,
  pickableMonths,
  presetRange,
  type MonthRange,
  type PeriodKind,
} from '../../lib/periods';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { saveBlob } from '../../app/download';
import { useScopedData, useView } from '../../app/viewContext';
import { SyncStatus } from '../../app/SyncStatus';
import { Button, GroupedList, Page, Problem, Section } from '../../app/ui';
import { NoOwnedAccounts } from '../../app/NoOwnedAccounts';
import { NoBanksYet } from '../placeholder/NoBanksYet';
import { IncomeSection } from './IncomeSection';
import { MonthlyChart } from './MonthlyChart';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });
const shortDay = (date: string) => formatDay(date).split(', ')[1] ?? date;
const monthLabel = (month: string) => `${monthName(month)} ${month.slice(0, 4)}`;

const PRESETS: { kind: PeriodKind; label: string }[] = [
  { kind: 'month', label: 'This month' },
  { kind: '3', label: '3 months' },
  { kind: '6', label: '6 months' },
  { kind: '12', label: '12 months' },
  { kind: 'custom', label: 'Custom' },
];

/** Pick any run of months: two lists of the last 24 months, applied together. */
function CustomRange({
  thisMonth,
  value,
  onApply,
}: {
  thisMonth: string;
  value: MonthRange;
  onApply: (range: MonthRange) => void;
}) {
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const [problem, setProblem] = useState<string | null>(null);
  const ids = { from: useId(), to: useId() };
  const options = pickableMonths(thisMonth).map((m) => (
    <option key={m} value={m}>
      {monthLabel(m)}
    </option>
  ));
  const select = (id: string, label: string, v: string, set: (m: string) => void) => (
    <label htmlFor={id} className="flex flex-col gap-1">
      {label}
      <select
        id={id}
        className="min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
        value={v}
        onChange={(e) => {
          set(e.target.value);
        }}
      >
        {options}
      </select>
    </label>
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        {select(ids.from, 'From', from, setFrom)}
        {select(ids.to, 'To', to, setTo)}
        <Button
          kind="quiet"
          className="px-4"
          onClick={() => {
            const issue = checkCustom(from, to, thisMonth);
            setProblem(issue);
            if (!issue) onApply({ from, to });
          }}
        >
          Show these months
        </Button>
      </div>
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

function ThresholdSetting({ cents }: { cents: number }) {
  const { reload } = useAppData();
  const [text, setText] = useState(String(cents / 100));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const id = useId();

  async function save() {
    const value = parseDollarsInput(text);
    if (value === null || value < 100) {
      setMessage({ ok: false, text: 'Enter a whole amount of at least $1, like 200.' });
      return;
    }
    try {
      await api('/api/edit/settings', { body: { unusualThresholdCents: value } });
      setMessage({ ok: true, text: 'Saved.' });
      reload();
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof ApiError ? e.message : 'Saving failed. Try again.',
      });
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor={id} className="flex flex-col">
          <span>Flag a first charge at a new merchant from</span>
          <span className="mt-1 flex items-center gap-1">
            <span aria-hidden="true">$</span>
            <input
              id={id}
              inputMode="decimal"
              className="tabular min-h-11 w-28 rounded-lg border border-ink-2 bg-surface px-3 text-right text-ink"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
              }}
            />
          </span>
        </label>
        <Button kind="quiet" onClick={() => void save()}>
          Save
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {message &&
          (message.ok ? (
            <p className="text-pine">{message.text}</p>
          ) : (
            <Problem>{message.text}</Problem>
          ))}
      </div>
    </div>
  );
}

export function InsightsPage() {
  const { data, error, ensureMonths } = useScopedData();
  const { view, people } = useView();
  const today = todayIn(new Date());
  const thisMonth = monthOf(today);
  const [kind, setKind] = useState<PeriodKind>('6');
  const [custom, setCustom] = useState<MonthRange>(() => presetRange('3', thisMonth));
  const [picked, setPicked] = useState<string | null>(null);

  const range = kind === 'custom' ? custom : presetRange(kind, thisMonth);
  const months = monthsBetween(range.from, range.to);
  // A single month is read against the 5 before it, so the chart still has something to compare.
  const chartMonths =
    months.length >= 3 ? months : monthsBetween(addMonths(range.to, -5), range.to);
  // Load a full 13 months ending with the period, so recurring and unusual charges have the year
  // before it to compare with (the period itself is at most 13 months, so it's always inside).
  const loadKey = monthsBetween(addMonths(range.to, -12), range.to).join(',');

  useEffect(() => {
    ensureMonths(loadKey.split(','));
  }, [ensureMonths, loadKey]);

  if (data?.banks.length === 0) return <NoBanksYet title="Insights" />;
  if (view !== 'combined' && data?.accounts.length === 0) {
    return (
      <Page title="Insights" status={<SyncStatus />}>
        <NoOwnedAccounts name={viewName(view, people)} />
      </Page>
    );
  }

  const ready = data !== null && loadKey.split(',').every((m) => data.months.includes(m));
  const cats = categoryIndex(data?.categories ?? []);
  const txns = data?.transactions ?? [];
  const records = txns.map((t) => t.data);
  const totals = ready ? periodTotals(records, months, cats) : null;
  const points = ready ? spendingByMonth(records, chartMonths, cats) : [];
  const selectedMonth = picked !== null && chartMonths.includes(picked) ? picked : range.to;
  const selected = Math.max(0, chartMonths.indexOf(selectedMonth));
  const point = points[selected];
  const maxCategory = totals?.byCategory[0]?.[1] ?? 1;
  const end = `${range.to}-${String(daysInMonth(range.to)).padStart(2, '0')}`;
  // Recurring as of the period's end (today, for a period ending this month).
  const asOf = end < today ? end : today;
  const recurring = ready
    ? findRecurring(
        records.filter((t) => t.plaid.date <= asOf),
        asOf,
      )
    : [];
  const recurringMonthly = recurring.reduce((s, r) => s + r.monthlyCents, 0);
  const unusual = ready
    ? findUnusual(
        txns.filter((t) => t.data.plaid.date <= end),
        { since: `${range.from}-01`, thresholdCents: data.unusualThresholdCents, categories: cats },
      )
    : [];
  const phrase = periodPhrase(range, thisMonth);

  function downloadCsv() {
    if (!data) return;
    const csv = transactionsCsv({
      txns: data.transactions,
      accounts: data.accounts,
      categories: cats,
      people,
      months,
    });
    const who =
      view === 'combined'
        ? ''
        : `${viewName(view, people)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')}-`;
    saveBlob(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `household-finance-${who}${range.from}-to-${range.to}.csv`,
    );
  }

  return (
    <Page title="Insights" status={<SyncStatus />}>
      {error && <Problem>{error}</Problem>}
      {data && (
        <p>
          Net worth{' '}
          <span className="tabular font-semibold">{money(netWorth(data.accounts).netCents)}</span>.{' '}
          <Link
            to="/accounts"
            className="font-semibold text-cobalt underline-offset-4 hover:underline"
          >
            See accounts and balances
          </Link>
        </p>
      )}

      <div className="flex flex-col gap-3">
        <div role="group" aria-label="Period" className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.kind}
              type="button"
              aria-pressed={kind === p.kind}
              className={[
                'min-h-11 rounded-full px-4 text-small',
                kind === p.kind ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
              ].join(' ')}
              onClick={() => {
                setKind(p.kind);
                setPicked(null);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        {kind === 'custom' && (
          <CustomRange
            thisMonth={thisMonth}
            value={custom}
            onApply={(r) => {
              setCustom(r);
              setPicked(null);
            }}
          />
        )}
        <Button kind="quiet" className="self-start" disabled={!ready} onClick={downloadCsv}>
          Download CSV
        </Button>
      </div>

      {!ready || !totals ? (
        <p className="text-ink-2">Loading {phrase.replace(/^(in|over|from) /, '')}…</p>
      ) : (
        <>
          <div className="flex flex-col gap-4">
            <p className="text-display font-semibold text-balance">
              {money(totals.spendingCents)} spent {phrase}
              {months.length > 1 && `, about ${money(totals.perMonthCents)} a month`}.
            </p>
            <dl className="grid grid-cols-3 gap-4">
              {[
                ['Came in', money(totals.incomeCents)],
                ['Spent', money(totals.spendingCents)],
                [
                  totals.netCents >= 0 ? 'Left over' : 'Spent beyond income',
                  money(Math.abs(totals.netCents)),
                ],
              ].map(([label, value]) => (
                <div key={label} className="flex flex-col">
                  <dt className="text-small text-ink-2">{label}</dt>
                  <dd className="tabular text-title font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-small text-ink-2">
              Transfers between your accounts and card or loan payments count as neither.
            </p>
          </div>

          <Section id="months-heading" title="Spending by month">
            <p className="text-lead font-semibold" aria-live="polite">
              {point
                ? `${money(point.cents)} in ${monthName(point.month)}${point.month.slice(0, 4) === thisMonth.slice(0, 4) ? '' : ` ${point.month.slice(0, 4)}`}${point.month === thisMonth ? ' so far' : ''}.`
                : ''}
            </p>
            <MonthlyChart
              points={points}
              selected={selected}
              onSelect={(i) => {
                setPicked(chartMonths[i] ?? null);
              }}
            />
            <p className="text-small text-ink-2">
              Tap or drag across the chart to read a month.
              {months.length < 3 && ' The months before are shown for comparison.'}
            </p>
          </Section>

          <IncomeSection
            records={records}
            accounts={data.accounts}
            people={people}
            months={months}
            chartMonths={chartMonths}
            cats={cats}
            asOf={asOf}
            thisMonth={thisMonth}
          />

          <Section id="categories-heading" title="By category">
            {totals.byCategory.length === 0 ? (
              <p className="text-ink-2">No spending recorded {phrase}.</p>
            ) : (
              <GroupedList label="Spending by category">
                {totals.byCategory.map(([key, cents]) => (
                  <li key={key} className="p-4">
                    <div className="flex items-baseline justify-between gap-4">
                      <p>{cats.get(key).name}</p>
                      <p className="tabular">{money(cents)}</p>
                    </div>
                    <div className="mt-2 h-2 rounded-full bg-hairline" aria-hidden="true">
                      <div
                        className="h-2 rounded-full bg-cobalt"
                        style={{ width: `${String((cents / maxCategory) * 100)}%` }}
                      />
                    </div>
                  </li>
                ))}
              </GroupedList>
            )}
          </Section>

          <Section id="recurring-heading" title="Recurring charges">
            {recurring.length === 0 ? (
              <p className="text-ink-2">
                No recurring charges found yet. They show up after the same charge appears three
                times on a regular schedule.
              </p>
            ) : (
              <>
                <p>
                  These cost about{' '}
                  <span className="tabular font-semibold">{money(recurringMonthly)}</span> a month.
                </p>
                <GroupedList label="Recurring charges">
                  {recurring.map((r) => (
                    <li key={r.key} className="flex items-baseline justify-between gap-4 p-4">
                      <span className="flex flex-col">
                        <span className="font-semibold">{r.merchant}</span>
                        <span className="text-small text-ink-2">
                          {r.cadence.label}. Next around {shortDay(r.nextDate)}.
                        </span>
                      </span>
                      <span className="tabular shrink-0">{formatCents(r.typicalCents)}</span>
                    </li>
                  ))}
                </GroupedList>
              </>
            )}
          </Section>

          <Section id="unusual-heading" title="Unusual charges">
            <p className="text-ink-2">In this period.</p>
            {unusual.length === 0 ? (
              <p>Nothing unusual.</p>
            ) : (
              <GroupedList label="Unusual charges">
                {unusual.map((u) => (
                  <li key={u.id} className="flex items-baseline justify-between gap-4 p-4">
                    <span className="flex flex-col">
                      <span className="font-semibold">{u.merchant}</span>
                      <span className="text-small text-mulberry">
                        {u.reason === 'large'
                          ? `${String(u.multiple ?? 0)}× the usual ${formatCents(u.usualCents ?? 0)}`
                          : 'First charge at this merchant'}
                        , {shortDay(u.date)}
                      </span>
                    </span>
                    <span className="tabular shrink-0">{formatCents(u.cents)}</span>
                  </li>
                ))}
              </GroupedList>
            )}
            <ThresholdSetting cents={data.unusualThresholdCents} />
          </Section>
        </>
      )}
    </Page>
  );
}
