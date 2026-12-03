/**
 * Month's "Due soon": the cards whose payment is due in the next week (dueSoon.ts), from the due
 * days typed on Accounts, with what each owes now. This month only. When cards have no due day
 * yet, it says how many and points to Accounts, since Plaid doesn't send due dates.
 */
import { Link } from 'react-router';
import { GroupedList, Section } from '../../app/ui';
import type { People } from '../../lib/commonSchemas';
import { formatDay } from '../../lib/dates';
import { cardsDueSoon, DUE_SOON_DAYS } from '../../lib/dueSoon';
import { formatCents } from '../../lib/money';
import type { AccountRow } from '../../lib/dataSchemas';

const when = (daysAway: number) =>
  daysAway === 0 ? 'today' : daysAway === 1 ? 'tomorrow' : `in ${String(daysAway)} days`;

export function DueSoon({
  accounts,
  today,
  people,
}: {
  accounts: readonly AccountRow[];
  today: string;
  /** Names to say whose each card is (Combined, once both are set); null leaves it out. */
  people: People | null;
}) {
  const { due, withoutDueDay } = cardsDueSoon(accounts, today);
  const anyCards = accounts.some((a) => a.plaid.type === 'credit' && !a.closed);
  if (!anyCards) return null;
  const whose = (owner: AccountRow['user']['owner']) =>
    people && (owner === 'p1' || owner === 'p2') ? `${people[owner]}'s ` : '';
  return (
    <Section id="due-soon-heading" title="Due soon">
      {due.length === 0 ? (
        withoutDueDay === 0 && (
          <p className="text-ink-2">No card payments are due in the next {DUE_SOON_DAYS} days.</p>
        )
      ) : (
        <>
          <p className="text-small text-ink-2">
            Card payments due in the next {DUE_SOON_DAYS} days, with what each owes now. The
            statement balance to pay is usually a little less.
          </p>
          <GroupedList label="Card payments due soon">
            {due.map((d) => (
              <li key={d.id} className="flex items-baseline justify-between gap-4 p-4">
                <span>
                  <span className="block font-semibold">
                    {whose(d.owner)}
                    {d.name}
                  </span>
                  <span className="block text-small text-ink-2">
                    {d.mask ? `Ending ${d.mask}, due` : 'Due'} {formatDay(d.dueDate)},{' '}
                    {when(d.daysAway)}
                  </span>
                </span>
                <span className="tabular shrink-0">{formatCents(d.balanceCents)}</span>
              </li>
            ))}
          </GroupedList>
        </>
      )}
      {withoutDueDay > 0 && (
        <p className="text-small text-ink-2">
          {withoutDueDay === 1 ? 'One card has' : `${String(withoutDueDay)} cards have`} no due day
          yet, so {withoutDueDay === 1 ? "it isn't" : "they aren't"} listed here.{' '}
          <Link to="/accounts" className="font-semibold text-cobalt">
            Add due days on Accounts
          </Link>
        </p>
      )}
    </Section>
  );
}
