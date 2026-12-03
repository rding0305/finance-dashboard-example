/**
 * Cards coming due: each open card's next due date, from the day of the month typed on Accounts
 * (or in a card added by hand), and the ones due within the next week. Plaid doesn't send due dates
 * without its paid Liabilities product, so a card with no typed day can't be listed; the count of
 * those that owe something comes back too, so the screen can say so. Pure.
 */
import { addMonths, daysInMonth, monthOf } from './dates.js';
import type { AccountRecord } from './plaidSchemas.js';

/** "Due soon" looks this many days ahead, today included. */
export const DUE_SOON_DAYS = 7;

type Card = Pick<AccountRecord, 'plaid' | 'user' | 'closed' | 'manual'> & { id: string };

export const isOpenCard = (a: Card) => !a.closed && a.plaid.type === 'credit';

/** The day a card's payment is due each month: typed on Accounts, or in a hand-added card. */
export const dueDayOf = (a: Card): number | null => a.user.dueDay ?? a.manual?.dueDay ?? null;

/** The next date a day of the month falls on, today included; past a month's end, its last day. */
export function nextDueDate(dueDay: number, today: string): string {
  const on = (month: string) =>
    `${month}-${String(Math.min(dueDay, daysInMonth(month))).padStart(2, '0')}`;
  const thisMonth = on(monthOf(today));
  return thisMonth >= today ? thisMonth : on(addMonths(monthOf(today), 1));
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface DueCard {
  id: string;
  name: string;
  mask: string | null;
  owner: AccountRecord['user']['owner'];
  dueDate: string;
  /** 0 is today. */
  daysAway: number;
  /** What's owed now: the statement balance is usually a little less. */
  balanceCents: number;
}

export function cardsDueSoon(
  accounts: readonly Card[],
  today: string,
  days = DUE_SOON_DAYS,
): { due: DueCard[]; withoutDueDay: number } {
  const cards = accounts.filter(isOpenCard);
  const due = cards
    .flatMap((a): DueCard[] => {
      const day = dueDayOf(a);
      const owed = a.plaid.currentCents ?? 0;
      if (day === null || owed <= 0) return [];
      const dueDate = nextDueDate(day, today);
      const daysAway = daysBetween(today, dueDate);
      if (daysAway >= days) return [];
      return [
        {
          id: a.id,
          name: a.plaid.name,
          mask: a.plaid.mask,
          owner: a.user.owner,
          dueDate,
          daysAway,
          balanceCents: owed,
        },
      ];
    })
    .sort((x, y) => x.dueDate.localeCompare(y.dueDate) || x.name.localeCompare(y.name));
  // Only cards that owe something: a paid-off card would never be listed anyway.
  const owing = cards.filter((a) => (a.plaid.currentCents ?? 0) > 0);
  return { due, withoutDueDay: owing.filter((a) => dueDayOf(a) === null).length };
}
