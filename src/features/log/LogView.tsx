/**
 * The Month tab's Log subtab: one timeline for the chosen month, newest first. It holds your Log
 * entries, every transaction you've written a note on (tap one for the shared edit sheet, the same
 * as Budget and Transactions use), and plans added that month. Each entry has Compare: spending,
 * income and what was left over per week, in the weeks before it against the weeks from it on.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { categoryIndex } from '../../lib/categories';
import type { People } from '../../lib/commonSchemas';
import {
  COMPARE_WEEKS,
  compareAround,
  monthsToCompare,
  type CompareWeeks,
} from '../../lib/compare';
import { formatDay, monthOf, todayIn } from '../../lib/dates';
import { LOG_TYPES, type LogRecord } from '../../lib/log';
import { formatCents } from '../../lib/money';
import { GOAL_KINDS } from '../../lib/plans';
import type { TxnRow } from '../../lib/txnFilter';
import { useAppData } from '../../app/dataContext';
import { useScopedData, useView } from '../../app/viewContext';
import { Button } from '../../app/ui';
import { useTxnEditor } from '../transactions/useTxnEditor';
import { LogForm } from './LogForm';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });

type Item =
  | { kind: 'log'; date: string; id: string; entry: LogRecord }
  | { kind: 'txn'; date: string; id: string; row: TxnRow }
  | { kind: 'plan'; date: string; id: string; text: string };

function whose(owner: LogRecord['owner'], people: People | null): string | null {
  if (!owner || owner === 'joint') return null;
  return people ? people[owner] : null;
}

function ComparePanel({ date }: { date: string }) {
  const { data, ensureMonths } = useScopedData();
  const [weeks, setWeeks] = useState<CompareWeeks>(4);
  const today = todayIn(new Date());
  const needed = monthsToCompare(date, today);
  const key = needed.join(',');
  useEffect(() => {
    ensureMonths(key.split(','));
  }, [ensureMonths, key]);
  const ready = data !== null && needed.every((m) => data.months.includes(m));

  let body;
  if (!ready) {
    body = <p className="text-ink-2">Loading the weeks around it…</p>;
  } else {
    const c = compareAround({
      txns: data.transactions.map((t) => t.data),
      date,
      weeks,
      categories: categoryIndex(data.categories),
      today,
    });
    const rows: [string, (s: typeof c.before) => number][] = [
      ['Spent', (s) => s.perWeek?.spentCents ?? 0],
      ['Came in', (s) => s.perWeek?.incomeCents ?? 0],
      ['Left over', (s) => s.perWeek?.leftOverCents ?? 0],
    ];
    body = (
      <>
        <table className="w-full text-left">
          <caption className="sr-only">
            Per week, {weeks} weeks before {formatDay(date)} and from it on
          </caption>
          <thead>
            <tr className="text-small text-ink-2">
              <th scope="col" className="py-1 font-normal">
                Per week
              </th>
              <th scope="col" className="py-1 text-right font-normal">
                Before
              </th>
              <th scope="col" className="py-1 text-right font-normal">
                After
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label} className="border-t border-hairline">
                <th scope="row" className="py-2 font-semibold">
                  {label}
                </th>
                <td className="tabular py-2 text-right">{money(value(c.before))}</td>
                <td className="tabular py-2 text-right">
                  {c.after.perWeek ? money(value(c.after)) : 'Not yet'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {c.afterShortByDays > 0 && c.after.days > 0 && (
          <p className="text-small text-ink-2">
            The after side has {c.after.days} {c.after.days === 1 ? 'day' : 'days'} so far, not{' '}
            {weeks * 7}; it fills in as time passes.
          </p>
        )}
        <p className="text-small text-ink-2">
          Transfers and card or loan payments count as neither.
        </p>
      </>
    );
  }

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-lg bg-mist p-3">
      <div role="group" aria-label="Weeks to compare" className="flex gap-2">
        {COMPARE_WEEKS.map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={weeks === w}
            className={[
              'min-h-11 rounded-full px-3 text-small',
              weeks === w ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
            ].join(' ')}
            onClick={() => {
              setWeeks(w);
            }}
          >
            {w} weeks
          </button>
        ))}
      </div>
      {body}
    </div>
  );
}

export function LogView({ month }: { month: string }) {
  const { data, reload } = useAppData();
  const scoped = useScopedData();
  const { people } = useView();
  const editor = useTxnEditor(data, reload);
  const today = todayIn(new Date());
  const [editing, setEditing] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);

  if (!data || !scoped.data?.months.includes(month)) {
    return <p className="text-ink-2">Loading the log…</p>;
  }

  const items: Item[] = [
    ...data.log
      // Household notes are always true, not events: they're on Plans.
      .filter((l) => l.data.type !== 'household' && monthOf(l.data.date) === month)
      .map((l): Item => ({ kind: 'log', date: l.data.date, id: l.id, entry: l.data })),
    ...scoped.data.transactions
      .filter((t) => t.data.user.notes && monthOf(t.data.plaid.date) === month)
      .map((t): Item => ({ kind: 'txn', date: t.data.plaid.date, id: t.id, row: t })),
    ...data.plans
      // The day it was added where the household is, not in UTC (an evening plan is that day's).
      .map((p) => ({ p, day: todayIn(new Date(p.data.createdAt)) }))
      .filter(({ day }) => monthOf(day) === month)
      .map(({ p, day }): Item => ({
        kind: 'plan',
        date: day,
        id: p.id,
        text:
          p.data.type === 'goal'
            ? `Plan added: ${p.data.name} (${GOAL_KINDS[p.data.kind].toLowerCase()} goal)`
            : p.data.type === 'promo'
              ? `Plan added: ${p.data.name} (0% APR promotion)`
              : p.data.type === 'income'
                ? `Plan added: ${p.data.name} (expected income)`
                : `Plan added: ${p.data.name} (expected cost)`,
      })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind));

  const byDate = new Map<string, Item[]>();
  for (const item of items) byDate.set(item.date, [...(byDate.get(item.date) ?? []), item]);
  const defaultDate = monthOf(today) === month ? today : `${month}-01`;
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) reload();
  };

  return (
    <>
      <p className="text-ink-2">
        What happened this month, in your words: it explains the numbers later, to you and to the
        reports. Notes on transactions show here too.
      </p>
      {editing === 'new' ? (
        <LogForm existing={null} defaultDate={defaultDate} people={people} onDone={done} />
      ) : (
        <Button
          kind="quiet"
          className="self-start"
          onClick={() => {
            setEditing('new');
          }}
        >
          Add to the log
        </Button>
      )}

      {items.length === 0 ? (
        <p>Nothing logged this month yet.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {[...byDate].map(([date, list]) => (
            <section key={date} aria-label={formatDay(date)}>
              <h2 className="py-1 text-small font-semibold text-ink-2">{formatDay(date)}</h2>
              <ul className="divide-y divide-hairline rounded-xl bg-surface">
                {list.map((item) => {
                  if (item.kind === 'txn') {
                    const { plaid, user } = item.row.data;
                    return (
                      <li key={`txn-${item.id}`}>
                        <button
                          type="button"
                          className="flex min-h-11 w-full flex-col gap-1 p-4 text-left"
                          onClick={(e) => {
                            editor.open(item.row, e.currentTarget);
                          }}
                        >
                          <span className="flex w-full items-baseline justify-between gap-4">
                            <span className="font-semibold">
                              Note on {plaid.merchant ?? plaid.name}
                            </span>
                            <span className="tabular shrink-0">{formatCents(plaid.cents)}</span>
                          </span>
                          <span className="break-words">{user.notes}</span>
                        </button>
                      </li>
                    );
                  }
                  if (item.kind === 'plan') {
                    return (
                      <li key={`plan-${item.id}`} className="p-4">
                        <Link to="/plans" className="font-semibold text-cobalt">
                          {item.text}
                        </Link>
                      </li>
                    );
                  }
                  const e = item.entry;
                  if (editing === item.id) {
                    return (
                      <li key={item.id} className="p-2">
                        <LogForm
                          existing={{ id: item.id, data: e }}
                          defaultDate={defaultDate}
                          people={people}
                          onDone={done}
                        />
                      </li>
                    );
                  }
                  const meta = [whose(e.owner, people)].filter(Boolean).join('. ');
                  return (
                    <li key={item.id} className="flex flex-col gap-1 p-4">
                      <p className="flex items-baseline justify-between gap-4">
                        <span className="font-semibold">{LOG_TYPES[e.type]}</span>
                        {e.amountCents !== undefined && (
                          <span className="tabular shrink-0">
                            {money(e.amountCents)}
                            {e.type === 'income' && ' a year'}
                          </span>
                        )}
                      </p>
                      <p className="break-words">{e.text}</p>
                      {meta && <p className="text-small text-ink-2">{meta}.</p>}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          kind="subtle"
                          aria-expanded={comparing === item.id}
                          onClick={() => {
                            setComparing(comparing === item.id ? null : item.id);
                          }}
                        >
                          Compare
                        </Button>
                        <Button
                          kind="subtle"
                          onClick={() => {
                            setEditing(item.id);
                          }}
                        >
                          Edit
                        </Button>
                      </div>
                      {comparing === item.id && <ComparePanel date={e.date} />}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
      {editor.sheet}
    </>
  );
}
