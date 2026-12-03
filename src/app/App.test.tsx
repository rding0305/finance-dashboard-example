import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataBody, fakeApi } from '../test/fakeApi';
import { App } from './App';

vi.mock('react-plaid-link', () => ({
  usePlaidLink: () => ({ open: vi.fn(), ready: false, error: null, exit: vi.fn() }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

const noBanks = { body: dataBody({ sandbox: false, banks: [] }) };

describe('signing in', () => {
  it('shows the sign-in screen when there is no session', async () => {
    fakeApi({
      'GET /api/auth/session': () => ({ status: 401, body: { error: 'Sign in to continue.' } }),
    });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Household finance' })).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
  });

  it('treats any answer other than the real session reply as signed out', async () => {
    // e.g. a dev server or proxy answering /api/* with the HTML page and a 200.
    fakeApi({ 'GET /api/auth/session': () => ({ status: 200, body: '<!doctype html>' }) });
    render(<App />);
    expect(await screen.findByLabelText('Username')).toBeInTheDocument();
  });

  it('keeps what was typed and says what went wrong on a wrong password', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/auth/session': () => ({ status: 401 }),
      'POST /api/auth/login': () => ({
        status: 401,
        body: { error: 'Wrong username or password.' },
      }),
    });
    render(<App />);
    await user.type(await screen.findByLabelText('Username'), 'household');
    await user.type(screen.getByLabelText('Password'), 'not-it');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(screen.getByLabelText('Username')).toHaveValue('household');
    expect(screen.getByLabelText('Password')).toHaveValue('not-it');
  });

  it('turns a rate limit into how long to wait', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/auth/session': () => ({ status: 401 }),
      'POST /api/auth/login': () => ({
        status: 429,
        body: { error: 'Too many attempts. Try again later.' },
        headers: { 'retry-after': '840' },
      }),
    });
    render(<App />);
    await user.type(await screen.findByLabelText('Username'), 'household');
    await user.type(screen.getByLabelText('Password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 14 minutes.');
  });

  it('opens the app on the Month tab after signing in', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/auth/session': () => ({ status: 401 }),
      'POST /api/auth/login': () => ({ body: { ok: true } }),
      'GET /api/data': () => noBanks,
    });
    render(<App />);
    await user.type(await screen.findByLabelText('Username'), ' household ');
    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    // The Month tab is titled with the current month's name, in New York time.
    const thisMonth = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'long',
    }).format(new Date());
    expect(await screen.findByText('Link a bank to get started.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: thisMonth })).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/auth/login')?.body).toEqual({
      username: 'household',
      password: 'correct horse',
    });
  });

  it('lets the password be shown and hidden', async () => {
    const user = userEvent.setup();
    fakeApi({ 'GET /api/auth/session': () => ({ status: 401 }) });
    render(<App />);
    const password = await screen.findByLabelText('Password');
    expect(password).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(password).toHaveAttribute('type', 'text');
  });
});

describe('app shell', () => {
  it('has six tabs and marks the current one', async () => {
    fakeApi({
      'GET /api/auth/session': () => ({ body: { authenticated: true } }),
      'GET /api/data': () => noBanks,
    });
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const links = await waitFor(() => {
      const found = nav.querySelectorAll('a');
      expect(found).toHaveLength(6);
      return [...found];
    });
    expect(links.map((a) => a.textContent)).toEqual([
      'Month',
      'Insights',
      'Plans',
      'Shares',
      'Review',
      'More',
    ]);
    expect(screen.getByRole('link', { name: 'Month' })).toHaveAttribute('aria-current', 'page');
  });

  it('invites linking a bank when none is linked', async () => {
    fakeApi({
      'GET /api/auth/session': () => ({ body: { authenticated: true } }),
      'GET /api/data': () => noBanks,
    });
    render(<App />);
    expect(await screen.findByText('Link a bank to get started.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Banks' })).toHaveAttribute('href', '/more');
  });

  it('returns to sign-in when the session ends', async () => {
    fakeApi({
      'GET /api/auth/session': () => ({ body: { authenticated: true } }),
      'GET /api/data': () => ({ status: 401, body: { error: 'Sign in to continue.' } }),
    });
    render(<App />);
    expect(await screen.findByLabelText('Username')).toBeInTheDocument();
  });
});
