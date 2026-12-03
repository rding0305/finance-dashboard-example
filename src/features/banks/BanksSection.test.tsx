import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PlaidLinkOptionsWithLinkToken } from 'react-plaid-link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BankSummary } from '../../lib/dataSchemas';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { MemoryRouter } from 'react-router';
import { DataProvider } from '../../app/DataProvider';
import { ViewProvider } from '../../app/ViewProvider';
import { MorePage } from '../more/MorePage';
import { SYNC_FOLLOW_UP_MS } from './BanksSection';
import { loadPendingLink } from './linkFlow';

// A controllable Plaid Link: tests see the token it was opened with and can finish or fail it.
const link = vi.hoisted(() => ({
  options: null as PlaidLinkOptionsWithLinkToken | null,
  open: vi.fn(),
  error: null as ErrorEvent | null,
}));
vi.mock('react-plaid-link', () => ({
  usePlaidLink: (options: PlaidLinkOptionsWithLinkToken) => {
    link.options = options;
    return { open: link.open, ready: options.token !== null, error: link.error, exit: vi.fn() };
  },
}));

vi.mock('../../app/sessionContext', () => ({
  useSession: () => ({
    state: 'signed-in',
    signIn: vi.fn(),
    signOut: vi.fn(),
    signOutEverywhere: vi.fn(),
  }),
}));

const NOW = new Date('2026-11-23T15:00:00Z');

function renderMore() {
  return render(
    <MemoryRouter>
      <DataProvider>
        <ViewProvider>
          <MorePage />
        </ViewProvider>
      </DataProvider>
    </MemoryRouter>,
  );
}
const BANK = 'bankAAAAAAAAAAAAAAAAAA';

