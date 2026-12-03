/**
 * The Month tab's Transactions subtab: the chosen month's transactions, with search and filters
 * (all in src/lib/txnFilter.ts), grouped by date. Tapping one opens the shared edit sheet
 * (useTxnEditor), the same one the budget lines use.
 */
import { useId, useMemo, useState } from 'react';
import { categoryIndex, categoryOf } from '../../lib/categories';
import { formatDay, monthOf } from '../../lib/dates';
import { formatCents } from '../../lib/money';
import { filterTxns, groupByDate, type TxnFilter } from '../../lib/txnFilter';
import { useScopedData } from '../../app/viewContext';
import { useTxnEditor } from './useTxnEditor';

const dayLabel = formatDay;

export function TransactionsView({ month }: { month: string }) {
  const { data, reload } = useScopedData();
  const [filter, setFilter] = useState<TxnFilter>({});
  const editor = useTxnEditor(data, reload);
  const ids = { search: useId(), account: useId(), category: useId(), uncategorized: useId() };

  const loaded = data?.months.includes(month) ?? false;
  const rows = useMemo(
    () =>
      data && loaded
        ? filterTxns(
            data.transactions.filter((t) => monthOf(t.data.plaid.date) === month),
            filter,
          )
        : [],
    [data, loaded, month, filter],
  );
  const groups = useMemo(() => groupByDate(rows), [rows]);

  const activeFilters = [filter.accountId, filter.category, filter.uncategorizedOnly].filter(
    Boolean,
  ).length;

  const cats = categoryIndex(data?.categories ?? []);
  const accounts = new Map((data?.accounts ?? []).map((a) => [a.id, a]));
  const field =
    'mt-1 block min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

  return (
    <>
      <div className="flex flex-col gap-3">
        <div>
          <label htmlFor={ids.search} className="font-semibold">
            Search
          </label>
          <input
            id={ids.search}
            type="search"
            className={field}
            placeholder="Description, merchant or notes"
            value={filter.search ?? ''}
            onChange={(e) => {
              setFilter({ ...filter, search: e.target.value });
            }}
          />
        </div>
        <details className="group" open={activeFilters > 0 || undefined}>
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold text-cobalt">
            Filters{activeFilters > 0 && ` (${String(activeFilters)} on)`}
          </summary>
          <div className="mt-2 flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={ids.account} className="font-semibold">
                  Account
                </label>
                <select
                  id={ids.account}
                  className={field}
                  value={filter.accountId ?? ''}
                  onChange={(e) => {
                    setFilter({ ...filter, accountId: e.target.value || undefined });
                  }}
                >
                  <option value="">All accounts</option>
                  {(data?.accounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.plaid.name}
                      {a.plaid.mask ? ` ending ${a.plaid.mask}` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={ids.category} className="font-semibold">
                  Category
                </label>
                <select
                  id={ids.category}
                  className={field}
                  value={filter.category ?? ''}
                  onChange={(e) => {
                    setFilter({ ...filter, category: e.target.value || undefined });
                  }}
                >
                  <option value="">All categories</option>
                  {(data?.categories ?? []).map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <label
              htmlFor={ids.uncategorized}
              className="flex min-h-11 items-center gap-3 self-start"
            >
              <input
                id={ids.uncategorized}
                type="checkbox"
                className="size-5 accent-cobalt"
                checked={filter.uncategorizedOnly ?? false}
                onChange={(e) => {
                  setFilter({ ...filter, uncategorizedOnly: e.target.checked || undefined });
                }}
              />
              Only uncategorized
            </label>
          </div>
        </details>
      </div>

      <div>
        <p className="text-ink-2" aria-live="polite">
          {loaded
            ? `${String(rows.length)} transaction${rows.length === 1 ? '' : 's'}`
            : 'Loading transactions…'}
        </p>
        {groups.map((g) => (
          <section key={g.date} aria-label={dayLabel(g.date)} className="mt-4">
            <h2 className="sticky top-0 z-[1] bg-mist py-1 text-small font-semibold text-ink-2">
              {dayLabel(g.date)}
            </h2>
            <ul className="divide-y divide-hairline rounded-xl bg-surface">
              {g.rows.map((row) => {
                const { plaid, user } = row.data;
                const name = plaid.merchant ?? plaid.name;
                const account = accounts.get(plaid.accountId);
                const detail = [
                  user.split ? 'Split' : cats.get(categoryOf(row.data)).name,
                  plaid.pending ? 'Pending' : null,
                  account ? account.plaid.name : null,
                  user.notes ? 'Has a note' : null,
                ]
                  .filter(Boolean)
                  .join(', ');
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-start justify-between gap-4 p-4 text-left"
                      onClick={(e) => {
                        editor.open(row, e.currentTarget);
                      }}
                    >
                      <span className="flex flex-col">
                        <span className="font-semibold">{name}</span>
                        <span className="text-small text-ink-2">{detail}</span>
                      </span>
                      <span className={`tabular shrink-0 ${plaid.cents > 0 ? 'text-pine' : ''}`}>
                        {formatCents(plaid.cents, { sign: plaid.cents > 0 ? 'always' : 'auto' })}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {editor.sheet}
    </>
  );
}
