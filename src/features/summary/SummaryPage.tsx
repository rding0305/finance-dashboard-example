/**
 * /summary/YYYY-MM: the monthly summary as a US Letter page. On screen the page is scaled down to
 * fit (a phone shows the whole sheet); "Print or save as PDF" opens the browser's print dialog,
 * where print styles (src/styles/app.css) give a clean, light, letter-size page.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { yearlyFromMonthly, type KindBudget } from '../../lib/budget';
import { categoryIndex } from '../../lib/categories';
import { addMonths, formatDay, isMonth, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { formatCents } from '../../lib/money';
import { isDebt } from '../../lib/networth';
import { monthSummary } from '../../lib/summary';
import { useScopedData, useView } from '../../app/viewContext';
import { viewName } from '../../lib/people';
import { Button, Page, Problem } from '../../app/ui';

const LETTER_WIDTH_PX = 816; // 8.5in at 96 CSS px per inch
/** The month itself plus the 12 before it, so recurring and unusual charges have history. */
const withHistory = (month: string) =>
  Array.from({ length: 13 }, (_, i) => addMonths(month, i - 12));
const money = (cents: number) => formatCents(cents);
const whole = (cents: number) => formatCents(cents, { wholeDollars: true, sign: 'never' });

/** Scales its child (a letter-width sheet) down to the available width, keeping the layout. */
function FitToWidth({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 1, height: 0 });

  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !frame.current || !sheet.current) return;
    const measure = () => {
      const width = frame.current?.clientWidth ?? LETTER_WIDTH_PX;
      const scale = Math.min(1, width / LETTER_WIDTH_PX);
      setSize({ scale, height: (sheet.current?.offsetHeight ?? 0) * scale });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame.current);
    observer.observe(sheet.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={frame}
      className="letter-frame overflow-hidden"
      style={size.height ? { height: size.height } : undefined}
    >
      <div
        ref={sheet}
        className="letter-sheet origin-top-left bg-surface p-12 text-ink"
        style={{ width: LETTER_WIDTH_PX, transform: `scale(${String(size.scale)})` }}
      >
        {children}
      </div>
    </div>
  );
}

