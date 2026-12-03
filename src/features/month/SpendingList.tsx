/**
 * A budget line that opens into the transactions behind it. The whole line is one button
 * (aria-expanded); open, it lists every part of the month's spending in that category, newest
 * first, ending with what they add up to: the same figure the line shows, because both come from
 * spendingParts in src/lib/budget.ts. Tapping a transaction opens the shared edit sheet, where its
 * note and category are changed for every screen at once.
 */
import { useId, useState, type ReactNode } from 'react';
import { formatDay } from '../../lib/dates';
import { formatCents } from '../../lib/money';
import type { TxnRow } from '../../lib/txnFilter';
import { ChevronRightIcon } from '../../app/icons';

export interface SpendingPart {
  row: TxnRow;
  /** What this part adds to the category (positive = spent; a refund is negative). */
  spentCents: number;
  /** Part of a split transaction (its amount is the part, not the whole charge). */
  split: boolean;
}

const shortDay = (date: string) => formatDay(date).split(', ')[1] ?? date;

export function ExpandableLine({
  name,
  summary,
  parts,
  totalCents,
  onOpen,
}: {
  /** The category's name, for the list's label. */
  name: string;
  /** The line as it shows when closed (amounts, bar, what's left). */
  summary: ReactNode;
  parts: readonly SpendingPart[];
  totalCents: number;
  onOpen: (row: TxnRow, from: HTMLElement) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const sorted = [...parts].sort(
    (a, b) =>
      b.row.data.plaid.date.localeCompare(a.row.data.plaid.date) ||
      a.row.id.localeCompare(b.row.id),
  );
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        className="flex w-full items-start gap-2 p-4 text-left"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="min-w-0 flex-1">{summary}</span>
        <ChevronRightIcon
          className={`mt-1 size-4 shrink-0 text-ink-2 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div id={listId} className="border-t border-hairline px-4 pb-4">
          {sorted.length === 0 ? (
            <p className="pt-3 text-ink-2">No transactions in {name} this month.</p>
          ) : (
            <ul aria-label={`${name} transactions`} className="divide-y divide-hairline">
              {sorted.map((part, i) => {
                const { plaid, user } = part.row.data;
                return (
                  <li key={`${part.row.id}-${String(i)}`}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-start justify-between gap-4 py-3 text-left"
                      onClick={(e) => {
                        onOpen(part.row, e.currentTarget);
                      }}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="font-semibold">{plaid.merchant ?? plaid.name}</span>
                        <span className="text-small text-ink-2">
                          {[
                            shortDay(plaid.date),
                            part.split ? 'part of a split' : null,
                            plaid.pending ? 'pending' : null,
                          ]
                            .filter(Boolean)
                            .join(', ')}
                        </span>
                        {user.notes && (
                          <span className="text-small break-words text-ink">
                            Note: {user.notes}
                          </span>
                        )}
                      </span>
                      <span
                        className={`tabular shrink-0 ${part.spentCents < 0 ? 'text-pine' : ''}`}
                      >
                        {part.spentCents < 0
                          ? `${formatCents(-part.spentCents)} back`
                          : formatCents(part.spentCents)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="pt-2 text-small text-ink-2">
            These add up to <span className="tabular">{formatCents(totalCents)}</span>. Tap one to
            add a note or change its category.
          </p>
        </div>
      )}
    </li>
  );
}
