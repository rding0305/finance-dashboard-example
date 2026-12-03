import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES, newCategoryKey } from './categories.js';
import type { TxnRecord } from './plaidSchemas.js';
import { filterTxns, groupByDate, type TxnRow } from './txnFilter.js';

function row(
  id: string,
  date: string,
  opts: Partial<TxnRecord['plaid']> = {},
  user: TxnRecord['user'] = {},
): TxnRow {
  return {
    id,
    data: {
      itemId: 'i',
      plaid: {
        accountId: 'acct-1',
        date,
        authorizedDate: null,
        name: `Shop ${id}`,
        merchant: null,
        cents: -100,
        currency: 'USD',
        pending: false,
        category: 'FOOD_AND_DRINK',
        categoryDetailed: null,
        ...opts,
      },
      user,
    },
  };
}

const rows = [
  row('a', '2026-11-20', { name: 'WHOLEFDS #123', merchant: 'Whole Foods' }),
  row('b', '2026-11-21', { accountId: 'acct-2', category: 'TRAVEL' }),
  row('c', '2026-11-21', { pending: true }, { notes: 'Birthday dinner' }),
  row('d', '2026-11-19', { category: null }),
  row(
    'e',
    '2026-11-18',
    {},
    {
      split: [
        { category: 'HOME_IMPROVEMENT', cents: -50 },
        { category: 'FOOD_AND_DRINK', cents: -50 },
      ],
    },
  ),
];

const ids = (r: TxnRow[]) => r.map((x) => x.id);

describe('filterTxns', () => {
  it('sorts newest first, pending above posted on the same day', () => {
    expect(ids(filterTxns(rows, {}))).toEqual(['c', 'b', 'a', 'd', 'e']);
  });

  it('searches description, merchant and notes, ignoring case', () => {
    expect(ids(filterTxns(rows, { search: 'whole foods' }))).toEqual(['a']);
    expect(ids(filterTxns(rows, { search: 'wholefds' }))).toEqual(['a']);
    expect(ids(filterTxns(rows, { search: '  BIRTHDAY ' }))).toEqual(['c']);
  });

  it('filters by account, category (including split parts) and date range', () => {
    expect(ids(filterTxns(rows, { accountId: 'acct-2' }))).toEqual(['b']);
    expect(ids(filterTxns(rows, { category: 'HOME_IMPROVEMENT' }))).toEqual(['e']);
    expect(ids(filterTxns(rows, { from: '2026-11-19', to: '2026-11-20' }))).toEqual(['a', 'd']);
  });

  it('can show only uncategorized transactions', () => {
    expect(ids(filterTxns(rows, { uncategorizedOnly: true }))).toEqual(['d']);
  });
});

describe('groupByDate', () => {
  it('groups consecutive rows by date', () => {
    const groups = groupByDate(filterTxns(rows, {}));
    expect(groups.map((g) => [g.date, ids(g.rows)])).toEqual([
      ['2026-11-21', ['c', 'b']],
      ['2026-11-20', ['a']],
      ['2026-11-19', ['d']],
      ['2026-11-18', ['e']],
    ]);
  });
});

describe('categories', () => {
  it('names an unknown key readably instead of failing', () => {
    expect(categoryIndex(DEFAULT_CATEGORIES).get('PET_SUPPLIES').name).toBe('Pet supplies');
  });

  it('makes unique keys for new categories', () => {
    const existing = [
      ...DEFAULT_CATEGORIES,
      { key: 'C_GROCERIES', name: 'Groceries', kind: 'spending' as const },
    ];
    expect(newCategoryKey('Groceries', existing)).toBe('C_GROCERIES_2');
    expect(newCategoryKey('Dining out!', existing)).toBe('C_DINING_OUT');
    expect(newCategoryKey('☕', existing)).toBe('C_CUSTOM');
  });
});