function Table({
  label,
  head,
  rows,
}: {
  label: string;
  head: string[];
  rows: (string | number)[][];
}) {
  return (
    <table aria-label={label} className="w-full border-collapse text-left">
      <thead>
        <tr className="border-b border-ink-2">
          {head.map((h, i) => (
            <th key={h} scope="col" className={`py-1 font-semibold ${i > 0 ? 'text-right' : ''}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r} className="border-b border-hairline">
            {row.map((cell, i) => (
              <td key={i} className={`py-1 ${i > 0 ? 'tabular text-right' : ''}`}>
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SummaryPage() {
  const { month = '' } = useParams();
  const { data, error, ensureMonths } = useScopedData();
  const { view, people } = useView();
  const whose = view === 'combined' ? '' : `${viewName(view, people)}'s `;
  const today = todayIn(new Date());
  const valid = isMonth(month) && month <= monthOf(today);

  useEffect(() => {
    if (valid) ensureMonths(withHistory(month));
  }, [ensureMonths, month, valid]);

  if (!valid) {
    return (
      <Page title="Monthly summary">
        <p>There&apos;s no summary for that month.</p>
        <Link to="/" className="font-semibold text-cobalt">
          Back to this month
        </Link>
      </Page>
    );
  }

  // Wait for the whole year: with only part of it, an ordinary charge could look like a first.
  const ready = data !== null && withHistory(month).every((m) => data.months.includes(m));
  const title = `${whose}${monthName(month)} ${month.slice(0, 4)} summary`;

  return (
    <Page title={title}>
      <div className="no-print flex flex-wrap items-center gap-3">
        <Button
          onClick={() => {
            window.print();
          }}
        >
          Print or save as PDF
        </Button>
        <Link to="/" className="min-h-11 content-center font-semibold text-cobalt">
          Back to Month
        </Link>
      </div>
      {error && <Problem>{error}</Problem>}
      {!ready ? (
        <p className="text-ink-2">Preparing the summary…</p>
      ) : (
        <SummarySheet month={month} today={today} person={whose ? viewName(view, people) : null} />
      )}
    </Page>
  );
}

/**
 * The budget by kind, as on Month from December 2026: flexible lines against their limits, bills
 * against what was expected, and each set-aside's count over the budget year.
 */
function KindSections({ kinds }: { kinds: KindBudget }) {
  const { flexible, bills, setAsides } = kinds;
  const finished = flexible.timing === 'past';
  const none = flexible.lines.length + bills.length + setAsides.length === 0;
  const difference = (cents: number) =>
    cents === 0 ? 'As expected' : cents > 0 ? `${money(cents)} more` : `${money(-cents)} less`;
  return (
    <>
      <section>
        <h3 className="mb-2 text-lead font-semibold">Flexible spending</h3>
        {none ? (
          <p>No budget amounts were set for this month.</p>
        ) : flexible.lines.length === 0 ? (
          <p>No flexible category had a limit.</p>
        ) : (
          <Table
            label="Flexible spending"
            head={['Category', 'Spent', 'Limit', 'Left']}
            rows={[
              ...flexible.lines.map((l) => [
                l.name,
                money(l.spentCents),
                money(l.limitCents),
                l.over ? `${money(-l.leftCents)} over` : money(l.leftCents),
              ]),
              [
                'All flexible lines',
                money(flexible.budgetedSpentCents),
                money(flexible.totalLimitCents),
                flexible.totalLeftCents < 0
                  ? `${money(-flexible.totalLeftCents)} over`
                  : money(flexible.totalLeftCents),
              ],
            ]}
          />
        )}
      </section>

      {bills.length > 0 && (
        <section>
          <h3 className="mb-2 text-lead font-semibold">Bills</h3>
          <Table
            label="Bills"
            head={
              finished
                ? ['Category', 'Paid', 'Expected', 'Against expected']
                : ['Category', 'Paid so far', 'Expected']
            }
            rows={bills.map((b) => [
              b.name,
              money(b.paidCents),
              money(b.expectedCents),
              ...(finished ? [difference(b.differenceCents)] : []),
            ])}
          />
        </section>
      )}

      {setAsides.length > 0 && (
        <section>
          <h3 className="mb-2 text-lead font-semibold">Set-asides</h3>
          <p className="mb-2">
            Counted over the budget year so far. A set-aside that has paid out more than was set
            aside shows the difference in the last column.
          </p>
          <Table
            label="Set-asides"
            head={['Category', 'A year', 'Set aside so far', 'Spent so far', 'In it now']}
            rows={setAsides.map((a) => [
              a.name,
              money(yearlyFromMonthly(a.monthlyCents)),
              money(a.addedCents),
              money(a.spentCents),
              a.insideCents >= 0
                ? money(a.insideCents)
                : `${money(-a.insideCents)} more than set aside`,
            ])}
          />
        </section>
      )}

      {flexible.unbudgetedCents !== 0 && (
        <p>
          Spending in categories with no amount set:{' '}
          <span className="tabular">{money(flexible.unbudgetedCents)}</span>.
        </p>
      )}
    </>
  );
}

/** `person`: whose summary (one person's view), or null for the household. */
function SummarySheet({
  month,
  today,
  person,
}: {
  month: string;
  today: string;
  person: string | null;
}) {
  const { data } = useScopedData();
  const { view } = useView();
  if (!data) return null;
  const cats = categoryIndex(data.categories);
  // One person's summary uses their own limits; Combined, everyone's added up.
  const limitsFor = (m: string) =>
    view === 'combined' ? (data.budgets[m] ?? {}) : (data.budgetsByOwner[m]?.[view] ?? {});
  const s = monthSummary({
    month,
    today,
    txns: data.transactions,
    // The year of history loaded for the summary covers the budget year, for the set-asides.
    limitsFor,
    categories: cats,
    accounts: data.accounts,
    unusualThresholdCents: data.unusualThresholdCents,
  });
  const net =
    s.netCents >= 0
      ? `leaving ${whole(s.netCents)}`
      : `which is ${whole(s.netCents)} more than came in`;
  const open = data.accounts.filter((a) => !a.closed && !a.user.hidden);

  return (
    <FitToWidth>
      <article
        aria-label={`${person ? `${person}'s ` : ''}${monthName(month)} ${month.slice(0, 4)} summary`}
        className="flex flex-col gap-8 text-body"
      >
        <header>
          <p className="text-small text-ink-2">{person ?? 'Household finance'}</p>
          <h2 className="text-display font-semibold">
            {monthName(month)} {month.slice(0, 4)}
          </h2>
          <p className="mt-2 text-lead">
            {person ?? 'You'} earned <span className="tabular">{whole(s.incomeCents)}</span> and
            spent <span className="tabular">{whole(s.spendingCents)}</span>
            {s.budget.timing === 'current' ? ' so far' : ''}, {net}. Transfers and loan payments
            aren&apos;t counted as either.
          </p>
        </header>

        {s.kinds ? (
          <KindSections kinds={s.kinds} />
        ) : (
          <section>
            <h3 className="mb-2 text-lead font-semibold">Budget</h3>
            {s.budget.lines.length === 0 ? (
              <p>No limits were set for this month.</p>
            ) : (
              <Table
                label="Budget"
                head={['Category', 'Spent', 'Limit', 'Left']}
                rows={[
                  ...s.budget.lines.map((l) => [
                    l.name,
                    money(l.spentCents),
                    money(l.limitCents),
                    l.over ? `${money(-l.leftCents)} over` : money(l.leftCents),
                  ]),
                  [
                    'Total with limits',
                    money(s.budget.budgetedSpentCents),
                    money(s.budget.totalLimitCents),
                    s.budget.totalLeftCents < 0
                      ? `${money(-s.budget.totalLeftCents)} over`
                      : money(s.budget.totalLeftCents),
                  ],
                  ['Spending without a limit', money(s.budget.unbudgetedCents), '', ''],
                ]}
              />
            )}
          </section>
        )}

        <section>
          <h3 className="mb-2 text-lead font-semibold">Top merchants</h3>
          {s.topMerchants.length === 0 ? (
            <p>No spending recorded.</p>
          ) : (
            <Table
              label="Top merchants"
              head={['Merchant', 'Charges', 'Spent']}
              rows={s.topMerchants.map((m) => [m.merchant, m.count, money(m.cents)])}
            />
          )}
        </section>

        <section>
          <h3 className="mb-2 text-lead font-semibold">Recurring charges</h3>
          {s.recurring.length === 0 ? (
            <p>None found.</p>
          ) : (
            <Table
              label="Recurring charges"
              head={['Merchant', 'How often', 'Usual', 'Per month']}
              rows={s.recurring.map((r) => [
                r.merchant,
                r.cadence.label,
                money(r.typicalCents),
                money(r.monthlyCents),
              ])}
            />
          )}
        </section>

        <section>
          <h3 className="mb-2 text-lead font-semibold">Unusual charges</h3>
          {s.unusual.length === 0 ? (
            <p>Nothing unusual.</p>
          ) : (
            <Table
              label="Unusual charges"
              head={['Merchant', 'Date', 'Why', 'Amount']}
              rows={s.unusual.map((u) => [
                u.merchant,
                formatDay(u.date),
                u.reason === 'large'
                  ? `${String(u.multiple ?? 0)}× the usual`
                  : 'First charge there',
                money(u.cents),
              ])}
            />
          )}
        </section>

        <section>
          <h3 className="mb-2 text-lead font-semibold">Balances</h3>
          <p className="mb-2">
            Net worth <span className="tabular">{money(s.worth.netCents)}</span>. Balances are as of
            today, not the end of the month.
          </p>
          <Table
            label="Balances"
            head={['Account', 'Balance']}
            rows={open.map((a) => [
              `${a.plaid.name}${a.plaid.mask ? ` ending ${a.plaid.mask}` : ''}`,
              a.plaid.currentCents === null
                ? 'Not reported'
                : `${money(a.plaid.currentCents)}${isDebt(a) ? ' owed' : ''}`,
            ])}
          />
        </section>

        <footer className="text-small text-ink-2">Prepared {formatDay(today)}.</footer>
      </article>
    </FitToWidth>
  );
}