function bank(overrides: Partial<BankSummary> = {}): BankSummary {
  return {
    id: BANK,
    name: 'First Platypus Bank',
    status: 'ok',
    lastSyncAt: '2026-11-23T14:55:00.000Z',
    newAccountsAvailable: false,
    accountCount: 2,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  link.options = null;
  link.open.mockReset();
  link.error = null;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Banks', () => {
  it('describes each bank in words', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [bank()] }) }) });
    renderMore();
    const list = await screen.findByRole('list', { name: 'Linked banks' });
    expect(within(list).getByText('First Platypus Bank')).toBeInTheDocument();
    expect(within(list).getByText('2 accounts. Synced 5 minutes ago.')).toBeInTheDocument();
  });

  it('says plainly when there are no banks yet', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [] }) }) });
    renderMore();
    expect(await screen.findByText(/No banks linked yet/)).toBeInTheDocument();
  });

  it('links a bank: server link token, Plaid Link, then the public token exchange', async () => {
    const user = userEvent.setup();
    let banks: BankSummary[] = [];
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks }) }),
      'POST /api/plaid-link/create': () => ({
        body: { linkToken: 'link-sandbox-abc', expiration: '2026-11-23T19:00:00Z' },
      }),
      'POST /api/plaid-link/exchange': () => {
        banks = [bank({ lastSyncAt: null, accountCount: 0 })];
        return { body: { itemId: BANK, institutionName: 'First Platypus Bank', duplicate: false } };
      },
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Link a bank' }));
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    expect(link.options?.token).toBe('link-sandbox-abc');
    // Remembered in case the bank's own sign-in sends the browser to /oauth-return.
    expect(loadPendingLink()?.token).toBe('link-sandbox-abc');

    link.options?.onSuccess('public-sandbox-1234abcd', {} as never);
    expect(loadPendingLink()).toBeNull();
    expect(await screen.findByText(/First Platypus Bank is linked/)).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/exchange')?.body).toEqual({
      publicToken: 'public-sandbox-1234abcd',
    });
    expect(await screen.findByText('No accounts yet. Not synced yet.')).toBeInTheDocument();

    // The first sync finishes in the background; the list looks again a few seconds later.
    banks = [bank({ lastSyncAt: '2026-11-23T14:59:30.000Z', accountCount: 3 })];
    await vi.waitFor(
      () => {
        expect(screen.getByText('3 accounts. Synced just now.')).toBeInTheDocument();
      },
      { timeout: SYNC_FOLLOW_UP_MS + 2000 },
    );
  }, 15_000);

  it('warns when the same bank was linked twice', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [bank()] }) }),
      'POST /api/plaid-link/create': () => ({
        body: { linkToken: 'link-sandbox-abc', expiration: 'x' },
      }),
      'POST /api/plaid-link/exchange': () => ({
        body: { itemId: BANK, institutionName: 'First Platypus Bank', duplicate: true },
      }),
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Link a bank' }));
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    link.options?.onSuccess('public-sandbox-1234abcd', {} as never);
    expect(await screen.findByText(/accounts were already linked/)).toBeInTheDocument();
  });

  it('asks for a reconnect in words and reopens Link in update mode', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ sandbox: false, banks: [bank({ status: 'login_required' })] }),
      }),
      'POST /api/plaid-link/update': () => ({
        body: { linkToken: 'link-sandbox-upd', expiration: 'x' },
      }),
      'POST /api/plaid-link/reconnected': () => ({ status: 202, body: { ok: true } }),
    });
    renderMore();
    expect(await screen.findByText(/needs you to sign in again/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/update')?.body).toEqual({
      itemId: BANK,
      accountSelection: false,
    });
    link.options?.onSuccess('public-sandbox-ignored', {} as never);
    expect(await screen.findByText('Reconnected. Syncing now.')).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/reconnected')?.body).toEqual({
      itemId: BANK,
    });
  });

  it("offers a bank's own list of accounts at any time, to add one opened since", async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [bank()] }) }),
      'POST /api/plaid-link/update': () => ({
        body: { linkToken: 'link-sandbox-upd', expiration: 'x' },
      }),
      'POST /api/plaid-link/reconnected': () => ({ status: 202, body: { ok: true } }),
    });
    renderMore();
    // Plaid hasn't flagged a new account, and the button is there all the same.
    const add = await screen.findByRole('button', { name: 'Add accounts at First Platypus Bank' });
    expect(screen.queryByText(/New accounts are available/)).not.toBeInTheDocument();
    await user.click(add);
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    // The existing connection, opened at its account list: no new bank is linked.
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/update')?.body).toEqual({
      itemId: BANK,
      accountSelection: true,
    });
    expect(calls.some((c) => c.route === 'POST /api/plaid-link/create')).toBe(false);
  });

  it('offers it for a bank whose sync failed, and not for one waiting for a sign-in', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          sandbox: false,
          banks: [
            bank({ id: 'bankBBBBBBBBBBBBBBBBBB', name: 'Failed Bank', status: 'error' }),
            bank({ id: 'bankCCCCCCCCCCCCCCCCCC', name: 'Locked Bank', status: 'login_required' }),
            bank({
              id: 'bankDDDDDDDDDDDDDDDDDD',
              name: 'Flagged Bank',
              newAccountsAvailable: true,
            }),
          ],
        }),
      }),
    });
    renderMore();
    expect(
      await screen.findByRole('button', { name: 'Add accounts at Failed Bank' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add accounts at Locked Bank' })).toBeNull();
    expect(screen.getByText('New accounts are available at Flagged Bank.')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Add accounts at Flagged Bank' }),
    ).toBeInTheDocument();
  });

  it('removes a bank only after an explicit confirmation', async () => {
    const user = userEvent.setup();
    let banks = [bank()];
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks }) }),
      'POST /api/plaid-link/remove': () => {
        banks = [];
        return { body: { ok: true } };
      },
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Remove First Platypus Bank' }));
    expect(screen.getByText(/Its accounts and transactions are deleted/)).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(calls.some((c) => c.route === 'POST /api/plaid-link/remove')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Remove First Platypus Bank' }));
    await user.click(screen.getByRole('button', { name: 'Remove bank' }));
    expect(await screen.findByText('First Platypus Bank is removed.')).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/remove')?.body).toEqual({
      itemId: BANK,
      confirm: true,
    });
  });

  it('shows the server message when Refresh was used a moment ago', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [bank()] }) }),
      'POST /api/sync': () => ({
        status: 429,
        body: { error: 'Refreshed a moment ago. Try again in a couple of minutes.' },
      }),
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Refresh all banks' }));
    expect(await screen.findByText(/Refreshed a moment ago/)).toBeInTheDocument();
  });

  it('says so when Plaid Link cannot load', async () => {
    const user = userEvent.setup();
    link.error = new ErrorEvent('error');
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [] }) }),
      'POST /api/plaid-link/create': () => ({
        body: { linkToken: 'link-sandbox-abc', expiration: 'x' },
      }),
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Link a bank' }));
    expect(await screen.findByText(/Plaid couldn't open/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link a bank' })).toBeEnabled();
  });

  it('keeps answering when Link fails to load on a second attempt', async () => {
    const user = userEvent.setup();
    link.error = new ErrorEvent('error');
    let created = 0;
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [] }) }),
      'POST /api/plaid-link/create': () => ({
        body: { linkToken: `link-sandbox-${String(++created)}`, expiration: 'x' },
      }),
      'POST /api/sync': () => ({ status: 429, body: { error: 'unused' } }),
    });
    renderMore();
    await user.click(await screen.findByRole('button', { name: 'Link a bank' }));
    expect(await screen.findByText(/Plaid couldn't open/)).toBeInTheDocument();
    // A second attempt fetches a new token and still ends in the message, not a dead button.
    link.error = new ErrorEvent('error');
    await user.click(screen.getByRole('button', { name: 'Link a bank' }));
    await vi.waitFor(() => {
      expect(created).toBe(2);
    });
    expect(await screen.findByText(/Plaid couldn't open/)).toBeInTheDocument();
  });
});

describe('Appearance', () => {
  it('saves the choice on this device and applies it at once', async () => {
    const user = userEvent.setup();
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [] }) }) });
    renderMore();
    await user.click(await screen.findByRole('radio', { name: 'Dark' }));
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(window.localStorage.getItem('appearance')).toBe('dark');
    await user.click(screen.getByRole('radio', { name: 'Match this device' }));
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(window.localStorage.getItem('appearance')).toBeNull();
  });
});

describe('Sandbox test tools', () => {
  it('appear only in Sandbox, and fire the chosen test for that bank', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ sandbox: true, banks: [bank()] }) }),
      'POST /api/plaid-link/sandbox': () => ({ status: 202, body: { ok: true } }),
    });
    renderMore();
    await user.click(
      await screen.findByRole('button', {
        name: 'Make it need sign-in again for First Platypus Bank',
      }),
    );
    expect(
      await screen.findByText('Done. The bank now asks you to reconnect.'),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/sandbox')?.body).toEqual({
      itemId: BANK,
      test: 'reset-login',
    });
  });

  it('are hidden outside Sandbox', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ sandbox: false, banks: [bank()] }) }) });
    renderMore();
    await screen.findByRole('list', { name: 'Linked banks' });
    expect(screen.queryByRole('heading', { name: 'Sandbox test tools' })).not.toBeInTheDocument();
  });
});
