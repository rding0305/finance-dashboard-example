import { describe, expect, it } from 'vitest';
import { cardsDueSoon, nextDueDate } from './dueSoon.js';

const card = (
  id: string,
  owed: number,
  extra: { dueDay?: number; manualDueDay?: number; closed?: boolean; type?: string } = {},
) => ({
  id,
  plaid: {
    name: `Card ${id}`,
    officialName: null,
    mask: '1234',
    type: extra.type ?? 'credit',
    subtype: 'credit card',
    currentCents: owed,
    availableCents: null,
    limitCents: null,
    currency: 'USD',
  },
  user: { hidden: false, owner: 'p2' as const, ...(extra.dueDay ? { dueDay: extra.dueDay } : {}) },
  closed: extra.closed ?? false,
  ...(extra.manualDueDay
    ? { manual: { updatedAt: '2026-11-01T00:00:00.000Z', dueDay: extra.manualDueDay } }
    : {}),
});

describe('nextDueDate', () => {
  it('is this month while the day is still ahead (today included), else next month', () => {
    expect(nextDueDate(28, '2026-11-26')).toBe('2026-11-28');
    expect(nextDueDate(26, '2026-11-26')).toBe('2026-11-26');
    expect(nextDueDate(3, '2026-11-26')).toBe('2026-12-03');
    expect(nextDueDate(10, '2026-12-20')).toBe('2027-01-10');
  });

  it("falls on a short month's last day", () => {
    expect(nextDueDate(31, '2026-11-26')).toBe('2026-11-30');
    expect(nextDueDate(30, '2027-02-01')).toBe('2027-02-28');
  });
});

describe('cardsDueSoon', () => {
  it('lists cards due in the next 7 days, soonest first, with what they owe now', () => {
    const { due } = cardsDueSoon(
      [
        card('a', 20_000, { dueDay: 2 }),
        card('b', 50_000, { dueDay: 28 }),
        // A card added by hand keeps its due day in its own terms.
        card('apple', 187_455, { manualDueDay: 30 }),
        card('far', 10_000, { dueDay: 15 }),
      ],
      '2026-11-26',
    );
    expect(due.map((d) => [d.id, d.dueDate, d.daysAway, d.balanceCents])).toEqual([
      ['b', '2026-11-28', 2, 50_000],
      ['apple', '2026-11-30', 4, 187_455],
      ['a', '2026-12-02', 6, 20_000],
    ]);
  });

  it('leaves out a card that owes nothing, a closed one and anything not a card', () => {
    const { due } = cardsDueSoon(
      [
        card('paid', 0, { dueDay: 27 }),
        card('credit', -500, { dueDay: 27 }),
        card('closed', 9_000, { dueDay: 27, closed: true }),
        card('loan', 9_000, { dueDay: 27, type: 'loan' }),
      ],
      '2026-11-26',
    );
    expect(due).toEqual([]);
  });

  it('counts the open cards that owe something and have no due day, so the screen can ask', () => {
    const { due, withoutDueDay } = cardsDueSoon(
      [
        card('x', 9_000),
        card('y', 0),
        card('z', 9_000, { dueDay: 27 }),
        card('old', 1, { closed: true }),
      ],
      '2026-11-26',
    );
    expect(due.map((d) => d.id)).toEqual(['z']);
    expect(withoutDueDay).toBe(1);
  });
});
