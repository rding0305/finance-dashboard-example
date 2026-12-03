import { describe, expect, it } from 'vitest';
import type { DataResponse } from './dataSchemas.js';
import { isView, scopeData, unownedAccounts, viewName } from './people.js';

const account = (id: string, owner?: 'p1' | 'p2' | 'joint', closed = false) => ({
  id,
  itemId: 'bank',
  plaid: {
    name: id,
    officialName: null,
    mask: null,
    type: 'depository',
    subtype: 'checking',
    currentCents: 100,
    availableCents: null,
    limitCents: null,
    currency: 'USD',
  },
  user: { hidden: false, ...(owner ? { owner } : {}) },
  closed,
});

const txn = (id: string, accountId: string) => ({
  id,
  data: {
    itemId: 'bank',
    plaid: {
      accountId,
      date: '2026-11-20',
      authorizedDate: null,
      name: 'X',
      merchant: null,
      cents: -100,
      currency: 'USD',
      pending: false,
      category: 'FOOD_AND_DRINK',
      categoryDetailed: null,
    },
    user: {},
  },
});

const data = {
  accounts: [account('alex', 'p1'), account('sam', 'p2'), account('both', 'joint'), account('new')],
  transactions: [txn('t1', 'alex'), txn('t2', 'sam'), txn('t3', 'both'), txn('t4', 'new')],
  banks: [{ id: 'bank' }],
  people: { p1: 'Alex', p2: 'Sam' },
} as unknown as DataResponse;

describe('scopeData', () => {
  it('keeps everything for Combined', () => {
    expect(scopeData(data, 'combined')).toBe(data);
  });

  it("keeps only one person's own accounts and their transactions, never joint ones", () => {
    const sam = scopeData(data, 'p2');
    expect(sam.accounts.map((a) => a.id)).toEqual(['sam']);
    expect(sam.transactions.map((t) => t.id)).toEqual(['t2']);
    expect(scopeData(data, 'p1').transactions.map((t) => t.id)).toEqual(['t1']);
  });

  it('leaves banks alone, so a bank needing attention is still flagged in any view', () => {
    expect(scopeData(data, 'p1').banks).toBe(data.banks);
  });
});

describe('unownedAccounts', () => {
  it('counts open accounts nobody owns yet', () => {
    expect(unownedAccounts([...data.accounts, account('old', undefined, true)])).toBe(1);
  });
});

describe('viewName and isView', () => {
  it('names a view, falling back when the names are not set', () => {
    expect(viewName('p2', data.people)).toBe('Sam');
    expect(viewName('combined', data.people)).toBe('Combined');
    expect(viewName('p1', null)).toBe('Combined');
  });

  it('accepts only the three views', () => {
    expect(['p1', 'p2', 'combined'].every(isView)).toBe(true);
    expect(isView('joint')).toBe(false);
    expect(isView(null)).toBe(false);
  });
});
