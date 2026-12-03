import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router';
import { DataProvider } from '../app/DataProvider';
import { ViewProvider } from '../app/ViewProvider';
import { dataBody, fakeApi } from '../test/fakeApi';
import { account, bank, CARD, CHECKING, NOW, renderScreen, txn } from '../test/screens';
import { AccountsPage } from './accounts/AccountsPage';
import { InsightsPage } from './insights/InsightsPage';
import { MonthTab } from './month/MonthTab';
import { CategoriesSection } from './more/CategoriesSection';
import { DataSection } from './more/DataSection';
import { RulesSection } from './more/RulesSection';
import { SummaryPage } from './summary/SummaryPage';
import { PeopleSection } from './more/PeopleSection';
import { PlansPage } from './plans/PlansPage';
import { ReviewPage } from './review/ReviewPage';
import { MorePage } from './more/MorePage';
import { ViewSwitch } from '../app/ViewSwitch';

// More's Sign out section needs a session; screens here are already signed in.
vi.mock('../app/sessionContext', () => ({
  useSession: () => ({
    state: 'signed-in',
    signIn: vi.fn(),
    signOut: vi.fn(),
    signOutEverywhere: vi.fn(),
  }),
}));

vi.mock('react-plaid-link', () => ({
  usePlaidLink: () => ({ open: vi.fn(), ready: false, error: null, exit: vi.fn() }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // Choices saved on the device (the person switcher's view) mustn't leak into the next test.
  localStorage.clear();
});

const accounts = [account(CHECKING, 'depository', 500000), account(CARD, 'credit', 85012)];
const november = [
  txn('txnGROCERYAAAAAAAAAAAA', '2026-11-20', -120400, { merchant: 'Whole Foods' }),
  txn('txnREFUNDAAAAAAAAAAAAA', '2026-11-21', 2500, { merchant: 'Whole Foods' }),
  txn('txnPAYCHECKAAAAAAAAAAA', '2026-11-15', 400000, { category: 'INCOME', name: 'PAYROLL' }),
  txn('txnTRAVELAAAAAAAAAAAAA', '2026-11-10', -21000, { category: 'TRAVEL', merchant: 'Amtrak' }),
];

describe('sync status and Refresh', () => {
  it('syncs on open when the last sync is over an hour old, then says what changed', async () => {
    let synced = false;
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [
            bank({ lastSyncAt: synced ? '2026-11-23T15:00:00.000Z' : '2026-11-23T12:00:00.000Z' }),
          ],
          accounts,
        }),
      }),
      'POST /api/sync': () => {
        synced = true;
        return { body: { ok: true, changed: 3, needsReconnect: 0, failed: 0 } };
      },
    });
    renderScreen(<AccountsPage />);
    expect(await screen.findByText('3 transactions added or updated.')).toBeInTheDocument();
    expect(await screen.findByText(/Updated just now/)).toBeInTheDocument();
  });

  it('does not sync on open when the data is recent', async () => {
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
    });
    renderScreen(<AccountsPage />);
    expect(await screen.findByText(/Updated 5 minutes ago/)).toBeInTheDocument();
    expect(calls.some((c) => c.route === 'POST /api/sync')).toBe(false);
  });

  it('Refresh reports when everything was already up to date', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
      'POST /api/sync': () => ({ body: { ok: true, changed: 0, needsReconnect: 0, failed: 0 } }),
    });
    renderScreen(<AccountsPage />);
    await user.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Already up to date.')).toBeInTheDocument();
  });

  it('points to More when a bank needs reconnecting', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank({ status: 'login_required' })], accounts }),
      }),
    });
    renderScreen(<AccountsPage />);
    expect(await screen.findByText(/needs you to sign in again/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect in More' })).toHaveAttribute(
      'href',
      '/more',
    );
  });
});

describe('Accounts', () => {
  it('states net worth and lists balances, debts as owed', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }) });
    renderScreen(<AccountsPage />);
    expect(await screen.findByText(/Your net worth is/)).toHaveTextContent(
      'Your net worth is $4,150.',
    );
    expect(screen.getByText('$850.12 owed')).toBeInTheDocument();
    expect(screen.getByText('Credit card ending 4417')).toBeInTheDocument();
  });

  it('leaves an account out of net worth when its switch is turned off', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
      'POST /api/edit/account': () => ({ body: { ok: true } }),
    });
    renderScreen(<AccountsPage />);
    const card = within(await screen.findByRole('list', { name: 'First Platypus Bank accounts' }))
      .getByText('Rewards Card')
      .closest('li');
    if (!card) throw new Error('no card row');
    await user.click(within(card).getByRole('checkbox', { name: 'Count in net worth' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/account')?.body).toEqual({
      id: CARD,
      hidden: true,
    });
  });

  it("saves a card's due day, and clears it", async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
      'POST /api/edit/account': () => ({ body: { ok: true } }),
    });
    renderScreen(<AccountsPage />);
    const due = await screen.findByRole('combobox', { name: 'Payment due on the' });
    await user.selectOptions(due, '22nd');
    expect(calls.filter((c) => c.route === 'POST /api/edit/account').at(-1)?.body).toEqual({
      id: CARD,
      dueDay: 22,
    });
    await user.selectOptions(due, 'Not set');
    expect(calls.filter((c) => c.route === 'POST /api/edit/account').at(-1)?.body).toEqual({
      id: CARD,
      dueDay: null,
    });
  });
});

