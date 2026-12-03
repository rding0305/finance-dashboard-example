/**
 * The Month tab: one month at a time, seen two ways, Budget and Transactions (subtabs). The month
 * lives in the address (`/?month=2026-10`, `/transactions?month=2026-10`), so switching subtabs
 * keeps it, the back button works, and both subtabs always show the same month. Both read the one
 * shared copy of the data and edit through the same sheet, so a change in either shows in both.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { NavLink, useSearchParams } from 'react-router';
import { rolloverMonths } from '../../lib/budget';
import { addMonths, isMonth, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { viewName } from '../../lib/people';
import { useAppData } from '../../app/dataContext';
import { NoOwnedAccounts } from '../../app/NoOwnedAccounts';
import { useView } from '../../app/viewContext';
import { ChevronLeftIcon, ChevronRightIcon } from '../../app/icons';
import { SyncStatus } from '../../app/SyncStatus';
import { Button, Page, Problem } from '../../app/ui';
import { NoBanksYet } from '../placeholder/NoBanksYet';
import { LogView } from '../log/LogView';
import { TransactionsView } from '../transactions/TransactionsPage';
import { BudgetView } from './MonthPage';
import { MonthPicker } from './MonthPicker';

export type MonthSubtab = 'budget' | 'transactions' | 'log';

const SUBTABS: { view: MonthSubtab; path: string; label: string }[] = [
  { view: 'budget', path: '/', label: 'Budget' },
  { view: 'transactions', path: '/transactions', label: 'Transactions' },
  { view: 'log', path: '/log', label: 'Log' },
];

export function MonthTab({ view: subtab }: { view: MonthSubtab }) {
  const { data, error, ensureMonths } = useAppData();
  const { view, people } = useView();
  const noneOwned =
    view !== 'combined' && data !== null && !data.accounts.some((a) => a.user.owner === view);
  const [params, setParams] = useSearchParams();
  const thisMonth = monthOf(todayIn(new Date()));
  const asked = params.get('month');
  const month = asked && isMonth(asked) && asked <= thisMonth ? asked : thisMonth;
  const [picking, setPicking] = useState(false);
  const pickerId = useId();
  const pickButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // The earlier months of the budget year too: their leftovers roll into this one.
    ensureMonths([...rolloverMonths(month), month]);
  }, [ensureMonths, month]);

  if (data?.banks.length === 0) return <NoBanksYet title={monthName(thisMonth)} />;

  const search = month === thisMonth ? '' : `?month=${month}`;
  const go = (next: string) => {
    setPicking(false);
    setParams(next === thisMonth ? {} : { month: next });
  };
  const prev = addMonths(month, -1);
  const next = addMonths(month, 1);
  const arrow = 'inline-flex size-11 items-center justify-center p-0';
  const nav = (
    <div className="flex items-center">
      <Button
        kind="quiet"
        className={arrow}
        aria-label={`Previous month, ${monthName(prev)}`}
        onClick={() => {
          go(prev);
        }}
      >
        <ChevronLeftIcon className="size-5" />
      </Button>
      <Button
        kind="quiet"
        className="px-2 text-small"
        aria-expanded={picking}
        aria-controls={pickerId}
        ref={pickButton}
        onClick={() => {
          setPicking(!picking);
        }}
      >
        Pick a month
      </Button>
      <Button
        kind="quiet"
        className={`${arrow} ${month < thisMonth ? '' : 'invisible'}`}
        aria-label={`Next month, ${monthName(next)}`}
        disabled={month >= thisMonth}
        onClick={() => {
          go(next);
        }}
      >
        <ChevronRightIcon className="size-5" />
      </Button>
    </div>
  );

  return (
    <Page
      title={
        monthName(month) +
        (month.slice(0, 4) === thisMonth.slice(0, 4) ? '' : ` ${month.slice(0, 4)}`)
      }
      actions={nav}
      status={<SyncStatus />}
    >
      <nav aria-label="Month views" className="-mt-4 flex gap-6 border-b border-hairline">
        {SUBTABS.map((t) => (
          <NavLink
            key={t.view}
            to={{ pathname: t.path, search }}
            end
            className={({ isActive }) =>
              [
                // Underlined text tabs, unlike the filled person switcher above: a different job.
                '-mb-px inline-flex min-h-11 items-center border-b-2',
                isActive
                  ? 'border-cobalt font-semibold text-cobalt'
                  : 'border-transparent text-ink-2',
              ].join(' ')
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      {error && <Problem>{error}</Problem>}
      {picking && (
        <MonthPicker
          id={pickerId}
          thisMonth={thisMonth}
          current={month}
          onPick={(m) => {
            go(m);
            pickButton.current?.focus();
          }}
          onClose={() => {
            setPicking(false);
            pickButton.current?.focus();
          }}
        />
      )}
      {noneOwned ? (
        <NoOwnedAccounts name={viewName(view, people)} />
      ) : subtab === 'budget' ? (
        <BudgetView month={month} />
      ) : subtab === 'transactions' ? (
        <TransactionsView month={month} />
      ) : (
        <LogView month={month} />
      )}
    </Page>
  );
}
