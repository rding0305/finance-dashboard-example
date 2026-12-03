import { render, screen } from '@testing-library/react';
import type { PlaidLinkOptionsWithLinkToken } from 'react-plaid-link';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { DataProvider } from '../../app/DataProvider';
import { loadPendingLink, savePendingLink } from './linkFlow';
import { OAuthReturnPage } from './OAuthReturnPage';

const link = vi.hoisted(() => ({
  options: null as PlaidLinkOptionsWithLinkToken | null,
  open: vi.fn(),
}));

vi.mock('react-plaid-link', () => ({
  usePlaidLink: (options: PlaidLinkOptionsWithLinkToken) => {
    link.options = options;
    return { open: link.open, ready: options.token !== null, error: null, exit: vi.fn() };
  },
}));

const RETURN_URL = 'http://localhost:3000/oauth-return?oauth_state_id=example';

function renderPage() {
  return render(
    <MemoryRouter>
      <DataProvider>
        <OAuthReturnPage />
      </DataProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  link.options = null;
  link.open.mockReset();
  window.history.replaceState({}, '', RETURN_URL);
});

afterEach(() => {
  localStorage.clear();
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
});

describe('OAuth return page', () => {
  it('resumes Link with the saved token and the exact address the bank returned to', async () => {
    savePendingLink('link-production-abc-123', { kind: 'new' });
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody() }),
      'POST /api/plaid-link/exchange': () => ({
        body: {
          itemId: 'bankAAAAAAAAAAAAAAAAAA',
          institutionName: 'First Platypus Bank',
          duplicate: false,
        },
      }),
    });
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Finishing the connection');
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalledOnce();
    });
    expect(link.options?.token).toBe('link-production-abc-123');
    expect(link.options?.receivedRedirectUri).toBe(RETURN_URL);

    link.options?.onSuccess('public-production-1234abcd', {} as never);
    expect(await screen.findByText(/First Platypus Bank is linked/)).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/exchange')?.body).toEqual({
      publicToken: 'public-production-1234abcd',
    });
    expect(loadPendingLink()).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your banks' })).toHaveAttribute('href', '/more');
  });

  it('finishes a reconnect started on More', async () => {
    savePendingLink('link-production-abc-123', { kind: 'reconnect', itemId: 'bankA' });
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody() }),
      'POST /api/plaid-link/reconnected': () => ({ body: { ok: true } }),
    });
    renderPage();
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    link.options?.onSuccess('public-production-1234abcd', {} as never);
    expect(await screen.findByText('Reconnected. Syncing now.')).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/plaid-link/reconnected')?.body).toEqual({
      itemId: 'bankA',
    });
  });

  it('says nothing was linked when Plaid is closed, and forgets the session', async () => {
    savePendingLink('link-production-abc-123', { kind: 'new' });
    fakeApi({ 'GET /api/data': () => ({ body: dataBody() }) });
    renderPage();
    await vi.waitFor(() => {
      expect(link.open).toHaveBeenCalled();
    });
    link.options?.onExit?.(null, {} as never);
    expect(await screen.findByText(/Nothing was linked/)).toBeInTheDocument();
    expect(loadPendingLink()).toBeNull();
  });

  it('explains when there is no connection in progress, without opening Plaid', () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody() }) });
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent("There's no bank connection in progress");
    expect(link.open).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Go to your banks' })).toBeInTheDocument();
  });
});