describe('Month', () => {
  const budgets = { '2026-10': {}, '2026-11': { FOOD_AND_DRINK: 155000, TRAVEL: 15000 } };

  it('leads with the headline sentence and shows each category against its limit', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions: november, budgets }),
      }),
    });
    renderScreen(<MonthTab view="budget" />);
    // Spent $1,179 food (refund counted) + $210 travel = $1,389 of $1,700; $311 over 8 days.
    expect(
      await screen.findByText('You can spend $38 a day for the next 8 days.'),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Spending by category' });
    const travel = within(list).getByText('Travel').closest('li');
    expect(travel).toHaveTextContent('$210 of $150');
    expect(travel).toHaveTextContent('$60 over');
    const food = within(list).getByText('Food & drink').closest('li');
    expect(food).toHaveTextContent('$1,179 of $1,550');
  });

  // From December 2026: food is flexible, rent is a bill, travel is a set-aside.
  const kindCategories = [
    { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
    { key: 'RENT_AND_UTILITIES', name: 'Rent & utilities', kind: 'spending' },
    { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
    { key: 'OTHER', name: 'Other', kind: 'spending' },
    { key: 'INCOME', name: 'Income', kind: 'income' },
  ];
  const kindLimits = { FOOD_AND_DRINK: 40000, RENT_AND_UTILITIES: 200000, TRAVEL: 10000 };
  const byKind = (
    transactions: ReturnType<typeof txn>[],
    limits: Record<string, number> = kindLimits,
  ) =>
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? [];
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            categories: kindCategories,
            transactions: transactions.filter((t) =>
              months.includes(t.data.plaid.date.slice(0, 7)),
            ),
            budgets: Object.fromEntries(months.map((m) => [m, limits])),
          }),
        };
      },
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
  const winter = [
    txn('txnDECFOODAAAAAAAAAAAA', '2026-12-10', -10000),
    txn('txnDECRENTAAAAAAAAAAAA', '2026-12-02', -200000, { category: 'RENT_AND_UTILITIES' }),
    txn('txnDECTRIPAAAAAAAAAAAA', '2026-12-20', -2500, { category: 'TRAVEL' }),
    txn('txnJANFOODAAAAAAAAAAAA', '2027-01-10', -25000),
    txn('txnJANRENTAAAAAAAAAAAA', '2027-01-02', -207500, { category: 'RENT_AND_UTILITIES' }),
    txn('txnJANTRIPAAAAAAAAAAAA', '2027-01-12', -4000, { category: 'TRAVEL' }),
    txn('txnJANOTHERAAAAAAAAAAA', '2027-01-15', -3000, { category: 'OTHER' }),
  ];

  it('shows flexible lines, bills and set-asides apart, with the headline from flexible', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    byKind(winter);
    renderScreen(<MonthTab view="budget" />);
    // $400 - $250 of food left over 12 days. December's $300 left doesn't carry.
    expect(
      await screen.findByText('You can spend $12 a day for the next 12 days.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/spent of/)).toHaveTextContent('$250 spent of $400 in flexible limits');

    const flexible = screen.getByRole('list', { name: 'Flexible spending' });
    const food = within(flexible).getByText('Food & drink').closest('li');
    expect(food).toHaveTextContent('$250 of $400');
    expect(food).not.toHaveTextContent('earlier months');
    expect(within(flexible).getByText('All flexible lines').closest('li')).toHaveTextContent(
      '$250 of $400',
    );

    const bills = screen.getByRole('list', { name: 'Bills' });
    const rent = within(bills).getByText('Rent & utilities').closest('li');
    expect(rent).toHaveTextContent('$2,075 of $2,000 expected');
    expect(rent).toHaveTextContent(
      'Paid so far. The difference is worked out when the month ends.',
    );
    expect(rent).not.toHaveTextContent('over');

    const setAsides = screen.getByRole('list', { name: 'Set-asides' });
    const travel = within(setAsides).getByText('Travel').closest('li');
    // $100 added in December and in January; $25 and $40 spent.
    expect(travel).toHaveTextContent('$135 in it now');
    expect(travel).toHaveTextContent(
      '$200 set aside so far this budget year, $65 spent ($40 of it this month)',
    );
    expect(travel).toHaveTextContent('$1,200 a year, $100.00 added each month');

    const all = screen.getByRole('list', { name: 'All spending' });
    expect(all).toHaveTextContent('Unbudgeted spending$30');
    expect(all).toHaveTextContent('Total spent$2,395');
    expect(screen.queryByRole('list', { name: 'Spending by category' })).toBeNull();
  });

  it("says what a finished month's bills came to, and when a set-aside has paid out more than it holds", async () => {
    vi.setSystemTime(new Date('2027-02-10T17:00:00Z'));
    byKind([
      ...winter,
      txn('txnJANBIGTRIPAAAAAAAAA', '2027-01-25', -30000, { category: 'TRAVEL' }),
    ]);
    renderScreen(<MonthTab view="budget" />, { path: '/', url: '/?month=2027-01' });
    const bills = await screen.findByRole('list', { name: 'Bills' });
    expect(bills).toHaveTextContent('$2,075 of $2,000 expected');
    expect(bills).toHaveTextContent('$75 more than expected');
    const travel = within(screen.getByRole('list', { name: 'Set-asides' }))
      .getByText('Travel')
      .closest('li');
    // $200 added, $365 spent.
    expect(travel).toHaveTextContent('Nothing in it now');
    expect(travel).toHaveTextContent('$165 more than set aside so far this year');
    // No alarm: a set-aside is never "over".
    expect(travel).not.toHaveTextContent(/over$/);
    expect(within(travel as HTMLElement).queryByText(/over/)).toBeNull();
  });

  it("lists the month's moves under the flexible lines, undoes one, and edits the limits as set", async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const user = userEvent.setup();
    const moved = {
      key: 'r1:joint:OTHER:FOOD_AND_DRINK',
      from: 'OTHER',
      to: 'FOOD_AND_DRINK',
      cents: 6000,
    };
    // As set: food $400, other $100. January has $60 moved from Other to Food & drink.
    const asSet = { FOOD_AND_DRINK: 40000, OTHER: 10000, RENT_AND_UTILITIES: 200000 };
    const january = { FOOD_AND_DRINK: 46000, OTHER: 4000, RENT_AND_UTILITIES: 200000 };
    const { calls } = fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? [];
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            categories: kindCategories,
            transactions: winter.filter((t) => months.includes(t.data.plaid.date.slice(0, 7))),
            budgets: Object.fromEntries(months.map((m) => [m, m === '2027-01' ? january : asSet])),
            budgetMoves: { '2027-01': { p1: [], p2: [], joint: [moved] } },
          }),
        };
      },
      'POST /api/edit/budget-move': () => ({ body: { ok: true } }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<MonthTab view="budget" />);
    const flexible = await screen.findByRole('list', { name: 'Flexible spending' });
    // The limits in force include the move, and the lines still add up to $500.
    expect(within(flexible).getByText('Food & drink').closest('li')).toHaveTextContent(
      '$250 of $460',
    );
    expect(within(flexible).getByText('Other').closest('li')).toHaveTextContent('$30 of $40');
    expect(within(flexible).getByText('All flexible lines').closest('li')).toHaveTextContent(
      '$280 of $500',
    );
    expect(
      screen.getByRole('heading', { level: 4, name: 'Moved for January' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The limits above include this move. It ends with January: next month starts from the limits you set.',
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: 'Undo the move of $60 from Other to Food & drink' }),
    );
    await waitFor(() => {
      expect(calls.find((c) => c.route === 'POST /api/edit/budget-move')?.body).toEqual({
        month: '2027-01',
        remove: moved.key,
      });
    });

    // The editor shows the limits as set, so saving it doesn't make the move permanent.
    await user.click(screen.getByRole('button', { name: 'Change limits' }));
    expect(screen.getByLabelText('Food & drink')).toHaveValue('400');
    expect(screen.getByLabelText('Other')).toHaveValue('100');
    expect(screen.getByText(/These are the limits as you set them/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    await waitFor(() => {
      expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
        month: '2027-01',
        limits: asSet,
      });
    });
  });

  it('takes a set-aside by the year and keeps a twelfth a month', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const user = userEvent.setup();
    const { calls } = byKind(winter);
    renderScreen(<MonthTab view="budget" />);
    await user.click(await screen.findByRole('button', { name: 'Change limits' }));
    expect(screen.getByRole('heading', { level: 3, name: 'Set-asides' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Bills expected a month' })).toHaveTextContent(
      'Rent & utilities',
    );
    // $100 a month reads back as $1,200 a year.
    const travel = screen.getByLabelText('Travel, a year');
    expect(travel).toHaveValue('1200');
    expect(screen.getByLabelText('Food & drink')).toHaveValue('400');
    await user.clear(travel);
    await user.type(travel, '1000');
    expect(screen.getByRole('list', { name: 'Set-asides a year' })).toHaveTextContent(
      '$83.33 a month',
    );
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    await waitFor(() => {
      expect(calls.some((c) => c.route === 'POST /api/edit/budget')).toBe(true);
    });
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2027-01',
      limits: { FOOD_AND_DRINK: 40000, RENT_AND_UTILITIES: 200000, TRAVEL: 8333 },
    });
  });

  it('lists the cards due in the next week, and asks for the due days it lacks', async () => {
    const OTHER_CARD = 'acctCARDBBBBBBBBBBBBBB';
    const withDue = accounts.map((a) =>
      a.id === CARD ? { ...a, user: { ...a.user, dueDay: 28 } } : a,
    );
    const second = account(OTHER_CARD, 'credit', 12000);
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: [...withDue, { ...second, plaid: { ...second.plaid, name: 'Travel Card' } }],
          transactions: november,
          budgets,
        }),
      }),
    });
    renderScreen(<MonthTab view="budget" />);
    const list = await screen.findByRole('list', { name: 'Card payments due soon' });
    // Today is November 23rd: the 28th is 5 days away.
    expect(list).toHaveTextContent('Rewards CardEnding 4417, due');
    expect(list).toHaveTextContent('in 5 days');
    expect(list).toHaveTextContent('$850.12');
    expect(list).not.toHaveTextContent('Travel Card');
    expect(screen.getByText(/One card has no due day yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add due days on Accounts' })).toHaveAttribute(
      'href',
      '/accounts',
    );
  });

  it('says what was moved into savings against what the plans need a month', async () => {
    const SAVINGS = 'acctSAVINGSAAAAAAAAAAA';
    const base = account(SAVINGS, 'depository', 100000);
    const savings = { ...base, plaid: { ...base.plaid, name: 'Savings', subtype: 'savings' } };
    const goal = {
      id: 'planHOUSEAAAAAAAAAAAAA',
      data: {
        type: 'goal',
        kind: 'house',
        name: 'House down payment',
        targetCents: 2_500_000,
        targetMonth: '2027-10',
        status: 'active',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    };
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: [...accounts, savings],
          transactions: [
            ...november,
            txn('txnINAAAAAAAAAAAAAAAAA', '2026-11-15', 300000, {
              accountId: SAVINGS,
              category: 'TRANSFER_IN',
            }),
            txn('txnOUTAAAAAAAAAAAAAAAA', '2026-11-18', -50000, {
              accountId: SAVINGS,
              category: 'TRANSFER_OUT',
            }),
            txn('txnINTERESTAAAAAAAAAAA', '2026-11-20', 1200, {
              accountId: SAVINGS,
              category: 'INCOME',
              categoryDetailed: 'INCOME_INTEREST_EARNED',
            }),
          ],
          budgets,
          plans: [goal],
        }),
      }),
    });
    renderScreen(<MonthTab view="budget" />);
    const list = await screen.findByRole('list', { name: 'Savings this month' });
    // $3,000 in less $500 out; the $12 of interest is apart. The $1,000 saved leaves $24,000 for
    // the house over 11 months: $2,182 a month.
    expect(list).toHaveTextContent('Moved to savings$2,500 of $2,182');
    expect(list).toHaveTextContent('$3,000 went in and $500 came out. Interest added $12 on top.');
    expect(list).toHaveTextContent('That covers what your plans need this month.');
  });

  it('invites setting limits when there are none, and saves them', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions: november }),
      }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<MonthTab view="budget" />);
    expect(
      await screen.findByText('Set a monthly budget to see what you can spend each day.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Set limits' }));
    await user.type(screen.getByLabelText('Food & drink'), '400');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2026-11',
      limits: { FOOD_AND_DRINK: 40000 },
    });
  });

  it('jumps to any of the last 24 months from the picker', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions: november, budgets }),
      }),
    });
    renderScreen(<MonthTab view="budget" />);
    const toggle = await screen.findByRole('button', { name: 'Pick a month' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // Focus starts on the open month.
    expect(screen.getByRole('button', { name: 'November 2026' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'December 2024' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'November 2024' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'October 2026' }));
    expect(screen.getByRole('heading', { level: 1, name: 'October' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Pick a month' })).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it('closes the picker with Escape, back on its button', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts, budgets }) }),
    });
    renderScreen(<MonthTab view="budget" />);
    const toggle = await screen.findByRole('button', { name: 'Pick a month' });
    await user.click(toggle);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Pick a month' })).toBeNull();
    expect(toggle).toHaveFocus();
  });

  it('keeps typed limits and explains a bad amount', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
    });
    renderScreen(<MonthTab view="budget" />);
    await user.click(await screen.findByRole('button', { name: 'Set limits' }));
    await user.type(screen.getByLabelText('Travel'), '12.345');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Check the amount for Travel');
    expect(screen.getByLabelText('Travel')).toHaveValue('12.345');
  });
});

describe('Transactions', () => {
  function setup(extra: Record<string, unknown> = {}) {
    return fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions: november }),
      }),
      'POST /api/edit/txn': () => ({ body: { ok: true } }),
      'POST /api/edit/rule-create': () => ({ body: { ok: true } }),
      ...extra,
    });
  }

  it('lists by date, newest first, with money in marked +', async () => {
    setup();
    renderScreen(<MonthTab view="transactions" />);
    expect(await screen.findByText('4 transactions')).toBeInTheDocument();
    const days = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(days).toEqual([
      'Saturday, November 21',
      'Friday, November 20',
      'Sunday, November 15',
      'Tuesday, November 10',
    ]);
    expect(screen.getByText('+$25.00')).toBeInTheDocument();
  });

  it('searches as you type', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.type(await screen.findByLabelText('Search'), 'amtrak');
    expect(screen.getByText('1 transaction')).toBeInTheDocument();
  });

  it('edits the category and notes from the sheet', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Amtrak/ }));
    const sheet = screen.getByRole('dialog', { name: 'Amtrak' });
    await user.selectOptions(within(sheet).getByLabelText('Category'), 'FOOD_AND_DRINK');
    await user.type(within(sheet).getByLabelText('Notes'), 'snacks on the train');
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/txn')?.body).toEqual({
      id: 'txnTRAVELAAAAAAAAAAAAA',
      category: 'FOOD_AND_DRINK',
      notes: 'snacks on the train',
      split: null,
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows what is left to assign while splitting, and blocks saving until it is $0.00', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Whole Foods.*−\$1,204\.00/ }));
    const sheet = screen.getByRole('dialog');
    await user.click(within(sheet).getByRole('button', { name: 'Split this charge' }));
    await user.type(within(sheet).getByLabelText('Part 1 amount'), '1000');
    expect(within(sheet).getByText(/Left to assign/)).toHaveTextContent('Left to assign: $204.00');
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Enter an amount above $0');
    await user.type(within(sheet).getByLabelText('Part 2 amount'), '204');
    expect(within(sheet).getByText(/Left to assign/)).toHaveTextContent('Left to assign: $0.00');
    await user.selectOptions(within(sheet).getByLabelText('Part 2 category'), 'TRAVEL');
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/txn')?.body).toMatchObject({
      split: [
        { category: 'FOOD_AND_DRINK', cents: -100000 },
        { category: 'TRAVEL', cents: -20400 },
      ],
    });
  });

  it('keeps edits when saving fails', async () => {
    const user = userEvent.setup();
    setup({
      'POST /api/edit/txn': () => ({
        status: 500,
        body: { error: 'Something went wrong. Try again.' },
      }),
    });
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Amtrak/ }));
    const sheet = screen.getByRole('dialog');
    await user.type(within(sheet).getByLabelText('Notes'), 'keep me');
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(within(sheet).getByLabelText('Notes')).toHaveValue('keep me');
  });

  it('makes a rule from the merchant and the chosen category', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Amtrak/ }));
    const sheet = screen.getByRole('dialog');
    await user.selectOptions(within(sheet).getByLabelText('Category'), 'TRAVEL');
    await user.click(within(sheet).getByRole('button', { name: 'Make a rule for Amtrak' }));
    expect(await within(sheet).findByText(/Rule saved/)).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/edit/rule-create')?.body).toEqual({
      field: 'merchant',
      op: 'equals',
      text: 'Amtrak',
      category: 'TRAVEL',
    });
  });

  it('keeps keyboard focus inside the sheet', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Amtrak/ }));
    const sheet = screen.getByRole('dialog');
    for (let i = 0; i < 12; i++) {
      await user.tab();
      expect(sheet).toContainElement(document.activeElement as HTMLElement);
    }
    await user.tab({ shift: true });
    expect(sheet).toContainElement(document.activeElement as HTMLElement);
  });

  it('closes the sheet with Escape', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<MonthTab view="transactions" />);
    await user.click(await screen.findByRole('button', { name: /Amtrak/ }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('More: rules and categories', () => {
  it('lists rules in order and moves one', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          rules: [
            {
              id: 'ruleAAAAAAAAAAAAAAAAAA',
              field: 'merchant',
              op: 'equals',
              text: 'Amtrak',
              category: 'TRAVEL',
              order: 0,
              createdAt: NOW.toISOString(),
            },
            {
              id: 'ruleBBBBBBBBBBBBBBBBBB',
              field: 'description',
              op: 'contains',
              text: 'SQ *',
              category: 'FOOD_AND_DRINK',
              order: 1,
              createdAt: NOW.toISOString(),
            },
          ],
        }),
      }),
      'POST /api/edit/rule-move': () => ({ body: { ok: true } }),
    });
    renderScreen(<RulesSection />);
    expect(await screen.findByText('Merchant is “Amtrak”: Travel')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: 'Move up: Description contains “SQ *”: Food & drink' }),
    );
    expect(calls.find((c) => c.route === 'POST /api/edit/rule-move')?.body).toEqual({
      id: 'ruleBBBBBBBBBBBBBBBBBB',
      direction: 'up',
    });
  });

  it('deletes a category only into one of the same kind', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'POST /api/edit/category-delete': () => ({ body: { ok: true } }),
    });
    renderScreen(<CategoriesSection />);
    await user.click(await screen.findByRole('button', { name: 'Delete Travel' }));
    const choices = screen.getByLabelText(/Move its charges/);
    expect(
      within(choices)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Food & drink', 'Other']);
    await user.click(screen.getByRole('button', { name: 'Delete Travel' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/category-delete')?.body).toEqual({
      key: 'TRAVEL',
      moveTo: 'FOOD_AND_DRINK',
    });
  });
});

