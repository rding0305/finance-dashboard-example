/** Shared fixtures for screen tests: a bank, accounts and transactions in November 2026. */
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { DataProvider } from '../app/DataProvider';
import { ViewProvider } from '../app/ViewProvider';
import type { AccountRow, BankSummary } from '../lib/dataSchemas';
import type { TxnRecord } from '../lib/plaidSchemas';

export const NOW = new Date('2026-11-23T15:00:00Z');
export const BANK_ID = 'bankAAAAAAAAAAAAAAAAAA';
export const CHECKING = 'acctCHECKINGAAAAAAAAAA';
export const CARD = 'acctCARDAAAAAAAAAAAAAA';

export function bank(overrides: Partial<BankSummary> = {}): BankSummary {
  return {
    id: BANK_ID,
    name: 'First Platypus Bank',
    status: 'ok',
    lastSyncAt: '2026-11-23T14:55:00.000Z',
    newAccountsAvailable: false,
    accountCount: 2,
    ...overrides,
  };
}

export function account(
  id: string,
  type: string,
  currentCents: number,
  overrides: Partial<AccountRow> = {},
): AccountRow {
  return {
    id,
    itemId: BANK_ID,
    plaid: {
      name: type === 'credit' ? 'Rewards Card' : 'Checking',
      officialName: null,
      mask: type === 'credit' ? '4417' : '0000',
      type,
      subtype: type === 'credit' ? 'credit card' : 'checking',
      currentCents,
      availableCents: null,
      limitCents: null,
      currency: 'USD',
    },
    user: { hidden: false },
    closed: false,
    ...overrides,
  };
}

export function txn(
  id: string,
  date: string,
  cents: number,
  opts: Partial<TxnRecord['plaid']> = {},
  user: TxnRecord['user'] = {},
): { id: string; data: TxnRecord } {
  return {
    id,
    data: {
      itemId: BANK_ID,
      plaid: {
        accountId: CHECKING,
        date,
        authorizedDate: null,
        name: `PURCHASE ${id}`,
        merchant: null,
        cents,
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

/** Renders a screen with data; `route` puts it at a URL so it can read route parameters. */
export function renderScreen(ui: ReactNode, route?: { path: string; url: string }) {
  return render(
    <MemoryRouter initialEntries={[route?.url ?? '/']}>
      <DataProvider>
        <ViewProvider>
          {route ? (
            <Routes>
              <Route path={route.path} element={ui} />
            </Routes>
          ) : (
            ui
          )}
        </ViewProvider>
      </DataProvider>
    </MemoryRouter>,
  );
}