describe('Insights', () => {
  const thirteen = [
    '2025-11',
    '2025-12',
    '2026-01',
    '2026-02',
    '2026-03',
    '2026-04',
    '2026-05',
    '2026-06',
    '2026-07',
    '2026-08',
    '2026-09',
    '2026-10',
    '2026-11',
  ];
  const history = [
    txn('txnNFLXAUGAAAAAAAAAAAA', '2026-08-15', -1599, {
      merchant: 'Netflix',
      category: 'ENTERTAINMENT',
    }),
    txn('txnNFLXSEPAAAAAAAAAAAA', '2026-09-15', -1599, {
      merchant: 'Netflix',
      category: 'ENTERTAINMENT',
    }),
    txn('txnNFLXOCTAAAAAAAAAAAA', '2026-10-15', -1599, {
      merchant: 'Netflix',
      category: 'ENTERTAINMENT',
    }),
    txn('txnNFLXNOVAAAAAAAAAAAA', '2026-11-15', -1599, {
      merchant: 'Netflix',
      category: 'ENTERTAINMENT',
    }),
    txn('txnSOFAAAAAAAAAAAAAAAA', '2026-11-18', -89900, {
      merchant: 'Sofa World',
      category: 'GENERAL_MERCHANDISE',
    }),
    txn('txnOCTFOODAAAAAAAAAAAA', '2026-10-05', -50000, { merchant: 'Whole Foods' }),
  ];
  // Answers with the months asked for, as the real API does.
  const setup = () =>
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? thirteen;
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            transactions: history,
            budgets: Object.fromEntries(months.map((m) => [m, {}])),
          }),
        };
      },
      'POST /api/edit/settings': () => ({ body: { ok: true } }),
    });

  it('reads out the selected month, and the keyboard moves it', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<InsightsPage />);
    const chart = await screen.findByRole('slider', { name: 'Spending by month' });
    // November: Netflix $15.99 + sofa $899 = $914.99, shown as whole dollars.
    expect(screen.getByText(/in November so far/)).toHaveTextContent('$915 in November so far.');
    chart.focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByText(/in October/)).toHaveTextContent('$516 in October.');
    expect(chart).toHaveAttribute('aria-valuetext', 'October 2026: $515.99');
  });

  it('breaks income down: take-home, by month with paydays, by source, and paychecks', async () => {
    const user = userEvent.setup();
    const pay = ['08-07', '08-21', '09-04', '09-18', '10-02', '10-16', '10-30', '11-13'].map(
      (d, i, all) =>
        txn(
          `txnPAY${String(i)}AAAAAAAAAAAAAAA`,
          `2026-${d}`,
          i === all.length - 1 ? 260_000 : 250_000,
          {
            name: 'ACME PAYROLL',
            category: 'INCOME',
            categoryDetailed: 'INCOME_SALARY',
          },
        ),
    );
    const interest = txn('txnINTERESTAAAAAAAAAAA', '2026-10-31', 1_234, {
      name: 'INTEREST PAID',
      category: 'INCOME',
      categoryDetailed: 'INCOME_INTEREST_EARNED',
    });
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? thirteen;
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            transactions: [...pay, interest],
            budgets: Object.fromEntries(months.map((m) => [m, {}])),
          }),
        };
      },
    });
    renderScreen(<InsightsPage />);
    expect(await screen.findByText(/Regular take-home is about/)).toHaveTextContent(
      'Regular take-home is about $5,417 a month, with each paycheck spread over the year.',
    );
    expect(screen.getByText(/so far brought in/)).toHaveTextContent(
      'November so far brought in $2,600, $2,600 of it from 1 paycheck.',
    );
    const chart = screen.getByRole('slider', { name: 'Income by month' });
    chart.focus();
    await user.keyboard('{ArrowLeft}');
    // October had 3 paydays where most months have 2, plus a little interest.
    expect(screen.getByText(/October brought in/)).toHaveTextContent(
      'October brought in $7,512, $7,500 of it from 3 paychecks.',
    );
    const sources = screen.getByRole('list', { name: 'Income by source' });
    expect(
      within(sources)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['ACME PAYROLL (paycheck)$20,100', 'Interest and dividends$12']);
    const paychecks = screen.getByRole('list', { name: 'Paychecks' });
    expect(paychecks).toHaveTextContent(
      '$2,500.00 every 2 weeks, about $5,417 a month. Next around November 27, 2026.',
    );
    expect(paychecks).toHaveTextContent(
      'The latest, on November 13, 2026, was $2,600.00: $100.00 more than usual.',
    );
  });

  it('lists recurring and unusual charges', async () => {
    setup();
    renderScreen(<InsightsPage />);
    const recurring = await screen.findByRole('list', { name: 'Recurring charges' });
    expect(recurring).toHaveTextContent('Netflix');
    expect(recurring).toHaveTextContent('Every month. Next around December 15.');
    const unusual = screen.getByRole('list', { name: 'Unusual charges' });
    expect(unusual).toHaveTextContent('Sofa World');
    expect(unusual).toHaveTextContent('First charge at this merchant');
  });

  it('sums the chosen period, and switches between presets', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<InsightsPage />);
    // Default: the last 6 months (June to November).
    expect(
      await screen.findByText('$1,463 spent over the last 6 months, about $244 a month.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '3 months' }));
    expect(screen.getByRole('button', { name: '3 months' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      await screen.findByText('$1,447 spent over the last 3 months, about $482 a month.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'This month' }));
    expect(await screen.findByText('$915 spent in November so far.')).toBeInTheDocument();
    expect(screen.getByText(/The months before are shown for comparison/)).toBeInTheDocument();
  });

  it('loads the year before any period, so recurring and unusual charges have history', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<InsightsPage />);
    await user.click(await screen.findByRole('button', { name: '3 months' }));
    await screen.findByText(/over the last 3 months/);
    const asked = calls
      .filter((c) => c.route === 'GET /api/data')
      .at(-1)
      ?.query.get('months');
    expect(asked?.split(',')).toEqual(thirteen);
  });

  it('takes a custom run of months, and explains a backwards one', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<InsightsPage />);
    await user.click(await screen.findByRole('button', { name: 'Custom' }));
    await user.selectOptions(screen.getByLabelText('From'), 'October 2026');
    await user.selectOptions(screen.getByLabelText('To'), 'August 2026');
    await user.click(screen.getByRole('button', { name: 'Show these months' }));
    expect(screen.getByText('The first month must come before the last.')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('From'), 'August 2026');
    await user.selectOptions(screen.getByLabelText('To'), 'October 2026');
    await user.click(screen.getByRole('button', { name: 'Show these months' }));
    expect(
      await screen.findByText('$548 spent from August to October, about $183 a month.'),
    ).toBeInTheDocument();
  });

  it("downloads the period's transactions as CSV", async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      blobs.push(b);
      return 'blob:https://app.test/csv';
    });
    URL.revokeObjectURL = vi.fn();
    setup();
    renderScreen(<InsightsPage />);
    await user.click(await screen.findByRole('button', { name: 'This month' }));
    await screen.findByText('$915 spent in November so far.');
    await user.click(screen.getByRole('button', { name: 'Download CSV' }));
    const text = await blobs[0]?.text();
    expect(text?.split('\r\n')).toEqual([
      'Date,Description,Account,Whose,Category,Amount,Pending,Notes',
      '2026-11-15,Netflix,Checking ending 0000,,Entertainment,-15.99,no,',
      '2026-11-18,Sofa World,Checking ending 0000,,General merchandise,-899,no,',
      '',
    ]);
  });

  it('saves the new-merchant threshold', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<InsightsPage />);
    const input = await screen.findByLabelText(/Flag a first charge/);
    await user.clear(input);
    await user.type(input, '500');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      unusualThresholdCents: 50000,
    });
  });
});

describe('Monthly summary', () => {
  const year = Array.from({ length: 13 }, (_, i) =>
    new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7),
  );
  const route = { path: '/summary/:month', url: '/summary/2026-11' };

  it('waits for the year of history, then states the month in a sentence and tables', async () => {
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          months: year,
          transactions: november,
          budgets: { '2026-11': { FOOD_AND_DRINK: 155000 } },
        }),
      }),
    });
    renderScreen(<SummaryPage />, route);
    const sheet = await screen.findByRole('article', { name: 'November 2026 summary' });
    // Income $4,000; spending $1,179 food + $210 travel = $1,389.
    expect(sheet).toHaveTextContent('You earned $4,000 and spent $1,389 so far, leaving $2,611.');
    const budget = within(sheet).getByRole('table', { name: 'Budget' });
    expect(within(budget).getByText('Food & drink').closest('tr')).toHaveTextContent(
      'Food & drink$1,179.00$1,550.00$371.00',
    );
    expect(within(budget).getByText('Total with limits').closest('tr')).toHaveTextContent(
      '$1,179.00$1,550.00$371.00',
    );
    expect(within(budget).getByText('Spending without a limit').closest('tr')).toHaveTextContent(
      '$210.00',
    );
    expect(sheet).toHaveTextContent('Rewards Card ending 4417$850.12 owed');
    expect(screen.getByRole('button', { name: 'Print or save as PDF' })).toBeInTheDocument();
    const asked = calls.filter((c) => c.route === 'GET /api/data');
    expect(asked.length).toBeGreaterThan(0);
  });

  it('prints with the browser', async () => {
    const user = userEvent.setup();
    const print = vi.fn();
    vi.stubGlobal('print', print);
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, months: year, transactions: november }),
      }),
    });
    renderScreen(<SummaryPage />, route);
    await screen.findByRole('article');
    await user.click(screen.getByRole('button', { name: 'Print or save as PDF' }));
    expect(print).toHaveBeenCalledOnce();
  });

  it('lays the budget out by kind from December 2026', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const months = Array.from({ length: 13 }, (_, i) =>
      new Date(Date.UTC(2025, 11 + i, 1)).toISOString().slice(0, 7),
    );
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          months,
          transactions: [
            txn('txnDECFOODAAAAAAAAAAAA', '2026-12-05', -41200, { merchant: 'Whole Foods' }),
            txn('txnDECRENTAAAAAAAAAAAA', '2026-12-02', -187500, {
              category: 'RENT_AND_UTILITIES',
              merchant: 'Landlord',
            }),
            txn('txnDECMEDAAAAAAAAAAAAA', '2026-12-09', -26500, {
              category: 'MEDICAL',
              merchant: 'Dentist',
            }),
            txn('txnDECFUNAAAAAAAAAAAAA', '2026-12-11', -3000, {
              category: 'ENTERTAINMENT',
              merchant: 'Cinema',
            }),
          ],
          budgets: {
            '2026-12': { FOOD_AND_DRINK: 60000, RENT_AND_UTILITIES: 180000, MEDICAL: 10000 },
          },
        }),
      }),
    });
    renderScreen(<SummaryPage />, { path: '/summary/:month', url: '/summary/2026-12' });
    const sheet = await screen.findByRole('article', { name: 'December 2026 summary' });
    expect(within(sheet).queryByRole('table', { name: 'Budget' })).not.toBeInTheDocument();
    const flexible = within(sheet).getByRole('table', { name: 'Flexible spending' });
    expect(within(flexible).getByText('Food & drink').closest('tr')).toHaveTextContent(
      'Food & drink$412.00$600.00$188.00',
    );
    expect(within(flexible).queryByText('Medical')).not.toBeInTheDocument();
    const bills = within(sheet).getByRole('table', { name: 'Bills' });
    expect(within(bills).getByText('Rent and utilities').closest('tr')).toHaveTextContent(
      'Rent and utilities$1,875.00$1,800.00$75.00 more',
    );
    // $100 set aside in December, $265 spent: no "over", just the difference.
    const setAsides = within(sheet).getByRole('table', { name: 'Set-asides' });
    expect(within(setAsides).getByText('Medical').closest('tr')).toHaveTextContent(
      'Medical$1,200.00$100.00$265.00$165.00 more than set aside',
    );
    expect(sheet).toHaveTextContent('Spending in categories with no amount set: $30.00.');
  });

  it('refuses a month that has not happened yet', () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }) });
    renderScreen(<SummaryPage />, { path: '/summary/:month', url: '/summary/2027-01' });
    expect(screen.getByText("There's no summary for that month.")).toBeInTheDocument();
  });
});

describe('More: your data', () => {
  const createObjectURL = vi.fn(() => 'blob:https://app.test/backup');
  beforeEach(() => {
    createObjectURL.mockClear();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = vi.fn();
  });

  it('nudges for a first backup, downloads it, and refreshes the reminder', async () => {
    const user = userEvent.setup();
    let backedUp: string | null = null;
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], lastBackupAt: backedUp }),
      }),
      'GET /api/download/backup': () => {
        backedUp = NOW.toISOString();
        return {
          body: { type: 'header' },
          headers: {
            'content-disposition':
              'attachment; filename="household-finance-backup-2026-11-23.jsonl"',
          },
        };
      },
    });
    renderScreen(<DataSection />);
    expect(await screen.findByText(/You haven't downloaded a backup yet\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Download encrypted backup' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Saved household-finance-backup-2026-11-23.jsonl.',
    );
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(await screen.findByText('Your last backup was today.')).toBeInTheDocument();
    expect(calls.filter((c) => c.route === 'GET /api/data').length).toBeGreaterThan(1);
  });

  it('stays quiet when the last backup is recent, and exports JSON', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'GET /api/download/export': () => ({
        body: { format: 'household-finance-export' },
        headers: {
          'content-disposition': 'attachment; filename="household-finance-export-2026-11-23.json"',
        },
      }),
    });
    renderScreen(<DataSection />);
    expect(await screen.findByText('Your last backup was 3 days ago.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export as JSON' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Saved household-finance-export-2026-11-23.json.',
    );
  });

  it('says so when a download stops part-way, instead of saving a short file', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('/api/data')) {
          return Promise.resolve(Response.json(dataBody({ banks: [bank()] })));
        }
        const body = new ReadableStream({
          pull(controller) {
            controller.error(new Error('aborted'));
          },
        });
        return Promise.resolve(new Response(body, { status: 200 }));
      }),
    );
    renderScreen(<DataSection />);
    await user.click(await screen.findByRole('button', { name: 'Download encrypted backup' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'The download stopped part-way. Try again.',
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

describe('Person switcher', () => {
  const people = { p1: 'Alex', p2: 'Sam' };
  const owned = [
    account(CHECKING, 'depository', 500000, { user: { hidden: false, owner: 'p1' } }),
    account(CARD, 'credit', 85012, { user: { hidden: false, owner: 'p2' } }),
  ];
  const mixed = [
    txn('txnRAYAAAAAAAAAAAAAAAAA', '2026-11-20', -12000, {
      accountId: CHECKING,
      merchant: 'Hardware',
    }),
    txn('txnTAYAAAAAAAAAAAAAAAAA', '2026-11-19', -4500, { accountId: CARD, merchant: 'Bookshop' }),
  ];

  afterEach(() => {
    localStorage.clear();
  });

  it('stays hidden until both names are set', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }) });
    renderScreen(
      <>
        <ViewSwitch />
        <AccountsPage />
      </>,
    );
    await screen.findByText(/Your net worth is/);
    expect(screen.queryByRole('group', { name: 'Whose money to show' })).toBeNull();
  });

  it("shows one person's accounts and transactions, and remembers the choice", async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts: owned, transactions: mixed, people }),
      }),
    });
    renderScreen(
      <>
        <ViewSwitch />
        <AccountsPage />
        <MonthTab view="transactions" />
      </>,
    );
    await user.click(await screen.findByRole('radio', { name: 'Sam' }));
    expect(await screen.findByText(/Sam's net worth is/)).toBeInTheDocument();
    expect(screen.queryByText('Checking')).toBeNull();
    expect(screen.getByText('Bookshop')).toBeInTheDocument();
    expect(screen.queryByText('Hardware')).toBeNull();
    expect(localStorage.getItem('household-view')).toBe('p2');

    await user.click(screen.getByRole('radio', { name: 'Combined' }));
    expect(await screen.findByText('Hardware')).toBeInTheDocument();
  });

  const byOwner = {
    '2026-11': {
      p1: { FOOD_AND_DRINK: 20000 },
      p2: { FOOD_AND_DRINK: 10000 },
      joint: { FOOD_AND_DRINK: 30000 },
    },
  };

  it("gives a person their own budget: own limits against own accounts' spending", async () => {
    const user = userEvent.setup();
    localStorage.setItem('household-view', 'p1');
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: owned,
          transactions: mixed,
          people,
          budgets: { '2026-11': { FOOD_AND_DRINK: 60000 } },
          budgetsByOwner: byOwner,
        }),
      }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<MonthTab view="budget" />);
    // Alex: $120 at the hardware store (food, by default here) of his own $200.
    const list = await screen.findByRole('list', { name: 'Spending by category' });
    expect(within(list).getByText('Food & drink').closest('li')).toHaveTextContent('$120 of $200');
    expect(screen.getByText(/spent of/)).toHaveTextContent(
      "$120 spent of $200 budgeted on Alex's accounts",
    );
    await user.click(screen.getByRole('button', { name: "Change Alex's limits" }));
    const food = screen.getByLabelText('Food & drink');
    expect(food).toHaveValue('200');
    await user.clear(food);
    await user.type(food, '250');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2026-11',
      owner: 'p1',
      limits: { FOOD_AND_DRINK: 25000 },
    });
  });

  it('adds the three budgets up in Combined, where the joint limits are changed', async () => {
    const user = userEvent.setup();
    const shared = account('acctJOINTAAAAAAAAAAAAA', 'depository', 100000, {
      user: { hidden: false, owner: 'joint' },
    });
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: [...owned, shared],
          transactions: mixed,
          people,
          budgets: { '2026-11': { FOOD_AND_DRINK: 60000 } },
          budgetsByOwner: byOwner,
        }),
      }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<MonthTab view="budget" />);
    const list = await screen.findByRole('list', { name: 'Spending by category' });
    expect(within(list).getByText('Food & drink').closest('li')).toHaveTextContent('$165 of $600');
    expect(screen.getByText(/Combined adds up/)).toHaveTextContent(
      "Combined adds up Alex's, Sam's and the joint limits",
    );
    expect(within(list).getByText('Food & drink').closest('li')).toHaveTextContent(
      'Limit: Alex $200, Sam $100 and joint $300',
    );
    await user.click(screen.getByRole('button', { name: 'Change joint limits' }));
    expect(screen.getByLabelText('Food & drink')).toHaveValue('300');
    await user.click(screen.getByRole('button', { name: 'Save limits' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2026-11',
      limits: { FOOD_AND_DRINK: 30000 },
    });
  });

  it("without a joint account, Combined is the two people's limits, with nothing joint to change", async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: owned,
          transactions: mixed,
          people,
          // The server leaves the old joint limits out of Combined: $200 + $100.
          budgets: { '2026-11': { FOOD_AND_DRINK: 30000 } },
          budgetsByOwner: byOwner,
        }),
      }),
    });
    renderScreen(<MonthTab view="budget" />);
    const list = await screen.findByRole('list', { name: 'Spending by category' });
    const line = within(list).getByText('Food & drink').closest('li');
    expect(line).toHaveTextContent('$165 of $300');
    expect(line).toHaveTextContent('Limit: Alex $200 and Sam $100');
    expect(screen.getByText(/Combined adds up/)).toHaveTextContent(
      "Combined adds up Alex's and Sam's limits. Each of you changes your own in your own view.",
    );
    expect(screen.queryByRole('button', { name: /joint limits/ })).not.toBeInTheDocument();
  });

  it('says whose yearly amounts make up a set-aside in Combined', async () => {
    vi.setSystemTime(new Date('2026-12-20T17:00:00Z'));
    const mine = { p1: { TRAVEL: 10000 }, p2: { TRAVEL: 5000 }, joint: {} };
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? [];
        return {
          body: dataBody({
            banks: [bank()],
            accounts: owned,
            months,
            people,
            budgets: Object.fromEntries(months.map((m) => [m, { TRAVEL: 15000 }])),
            budgetsByOwner: Object.fromEntries(months.map((m) => [m, mine])),
          }),
        };
      },
    });
    renderScreen(<MonthTab view="budget" />);
    const line = within(await screen.findByRole('list', { name: 'Set-asides' }))
      .getByText('Travel')
      .closest('li');
    // December 2026 is the first month: one twelfth so far.
    expect(line).toHaveTextContent('$150 in it now');
    expect(line).toHaveTextContent('$150 set aside so far this budget year, $0 spent');
    expect(line).toHaveTextContent('$1,800 a year, $150.00 added each month');
    expect(line).toHaveTextContent('A year: Alex $1,200 and Sam $600');
  });

  it("prints one person's summary with their own limits", async () => {
    localStorage.setItem('household-view', 'p2');
    const year = Array.from({ length: 13 }, (_, i) =>
      new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7),
    );
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: owned,
          transactions: mixed,
          people,
          months: year,
          budgets: { '2026-11': { FOOD_AND_DRINK: 155000 } },
          budgetsByOwner: byOwner,
        }),
      }),
    });
    renderScreen(<SummaryPage />, { path: '/summary/:month', url: '/summary/2026-11' });
    const sheet = await screen.findByRole('article', { name: "Sam's November 2026 summary" });
    const budget = within(sheet).getByRole('table', { name: 'Budget' });
    // Sam's own $100 food limit, not the household's $1,550.
    expect(within(budget).getByText('Food & drink').closest('tr')).toHaveTextContent(
      'Food & drink$45.00$100.00$55.00',
    );
  });

  it('asks whose each account is, and says how many are still unassigned', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts, people }) }),
      'POST /api/edit/account': () => ({ body: { ok: true } }),
    });
    renderScreen(<AccountsPage />);
    expect(
      await screen.findByText(/2 accounts have no owner yet, so they show only in Combined/),
    ).toBeInTheDocument();
    const [first] = screen.getAllByRole('combobox', { name: 'Whose account' });
    if (!first) throw new Error('no owner choice');
    await user.selectOptions(first, 'Joint');
    expect(calls.find((c) => c.route === 'POST /api/edit/account')?.body).toEqual({
      id: expect.any(String) as unknown,
      owner: 'joint',
    });
  });

  it('saves both names, and asks for both', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'POST /api/edit/settings': () => ({ body: { ok: true } }),
    });
    renderScreen(<PeopleSection />);
    await user.type(await screen.findByLabelText('First person'), 'Alex');
    await user.click(screen.getByRole('button', { name: 'Save names' }));
    expect(screen.getByRole('status')).toHaveTextContent('Enter both names.');
    await user.type(screen.getByLabelText('Second person'), 'Sam');
    await user.click(screen.getByRole('button', { name: 'Save names' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      people: { p1: 'Alex', p2: 'Sam' },
    });
  });
});

describe('Plans', () => {
  const created = '2026-11-01T00:00:00.000Z';
  const house = {
    id: 'planHOUSEAAAAAAAAAAAAA',
    data: {
      type: 'goal',
      kind: 'house',
      name: 'House down payment',
      targetCents: 6_000_000,
      targetMonth: '2028-11',
      status: 'active',
      createdAt: created,
    },
  };
  const promo = {
    id: 'planPROMOAAAAAAAAAAAAA',
    data: {
      type: 'promo',
      name: 'Card 0% APR',
      accountId: CARD,
      endDate: '2027-01-07',
      minimumCents: 3_500,
      status: 'active',
      createdAt: created,
    },
  };
  const bonus = {
    id: 'planBONUSAAAAAAAAAAAAA',
    data: {
      type: 'income',
      name: 'Year-end bonus',
      amountCents: 500_000,
      date: '2026-12-15',
      cadence: 'once',
      status: 'active',
      createdAt: created,
    },
  };

  it('invites the first plan when there are none', async () => {
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }) });
    renderScreen(<PlansPage />);
    expect(await screen.findByText("Plan what's coming.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a goal' })).toBeInTheDocument();
  });

  const savingsAccount = account('acctSAVINGSAAAAAAAAAAA', 'depository', 1_500_000, {
    plaid: {
      ...account('acctSAVINGSAAAAAAAAAAA', 'depository', 0).plaid,
      name: 'High Yield Savings',
      mask: '7777',
      subtype: 'savings',
      currentCents: 1_500_000,
    },
  });
  const accounts = [
    account(CHECKING, 'depository', 300_000),
    account(CARD, 'credit', 240_000),
    savingsAccount,
  ];

  it('fills the list soonest deadline first, uses the card balance, and totals income', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, plans: [house, promo, bonus] }),
      }),
    });
    renderScreen(<PlansPage />);
    // $15,000 of savings covers the card ($2,400, due first), then $12,600 of the house; the
    // remaining $47,400 over 24 months is $1,975 a month.
    expect(
      await screen.findByText('Save about $1,975 a month to cover everything in time.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your $15,000 in savings covers Card 0% APR and $12,600 of House down payment.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Card 0% APR: the 0% rate ends in 45 days, on January 7, 2027/),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'What your savings are for' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual([
      '1Card 0% APR',
      '2House down payment',
      'Everything else',
    ]);
    const [card, home, rest] = rows;
    expect(home).toHaveTextContent('Savings cover $12,600 of $60,000.');
    expect(home).toHaveTextContent('Save $1,975 a month to cover the rest by November 2028.');
    expect(card).toHaveTextContent('$2,400.00 on the card at 0% until January 7, 2027.');
    expect(card).toHaveTextContent(
      'Pay $1,200.00 a month to clear it in time (2 payments); the minimum is $35.00.',
    );
    expect(card).toHaveTextContent('Your savings could pay it off in one go.');
    expect(rest).toHaveTextContent('Nothing is left after everything above.');
    expect(screen.getByRole('button', { name: 'Move up: Card 0% APR' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move down: House down payment' })).toBeDisabled();
    expect(screen.getByText(/expected in the next 12 months/)).toHaveTextContent(
      '$5,000 expected in the next 12 months.',
    );
  });

  it('plans from regular take-home, not what happened to land', async () => {
    const pay = ['08-07', '08-21', '09-04', '09-18', '10-02', '10-16', '10-30', '11-13'].map(
      (d, i, all) =>
        txn(
          `txnPAY${String(i)}AAAAAAAAAAAAAAA`,
          `2026-${d}`,
          i === all.length - 1 ? 260_000 : 250_000,
          {
            name: 'ACME PAYROLL',
            category: 'INCOME',
            categoryDetailed: 'INCOME_SALARY',
          },
        ),
    );
    const spent = ['08-15', '09-15', '10-15'].map((d, i) =>
      txn(`txnSPENT${String(i)}AAAAAAAAAAAAA`, `2026-${d}`, -300_000),
    );
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          plans: [house],
          transactions: [...pay, ...spent],
          months: ['2026-08', '2026-09', '2026-10', '2026-11'],
        }),
      }),
    });
    renderScreen(<PlansPage />);
    // 26 paychecks of $2,500 a year is $5,417 a month, whichever months happen to get 3.
    expect(
      await screen.findByText(
        'Your regular take-home is about $5,417 a month. Over the last 3 months you spent about $3,000 a month, which leaves about $2,417 a month.',
      ),
    ).toBeInTheDocument();
    // The paychecks themselves are listed in Insights now.
    expect(screen.queryByRole('list', { name: 'Paychecks' })).not.toBeInTheDocument();
  });

  it('adds a goal, keeping what was typed when something is missing', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'POST /api/edit/plan-save': () => ({ body: { ok: true, id: 'planNEWAAAAAAAAAAAAAAA' } }),
    });
    renderScreen(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: 'Add a goal' }));
    const form = screen.getByRole('form', { name: 'New goal' });
    await user.type(within(form).getByLabelText('Name'), 'Wedding');
    await user.selectOptions(within(form).getByLabelText('Kind'), 'Wedding');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText('Enter the target.')).toBeInTheDocument();
    expect(within(form).getByLabelText('Name')).toHaveValue('Wedding');
    await user.type(within(form).getByLabelText('Target ($)'), '30,000');
    await user.selectOptions(within(form).getByLabelText('Target month'), 'October 2027');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/plan-save')?.body).toEqual({
      plan: {
        type: 'goal',
        kind: 'wedding',
        name: 'Wedding',
        status: 'active',
        targetCents: 3_000_000,
        targetMonth: '2027-10',
      },
    });
  });

  it('adds a promotion from the card, typing a balance only when part of it is on the offer', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }),
      'POST /api/edit/plan-save': () => ({ body: { ok: true, id: 'planNEWAAAAAAAAAAAAAAA' } }),
    });
    renderScreen(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: 'Add a 0% APR promotion' }));
    const form = screen.getByRole('form', { name: 'New 0% APR promotion' });
    await user.type(within(form).getByLabelText('Name'), 'Card 0%');
    await user.selectOptions(within(form).getByLabelText(/^Card/), 'Rewards Card ending 4417');
    expect(within(form).queryByLabelText(/Balance on/)).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText('0% rate ends on'), '2027-06-15');
    await user.click(
      within(form).getByRole('checkbox', {
        name: "Only part of the card's balance is on the 0% offer",
      }),
    );
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText('Enter the balance on the promotion.')).toBeInTheDocument();
    await user.click(
      within(form).getByRole('checkbox', {
        name: "Only part of the card's balance is on the 0% offer",
      }),
    );
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/plan-save')?.body).toEqual({
      plan: {
        type: 'promo',
        name: 'Card 0%',
        status: 'active',
        accountId: CARD,
        endDate: '2027-06-15',
      },
    });
  });

  it('counts savings accounts by default, and saves a change to which ones count', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, plans: [house] }),
      }),
      'POST /api/edit/account': () => ({ body: { ok: true } }),
    });
    renderScreen(<PlansPage />);
    const savings = await screen.findByRole('group', { name: 'Accounts that count as savings' });
    const boxes = within(savings).getAllByRole('checkbox');
    expect(
      boxes.map((b) => [b.parentElement?.textContent, (b as HTMLInputElement).checked]),
    ).toEqual([
      ['Checking ending 0000 ($3,000)', false],
      ['High Yield Savings ending 7777 ($15,000)', true],
    ]);
    await user.click(within(savings).getByRole('checkbox', { name: /Checking ending 0000/ }));
    expect(calls.find((c) => c.route === 'POST /api/edit/account')?.body).toEqual({
      id: CHECKING,
      savings: true,
    });
  });

  it('fills the household ranking, warns about a card left short, and saves a move', async () => {
    const user = userEvent.setup();
    let order = [house.id, promo.id];
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          plans: [house, promo],
          savingsOrders: { joint: order, p1: [], p2: [] },
        }),
      }),
      'POST /api/edit/settings': (body) => {
        order = (body as { savingsOrder: { ids: string[] } }).savingsOrder.ids;
        return { body: { ok: true } };
      },
    });
    renderScreen(<PlansPage />);
    // The house takes all $15,000; the card's $2,400 is left for its 2 payments.
    expect(
      await screen.findByText('Save about $3,075 a month to cover everything in time.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Your $15,000 in savings covers $15,000 of House down payment.'),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'What your savings are for' });
    expect(list).toHaveTextContent(
      '$2,400 short when its 0% ends on January 7, 2027, because House down payment is ranked above it. Move it up to cover it first.',
    );
    await user.click(screen.getByRole('button', { name: 'Move up: Card 0% APR' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      savingsOrder: { pool: 'joint', ids: [promo.id, house.id] },
    });
    // Back in its new place at the top, where Move up is off: focus is on its Move down.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Move down: Card 0% APR' })).toHaveFocus();
    });
    expect(
      screen.getByText(
        'Your $15,000 in savings covers Card 0% APR and $12,600 of House down payment.',
      ),
    ).toBeInTheDocument();
  });

  it("splits savings by whose they are: joint goals from both lists, a card from its owner's", async () => {
    const user = userEvent.setup();
    localStorage.removeItem('household-view');
    const savingsOf = (id: string, owner: 'p1' | 'p2', name: string, cents: number) =>
      account(id, 'depository', cents, {
        plaid: { ...account(id, 'depository', cents).plaid, name, subtype: 'savings' },
        user: { hidden: false, owner },
      });
    const trip = {
      id: 'planTRIPAAAAAAAAAAAAAA',
      data: {
        type: 'goal',
        kind: 'trip',
        name: 'Girls trip',
        targetCents: 100_000,
        owner: 'p2',
        status: 'active',
        createdAt: created,
      },
    };
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          people: { p1: 'Alex', p2: 'Sam' },
          accounts: [
            savingsOf('acctALXSAVAAAAAAAAAAAA', 'p1', 'Alex Savings', 1_000_000),
            savingsOf('acctSAMSAVAAAAAAAAAAAA', 'p2', 'Sam Savings', 600_000),
            account(CARD, 'credit', 240_000, { user: { hidden: false, owner: 'p1' } }),
          ],
          plans: [house, promo, trip],
        }),
      }),
      'POST /api/edit/settings': () => ({ body: { ok: true } }),
    });
    renderScreen(<PlansPage />);
    // Combined: the joint list (no joint accounts), and each person's list.
    expect(
      await screen.findByText(
        'No joint accounts count as savings, so joint goals are covered from each of your lists.',
      ),
    ).toBeInTheDocument();
    const joint = screen.getByRole('list', { name: 'What joint savings are for' });
    // Alex's $10,000 less his card's $2,400, and all of Sam's $6,000 (the house is first).
    expect(joint).toHaveTextContent("$7,600 from Alex's and $6,000 from Sam's.");
    expect(joint).toHaveTextContent(
      'Together, save $1,933 a month to cover the rest by November 2028.',
    );
    const alex = screen.getByRole('list', { name: "Alex's list" });
    expect(
      within(alex)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['1Card 0% APRCovered', '2House down payment$7,600 toward it']);
    const sam = screen.getByRole('list', { name: "Sam's list" });
    expect(sam).not.toHaveTextContent('Card 0% APR');
    expect(sam).toHaveTextContent('Girls trip$0 of $1,000');

    // Alex's view: his list only, his savings, and the joint need apart from his own.
    await user.click(screen.getByRole('button', { name: "Change Alex's list" }));
    expect(await screen.findByText('Your own items are covered in time.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Your $10,000 in savings covers Card 0% APR and $7,600 of House down payment.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Joint goals need about/)).toHaveTextContent(
      'Joint goals need about $1,933 a month more, from the two of you together.',
    );
    const list = screen.getByRole('list', { name: 'What your savings are for' });
    expect(list).not.toHaveTextContent('Girls trip');
    // A joint goal leads with his own part, and the bar keeps Sam's apart from his.
    expect(list).toHaveTextContent(
      "Your savings put $7,600 toward it. With Sam's $6,000, $13,600 of $60,000 is covered. Together, save $1,933 a month to cover the rest by November 2028.",
    );
    expect(list).not.toHaveTextContent("from Sam's");
    expect(
      within(list).getByRole('img', { name: '23% covered by savings, 13% by yours' }),
    ).toBeInTheDocument();
    // A 0% card has a bar too: how much of its balance savings cover.
    expect(within(list).getByRole('img', { name: '100% covered by savings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move up: House down payment' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      savingsOrder: { pool: 'p1', ids: [house.id, promo.id] },
    });
  });

  it('puts a new emergency fund at the top, and leaves the rest as everything else', async () => {
    const rainyDay = {
      id: 'planRAINYAAAAAAAAAAAAA',
      data: {
        type: 'goal',
        kind: 'emergency',
        name: 'Emergency fund',
        targetCents: 1_000_000,
        status: 'active',
        createdAt: created,
      },
    };
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          plans: [promo, rainyDay],
          savingsOrders: { joint: [promo.id], p1: [], p2: [] },
        }),
      }),
    });
    renderScreen(<PlansPage />);
    const list = await screen.findByRole('list', { name: 'What your savings are for' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual([
      '1Emergency fund',
      '2Card 0% APR',
      'Everything else',
    ]);
    expect(rows[0]).toHaveTextContent('Your savings cover all $10,000.');
    expect(rows[2]).toHaveTextContent('$2,600 of your savings is left after everything above.');
  });

  it('lists expected costs apart from savings, and adds one with its budget line', async () => {
    const user = userEvent.setup();
    const refill = {
      id: 'planREFILLAAAAAAAAAAAA',
      data: {
        type: 'cost',
        name: 'Refill',
        amountCents: 50_000,
        date: '2026-12-10',
        cadence: 'quarterly',
        category: 'OTHER',
        status: 'active',
        createdAt: created,
      },
    };
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], plans: [refill] }) }),
      'POST /api/edit/plan-save': () => ({ body: { ok: true, id: 'planNEWAAAAAAAAAAAAAAA' } }),
    });
    renderScreen(<PlansPage />);
    const list = await screen.findByRole('list', { name: 'Expected costs' });
    expect(list).toHaveTextContent('$500, every 3 months, next on December 10, 2026.');
    expect(list).toHaveTextContent('Other.');
    expect(screen.getByText('$2,000').parentElement).toHaveTextContent(
      '$2,000 expected in the next 12 months.',
    );

    await user.click(screen.getByRole('button', { name: 'Add an expected cost' }));
    const form = screen.getByRole('form', { name: 'New expected cost' });
    await user.type(within(form).getByLabelText('Name'), 'Car insurance');
    await user.type(within(form).getByLabelText('Amount ($)'), '900');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(within(form).getByText("Enter when it's due.")).toBeInTheDocument();
    await user.selectOptions(within(form).getByLabelText('Repeats'), 'Every 6 months');
    await user.type(within(form).getByLabelText('Next due on'), '2027-02-01');
    await user.selectOptions(within(form).getByLabelText(/^Category/), 'Travel');
    expect(within(form).queryByRole('option', { name: 'Income' })).not.toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/plan-save')?.body).toEqual({
      plan: {
        type: 'cost',
        name: 'Car insurance',
        status: 'active',
        amountCents: 90_000,
        date: '2027-02-01',
        cadence: 'semiannual',
        category: 'TRAVEL',
      },
    });
  });

  it('marks a plan done, and deletes only after a second tap', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], plans: [bonus] }) }),
      'POST /api/edit/plan-save': () => ({ body: { ok: true, id: bonus.id } }),
      'POST /api/edit/plan-delete': () => ({ body: { ok: true } }),
    });
    renderScreen(<PlansPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit Year-end bonus' }));
    let form = screen.getByRole('form', { name: 'Edit Year-end bonus' });
    await user.selectOptions(within(form).getByLabelText('Status'), 'Done');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/plan-save')?.body).toMatchObject({
      id: bonus.id,
      plan: { status: 'done', amountCents: 500_000, date: '2026-12-15', cadence: 'once' },
    });

    await user.click(await screen.findByRole('button', { name: 'Edit Year-end bonus' }));
    form = screen.getByRole('form', { name: 'Edit Year-end bonus' });
    await user.click(within(form).getByRole('button', { name: 'Delete' }));
    expect(calls.some((c) => c.route === 'POST /api/edit/plan-delete')).toBe(false);
    await user.click(within(form).getByRole('button', { name: 'Delete for good' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/plan-delete')?.body).toEqual({
      id: bonus.id,
    });
  });
});

describe('Month tab: budget lines and subtabs', () => {
  const budgets = { '2026-10': { FOOD_AND_DRINK: 155000 }, '2026-11': { FOOD_AND_DRINK: 155000 } };
  const october = [
    txn('txnOCTOBERAAAAAAAAAAAA', '2026-10-12', -4200, { merchant: 'Farmers market' }),
  ];

  /** A fake API that keeps edits, as the real one does, so a reload shows them. */
  function liveApi() {
    let transactions = [...november, ...october];
    return fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions, budgets }),
      }),
      'POST /api/edit/txn': (body) => {
        const edit = body as { id: string; notes: string | null };
        transactions = transactions.map((t) =>
          t.id === edit.id
            ? {
                ...t,
                data: {
                  ...t.data,
                  user: { ...t.data.user, ...(edit.notes ? { notes: edit.notes } : {}) },
                },
              }
            : t,
        );
        return { body: { ok: true } };
      },
    });
  }

  function renderTab(url = '/') {
    return render(
      <MemoryRouter initialEntries={[url]}>
        <DataProvider>
          <ViewProvider>
            <Routes>
              <Route path="/" element={<MonthTab view="budget" />} />
              <Route path="/transactions" element={<MonthTab view="transactions" />} />
            </Routes>
          </ViewProvider>
        </DataProvider>
      </MemoryRouter>,
    );
  }

  it('opens a budget line into the transactions that add up to it', async () => {
    const user = userEvent.setup();
    liveApi();
    renderTab();
    const line = await screen.findByRole('button', { name: /Food & drink/ });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    await user.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'true');
    const list = screen.getByRole('list', { name: 'Food & drink transactions' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('$25.00 back'),
      expect.stringContaining('$1,204.00'),
    ]);
    // The same $1,179 the line shows: $1,204 spent, less the $25 refund.
    expect(screen.getByText(/These add up to/)).toHaveTextContent('These add up to $1,179.00.');
    expect(line).toHaveTextContent('$1,179 of $1,550');
  });

  it('opens unbudgeted spending into its transactions too', async () => {
    const user = userEvent.setup();
    liveApi();
    renderTab();
    await user.click(await screen.findByRole('button', { name: /Unbudgeted spending/ }));
    const list = screen.getByRole('list', { name: 'Unbudgeted spending transactions' });
    expect(within(list).getByText('Amtrak')).toBeInTheDocument();
  });

  it('a note added from a budget line is the same note on the Transactions subtab', async () => {
    const user = userEvent.setup();
    const { calls } = liveApi();
    renderTab();
    await user.click(await screen.findByRole('button', { name: /Food & drink/ }));
    const list = screen.getByRole('list', { name: 'Food & drink transactions' });
    await user.click(within(list).getByRole('button', { name: /1,204/ }));
    const sheet = screen.getByRole('dialog', { name: 'Whole Foods' });
    await user.type(within(sheet).getByLabelText('Notes'), 'party supplies');
    await user.click(within(sheet).getByRole('button', { name: 'Save changes' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/txn')?.body).toMatchObject({
      id: 'txnGROCERYAAAAAAAAAAAA',
      notes: 'party supplies',
    });
    // The line's list shows it after the reload...
    expect(await screen.findByText('Note: party supplies')).toBeInTheDocument();
    // ...and so does the Transactions subtab, from the same data.
    await user.click(screen.getByRole('link', { name: 'Transactions' }));
    const row = await screen.findByRole('button', { name: /Whole Foods.*Has a note/ });
    await user.click(row);
    expect(
      within(screen.getByRole('dialog', { name: 'Whole Foods' })).getByLabelText('Notes'),
    ).toHaveValue('party supplies');
  });

  it('keeps the chosen month when switching subtabs', async () => {
    const user = userEvent.setup();
    liveApi();
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Previous month, October' }));
    expect(screen.getByRole('heading', { level: 1, name: 'October' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Transactions' }));
    expect(screen.getByRole('heading', { level: 1, name: 'October' })).toBeInTheDocument();
    expect(await screen.findByText('Farmers market')).toBeInTheDocument();
    expect(screen.queryByText('Amtrak')).toBeNull();
    expect(screen.getByRole('link', { name: 'Transactions' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('Accounts added by hand', () => {
  const loan = account('manualLOANAAAAAAAAAAA', 'loan', 2_345_600, {
    itemId: 'manual',
    plaid: {
      name: 'Edfinancial student loans',
      officialName: null,
      mask: null,
      type: 'loan',
      subtype: 'student',
      currentCents: 2_345_600,
      availableCents: null,
      limitCents: null,
      currency: 'USD',
    },
    user: { hidden: false, owner: 'p1' },
    manual: {
      updatedAt: '2026-09-30T12:00:00.000Z',
      aprBps: 545,
      minimumCents: 28_000,
      dueDay: 12,
    },
  });

  it('lists a hand-typed loan with its terms, counts it as owed, and nudges for a stale balance', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts: [...accounts, loan] }),
      }),
    });
    renderScreen(<AccountsPage />);
    const list = await screen.findByRole('list', { name: 'Accounts added by hand' });
    expect(list).toHaveTextContent('Edfinancial student loans');
    expect(list).toHaveTextContent('$23,456.00 owed');
    expect(list).toHaveTextContent('Student loan');
    expect(list).toHaveTextContent('5.45% interest. $280.00 a month, due on the 12th.');
    expect(list).toHaveTextContent(
      'Balance set September 30. Update it from your latest statement.',
    );
    // $5,000 checking, less $850.12 on the card and $23,456 on the loan.
    expect(screen.getByText(/net worth is/)).toHaveTextContent('−$19,306');
  });

  it('adds a loan from the form', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, people: { p1: 'Alex', p2: 'Sam' } }),
      }),
      'POST /api/edit/manual-save': () => ({ body: { ok: true, id: 'manualNEWAAAAAAAAAAAA' } }),
    });
    renderScreen(<AccountsPage />);
    await user.click(await screen.findByRole('button', { name: 'Add an account by hand' }));
    const form = screen.getByRole('form', { name: 'Add an account by hand' });
    await user.type(within(form).getByLabelText('Name'), 'Edfinancial student loans');
    await user.type(within(form).getByLabelText('Balance owed today ($)'), '23,456');
    await user.type(within(form).getByLabelText('Interest rate (%, optional)'), '5.45%');
    await user.type(within(form).getByLabelText('Monthly payment ($, optional)'), '280');
    await user.selectOptions(within(form).getByLabelText('Due each month on (optional)'), 'Day 12');
    await user.selectOptions(within(form).getByLabelText('Whose account'), 'Alex');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/manual-save')?.body).toEqual({
      name: 'Edfinancial student loans',
      kind: 'student',
      balanceCents: 2_345_600,
      aprBps: 545,
      minimumCents: 28_000,
      dueDay: 12,
      owner: 'p1',
    });
  });

  it('explains a rate it cannot read, keeping what was typed', async () => {
    const user = userEvent.setup();
    fakeApi({ 'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts }) }) });
    renderScreen(<AccountsPage />);
    await user.click(await screen.findByRole('button', { name: 'Add an account by hand' }));
    const form = screen.getByRole('form', { name: 'Add an account by hand' });
    await user.type(within(form).getByLabelText('Name'), 'Loan');
    await user.type(within(form).getByLabelText('Balance owed today ($)'), '1000');
    await user.type(within(form).getByLabelText('Interest rate (%, optional)'), 'five');
    await user.click(within(form).getByRole('button', { name: 'Save' }));
    expect(
      within(form).getByText('Enter the interest rate as a percent, like 5.45.'),
    ).toBeInTheDocument();
    expect(within(form).getByLabelText('Name')).toHaveValue('Loan');
  });
});

describe('More follows the person switcher', () => {
  it("lists only the banks holding that person's accounts, and says the rest is shared", async () => {
    const user = userEvent.setup();
    const alexs = accounts.map((a) => ({ ...a, user: { hidden: false, owner: 'p1' as const } }));
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts: alexs,
          people: { p1: 'Alex', p2: 'Sam' },
        }),
      }),
    });
    renderScreen(
      <>
        <ViewSwitch />
        <MorePage />
      </>,
    );
    expect(await screen.findByRole('list', { name: 'Linked banks' })).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Sam' }));
    expect(screen.queryByRole('list', { name: 'Linked banks' })).toBeNull();
    expect(
      screen.getByText(/None of the linked banks hold Sam's accounts yet/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Everything else on this page is shared by both of you/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Alex' }));
    expect(screen.getByRole('list', { name: 'Linked banks' })).toHaveTextContent(
      'First Platypus Bank',
    );
  });
});

describe('Log subtab', () => {
  const created = '2026-11-02T00:00:00.000Z';
  const raise = {
    id: 'logRAISEAAAAAAAAAAAAAA',
    data: {
      type: 'income',
      date: '2026-11-15',
      text: 'Raise at work',
      amountCents: 600_000,
      owner: 'p1',
      createdAt: created,
    },
  };
  const noted = txn(
    'txnNOTEDAAAAAAAAAAAAAA',
    '2026-11-12',
    -6400,
    {
      merchant: 'Hardware store',
      category: 'GENERAL_MERCHANDISE',
    },
    { notes: 'Shelves for the nursery' },
  );
  const goal = {
    id: 'planHOUSEAAAAAAAAAAAAA',
    data: {
      type: 'goal',
      kind: 'house',
      name: 'House',
      targetCents: 6_000_000,
      status: 'active',
      // 10 pm in New York on November 3, already November 4 in UTC.
      createdAt: '2026-11-04T03:00:00.000Z',
    },
  };

  function setup() {
    return fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? ['2026-10', '2026-11'];
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            transactions: [...november, noted],
            log: [raise],
            plans: [goal],
            people: { p1: 'Alex', p2: 'Sam' },
          }),
        };
      },
      'POST /api/edit/log-save': () => ({ body: { ok: true, id: 'logNEWAAAAAAAAAAAAAAAA' } }),
    });
  }

  it("puts the month's log, noted transactions and new plans on one timeline", async () => {
    setup();
    renderScreen(<MonthTab view="log" />);
    expect(await screen.findByText('Raise at work')).toBeInTheDocument();
    expect(screen.getByText('Income change')).toBeInTheDocument();
    expect(screen.getByText('$6,000 a year')).toBeInTheDocument();
    expect(screen.getByText('Alex.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Note on Hardware store/ })).toHaveTextContent(
      'Shelves for the nursery',
    );
    expect(
      screen.getByRole('link', { name: 'Plan added: House (house goal)' }),
    ).toBeInTheDocument();
    // Newest first.
    const days = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(days).toEqual(['Sunday, November 15', 'Thursday, November 12', 'Tuesday, November 3']);
  });

  it('opens a noted transaction in the same edit sheet as everywhere else', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<MonthTab view="log" />);
    await user.click(await screen.findByRole('button', { name: /Note on Hardware store/ }));
    const sheet = screen.getByRole('dialog', { name: 'Hardware store' });
    expect(within(sheet).getByLabelText('Notes')).toHaveValue('Shelves for the nursery');
  });

  it('adds an entry', async () => {
    const user = userEvent.setup();
    const { calls } = setup();
    renderScreen(<MonthTab view="log" />);
    await user.click(await screen.findByRole('button', { name: 'Add to the log' }));
    const form = screen.getByRole('form', { name: 'Add to the log' });
    await user.click(within(form).getByRole('radio', { name: 'Big purchase' }));
    await user.type(within(form).getByLabelText('Amount ($, optional)'), '1,250');
    await user.type(within(form).getByLabelText('In your words'), 'New laptop for work');
    await user.selectOptions(within(form).getByLabelText('Whose'), 'Sam');
    await user.click(within(form).getByRole('button', { name: 'Add to log' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/log-save')?.body).toEqual({
      entry: {
        type: 'purchase',
        date: '2026-11-23',
        text: 'New laptop for work',
        amountCents: 125_000,
        owner: 'p2',
      },
    });
  });

  it('compares the weeks before an entry with the weeks from it on, per week', async () => {
    const user = userEvent.setup();
    setup();
    renderScreen(<MonthTab view="log" />);
    await user.click(await screen.findByRole('button', { name: 'Compare' }));
    const table = await screen.findByRole('table');
    // Before (Oct 18 to Nov 14): $210 of travel and $64 of shelves over 4 weeks.
    // After (Nov 15 to 23, 9 days): $1,179 of food and $4,000 of pay.
    expect(within(table).getByRole('row', { name: /Spent/ })).toHaveTextContent('Spent$69$917');
    expect(within(table).getByRole('row', { name: /Came in/ })).toHaveTextContent(
      'Came in$0$3,111',
    );
    expect(within(table).getByRole('row', { name: /Left over/ })).toHaveTextContent(
      'Left over\u2212$69$2,194',
    );
    expect(screen.getByText(/The after side has 9 days so far, not 28/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '8 weeks' }));
    expect(screen.getByRole('button', { name: '8 weeks' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/The after side has 9 days so far, not 56/)).toBeInTheDocument();
  });
});

describe('A person with no accounts yet', () => {
  const people = { p1: 'Alex', p2: 'Sam' };

  it('says so on Month and Insights instead of showing $0', async () => {
    localStorage.setItem('household-view', 'p1');
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, transactions: november, people }),
      }),
    });
    renderScreen(
      <>
        <MonthTab view="budget" />
        <InsightsPage />
      </>,
    );
    const notes = await screen.findAllByText("No accounts are marked as Alex's yet.");
    expect(notes).toHaveLength(2);
    expect(screen.queryByText(/Alex has spent/)).toBeNull();
    expect(
      screen.getAllByRole('link', { name: 'Choose whose accounts are whose' })[0],
    ).toHaveAttribute('href', '/accounts');
  });

  it('marks every unassigned account in one tap', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts, people }) }),
      'POST /api/edit/account': () => ({ body: { ok: true } }),
    });
    renderScreen(<AccountsPage />);
    await user.click(await screen.findByRole('button', { name: "All Alex's" }));
    await vi.waitFor(() => {
      expect(calls.filter((c) => c.route === 'POST /api/edit/account')).toHaveLength(2);
    });
    expect(calls.filter((c) => c.route === 'POST /api/edit/account').map((c) => c.body)).toEqual([
      { id: CHECKING, owner: 'p1' },
      { id: CARD, owner: 'p1' },
    ]);
  });
});

const reportContent = {
  kind: 'weekly',
  title: 'Week of November 17',
  headline: 'A calm week, with groceries running high.',
  summary: 'You spent $1,065 across 23 charges.',
  sections: [
    {
      heading: 'Groceries',
      status: 'act',
      paragraphs: ['Groceries ran $430 against a usual $310.'],
    },
    { heading: 'Bills', status: 'good', paragraphs: ['Every bill was paid on time.'] },
  ],
  steps: [
    { id: 'plan-meals', text: 'Plan meals for next week.', why: 'Groceries were 39% over.' },
    { id: 'check-sub', text: 'Check the streaming charge.' },
  ],
  explanations: [
    {
      title: 'Hosting Thanksgiving',
      likelihood: 'supported',
      evidence: 'The Log says you hosted.',
      against: 'Nothing.',
      check: 'Next week should drop back.',
    },
  ],
  questions: ['Should the grocery budget rise in December?'],
  sinceLast: [{ item: 'Cancel the gym', status: 'done', note: 'No charge this week.' }],
  gaps: ['Cash spending is not in the data.'],
};

function reportRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    data: {
      content: reportContent,
      period: { from: '2026-11-17', to: '2026-11-23' },
      unverified: [],
      decisions: {},
      createdAt: '2026-11-23T12:00:00.000Z',
      ...overrides,
    },
  };
}

describe('Review', () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:https://app.test/facts');
    URL.revokeObjectURL = vi.fn();
  });

  it('explains how to get a first report, and downloads the data for it', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'GET /api/download/report-facts': () => ({
        body: { kind: 'monthly' },
        headers: {
          'content-disposition': 'attachment; filename="report-data-monthly-2026-11-23.json"',
        },
      }),
    });
    renderScreen(<ReviewPage />);
    expect(await screen.findByText('No weekly optimization report yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Monthly strategy' }));
    expect(screen.getByRole('button', { name: 'Monthly strategy' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Download monthly data' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Saved report-data-monthly-2026-11-23.json.',
    );
    expect(calls.find((c) => c.route === 'GET /api/download/report-facts')?.query.get('kind')).toBe(
      'monthly',
    );
  });

  it('shows the latest report, flags numbers it could not check, and records a decision', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          reports: [reportRow('reportAAAAAAAAAAAAAAAA', { unverified: ['310'] })],
        }),
      }),
      'POST /api/edit/report-decision': () => ({ body: { ok: true } }),
    });
    renderScreen(<ReviewPage />);
    expect(await screen.findByRole('heading', { name: 'Week of November 17' })).toBeInTheDocument();
    expect(
      screen.getByText(/couldn't be matched to the data it was written from: 310/),
    ).toBeInTheDocument();
    expect(screen.getByText('Worth acting on')).toBeInTheDocument();
    expect(screen.getByText('On track')).toBeInTheDocument();
    expect(screen.getByText('Cash spending is not in the data.')).toBeInTheDocument();
    const step = screen.getByText('1. Plan meals for next week.').closest('li');
    if (!step) throw new Error('no step');
    await user.click(within(step).getByRole('button', { name: 'We did this' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/report-decision')?.body).toEqual({
      id: 'reportAAAAAAAAAAAAAAAA',
      stepId: 'plan-meals',
      decision: 'done',
    });
  });

  it('uploads a report and says whether every number checked out', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
      'POST /api/edit/report-save': () => ({
        body: { ok: true, id: 'reportNEWAAAAAAAAAAAAA', unverified: [] },
      }),
    });
    renderScreen(<ReviewPage />);
    const upload = await screen.findByLabelText('Upload a report');
    const body = { report: reportContent, facts: { kind: 'weekly' } };
    await user.upload(
      upload,
      new File([JSON.stringify(body)], 'r.json', { type: 'application/json' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Report saved. Every number in it matches the data.',
    );
    expect(calls.find((c) => c.route === 'POST /api/edit/report-save')?.body).toEqual(body);
  });

  it('refuses a file that is not JSON without calling the server', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()] }) }),
    });
    renderScreen(<ReviewPage />);
    await user.upload(
      await screen.findByLabelText('Upload a report'),
      new File(['not json'], 'r.json', { type: 'application/json' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent("it isn't JSON");
    expect(calls.some((c) => c.route === 'POST /api/edit/report-save')).toBe(false);
  });

  it('shows an uploaded monthly report even while Weekly is picked', async () => {
    const user = userEvent.setup();
    const monthly = { ...reportContent, kind: 'monthly', title: 'October 2026' };
    let saved = false;
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          reports: saved ? [reportRow('reportNEWAAAAAAAAAAAAA', { content: monthly })] : [],
        }),
      }),
      'POST /api/edit/report-save': () => {
        saved = true;
        return { body: { ok: true, id: 'reportNEWAAAAAAAAAAAAA', unverified: [] } };
      },
    });
    renderScreen(<ReviewPage />);
    await user.upload(
      await screen.findByLabelText('Upload a report'),
      new File([JSON.stringify({ report: monthly, facts: { kind: 'monthly' } })], 'r.json', {
        type: 'application/json',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'October 2026' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Monthly strategy' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it("offers a set-aside by the year and a bill as what's expected, and saves the monthly amounts", async () => {
    const user = userEvent.setup();
    const monthly = {
      ...reportContent,
      kind: 'monthly',
      title: 'December 2026',
      budgetChanges: [
        {
          owner: 'p2',
          category: 'MEDICAL',
          limitCents: 8_333,
          yearlyCents: 100_000,
          why: 'It ran under.',
        },
        { owner: 'joint', category: 'RENT_AND_UTILITIES', limitCents: 410_000, why: 'Rent rose.' },
      ],
    };
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          people: { p1: 'Alex', p2: 'Sam' },
          months: ['2026-11', '2027-02'],
          budgetsByOwner: {
            '2027-02': {
              p1: {},
              p2: { MEDICAL: 30_000, FOOD_AND_DRINK: 40_000 },
              joint: { RENT_AND_UTILITIES: 400_000 },
            },
          },
          reports: [
            reportRow('reportAAAAAAAAAAAAAAAA', { content: monthly, budgetMonth: '2027-02' }),
          ],
        }),
      }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<ReviewPage />);
    await user.click(await screen.findByRole('button', { name: 'Monthly strategy' }));
    const section = await screen.findByRole('region', { name: 'Budget changes' });
    expect(section).toHaveTextContent('weighed against your take-home and your saving target');
    const medical = within(section).getByText("Sam's Medical").closest('li');
    expect(medical).toHaveTextContent('$1,000 a year');
    expect(medical).toHaveTextContent('$83.33 added each month. $3,600 a year now.');
    const rent = within(section).getByText('Joint Rent and utilities').closest('li');
    expect(rent).toHaveTextContent('$4,100 expected a month');
    expect(rent).toHaveTextContent('$4,000 expected a month now.');
    await user.click(
      within(section).getByRole('button', {
        name: "Use $1,000 a year for Sam's Medical from February",
      }),
    );
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2027-02',
      owner: 'p2',
      limits: { MEDICAL: 8_333, FOOD_AND_DRINK: 40_000 },
    });
  });

  describe('a weekly report with moves', () => {
    const KEY = 'reportAAAAAAAAAAAAAAAA:p2:OTHER:FOOD_AND_DRINK';
    const weekly = {
      ...reportContent,
      budgetMoves: [
        { owner: 'p2', from: 'OTHER', to: 'FOOD_AND_DRINK', cents: 6_000, why: 'Other has room.' },
      ],
    };
    const body = (budgetMonth: string, made: boolean) =>
      dataBody({
        banks: [bank()],
        people: { p1: 'Alex', p2: 'Sam' },
        months: ['2026-12', '2027-01'],
        budgetsByOwner: {
          [budgetMonth]: {
            p1: {},
            p2: made
              ? { FOOD_AND_DRINK: 26_000, OTHER: 9_000 }
              : { FOOD_AND_DRINK: 20_000, OTHER: 15_000 },
            joint: {},
          },
        },
        budgetMoves: made
          ? {
              [budgetMonth]: {
                p1: [],
                p2: [{ key: KEY, from: 'OTHER', to: 'FOOD_AND_DRINK', cents: 6_000 }],
                joint: [],
              },
            }
          : {},
        reports: [reportRow('reportAAAAAAAAAAAAAAAA', { content: weekly, budgetMonth })],
      });

    it('makes a move for this month, saying what each line goes to', async () => {
      vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
      const user = userEvent.setup();
      let made = false;
      const { calls } = fakeApi({
        'GET /api/data': () => ({ body: body('2027-01', made) }),
        'POST /api/edit/budget-move': () => {
          made = true;
          return { body: { ok: true } };
        },
      });
      renderScreen(<ReviewPage />);
      const section = await screen.findByRole('region', { name: 'Budget moves' });
      expect(section).toHaveTextContent('for the rest of January only');
      const item = within(section).getByText("Sam's Other to Food & drink").closest('li');
      expect(item).toHaveTextContent(
        'Other would go from $150 to $90, and Food & drink from $200 to $260.',
      );
      await user.click(
        within(section).getByRole('button', {
          name: "Move $60 from Sam's Other to Food & drink for January",
        }),
      );
      expect(calls.find((c) => c.route === 'POST /api/edit/budget-move')?.body).toEqual({
        month: '2027-01',
        owner: 'p2',
        add: { key: KEY, from: 'OTHER', to: 'FOOD_AND_DRINK', cents: 6_000 },
      });
      expect(await within(section).findByText('Moved for January.')).toBeInTheDocument();
      expect(section).toHaveTextContent('Other is $90 and Food & drink is $260 for January.');
      expect(within(section).queryByRole('button')).toBeNull();
    });

    it("shows the server's reason when a move no longer fits", async () => {
      vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
      const user = userEvent.setup();
      fakeApi({
        'GET /api/data': () => ({ body: body('2027-01', false) }),
        'POST /api/edit/budget-move': () => ({
          status: 422,
          body: { error: "Other has $120 spent already, so its limit can't go to $90." },
        }),
      });
      renderScreen(<ReviewPage />);
      const section = await screen.findByRole('region', { name: 'Budget moves' });
      await user.click(within(section).getByRole('button', { name: /^Move \$60/ }));
      expect(
        await within(section).findByText(
          "Other has $120 spent already, so its limit can't go to $90.",
        ),
      ).toBeInTheDocument();
    });

    it('offers nothing once the month is over', async () => {
      vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
      fakeApi({ 'GET /api/data': () => ({ body: body('2026-12', false) }) });
      renderScreen(<ReviewPage />);
      const section = await screen.findByRole('region', { name: 'Budget moves' });
      expect(section).toHaveTextContent('These were for December, which is over.');
      expect(within(section).queryByRole('button')).toBeNull();
    });
  });

  it("puts a suggested limit in that person's budget from the report's month, keeping the rest", async () => {
    const user = userEvent.setup();
    const monthly = {
      ...reportContent,
      kind: 'monthly',
      title: 'October 2026',
      budgetChanges: [
        { owner: 'p2', category: 'FOOD_AND_DRINK', limitCents: 50_000, why: 'It ran $520.' },
        { owner: 'p2', category: 'TRAVEL', limitCents: 0, why: 'Trips come from savings.' },
        { owner: 'p1', category: 'OTHER', limitCents: 5_000, why: 'Already set.' },
      ],
    };
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          people: { p1: 'Alex', p2: 'Sam' },
          months: ['2026-11', '2026-12'],
          budgetsByOwner: {
            '2026-12': {
              p1: { OTHER: 5_000 },
              p2: { FOOD_AND_DRINK: 40_000, TRAVEL: 10_000, OTHER: 2_000 },
              joint: {},
            },
          },
          reports: [
            reportRow('reportAAAAAAAAAAAAAAAA', { content: monthly, budgetMonth: '2026-12' }),
          ],
        }),
      }),
      'POST /api/edit/budget': () => ({ body: { ok: true } }),
    });
    renderScreen(<ReviewPage />);
    await user.click(await screen.findByRole('button', { name: 'Monthly strategy' }));
    const section = await screen.findByRole('region', { name: 'Budget changes' });
    expect(within(section).getByText("Sam's Food & drink").closest('li')).toHaveTextContent(
      '$400 a month now.',
    );
    // Alex's is already $50: in use, nothing to press.
    expect(within(section).getByText('In your budget from December.')).toBeInTheDocument();
    expect(
      within(section).getByRole('button', {
        name: "Remove the limit for Sam's Travel from December",
      }),
    ).toHaveTextContent('Remove the limit from December');
    await user.click(
      within(section).getByRole('button', {
        name: "Use $500 for Sam's Food & drink from December",
      }),
    );
    expect(calls.find((c) => c.route === 'POST /api/edit/budget')?.body).toEqual({
      month: '2026-12',
      owner: 'p2',
      limits: { FOOD_AND_DRINK: 50_000, TRAVEL: 10_000, OTHER: 2_000 },
    });
    await user.click(within(section).getByRole('button', { name: 'Use all 2 from December' }));
    expect(calls.filter((c) => c.route === 'POST /api/edit/budget').at(-1)?.body).toEqual({
      month: '2026-12',
      owner: 'p2',
      limits: { FOOD_AND_DRINK: 50_000, OTHER: 2_000 },
    });
  });

  it('says so when deleting fails', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], reports: [reportRow('reportAAAAAAAAAAAAAAAA')] }),
      }),
      'POST /api/edit/report-delete': () => ({
        status: 500,
        body: { error: 'Something went wrong. Try again.' },
      }),
    });
    renderScreen(<ReviewPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete this report' }));
    await user.click(screen.getByRole('button', { name: 'Delete this report for good' }));
    expect(await screen.findByText('Something went wrong. Try again.')).toBeInTheDocument();
  });

  it('deletes a report only after a second tap', async () => {
    const user = userEvent.setup();
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], reports: [reportRow('reportAAAAAAAAAAAAAAAA')] }),
      }),
      'POST /api/edit/report-delete': () => ({ body: { ok: true } }),
    });
    renderScreen(<ReviewPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete this report' }));
    expect(calls.some((c) => c.route === 'POST /api/edit/report-delete')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Delete this report for good' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/report-delete')?.body).toEqual({
      id: 'reportAAAAAAAAAAAAAAAA',
    });
  });
});
