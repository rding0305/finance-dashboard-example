/**
 * axe accessibility checks on every screen, with realistic data, in their main states:
 * sign-in, Month (with and without limits, limits editor), Transactions (list and edit sheet,
 * splitting), Accounts, and More (banks, rules, categories, appearance).
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { App } from '../app/App';
import { expectNoAxeViolations } from '../test/axe';
import { dataBody, fakeApi } from '../test/fakeApi';
import { account, bank, CARD, CHECKING, NOW, renderScreen, txn } from '../test/screens';
import { AccountsPage } from './accounts/AccountsPage';
import { InsightsPage } from './insights/InsightsPage';
import { SummaryPage } from './summary/SummaryPage';
import { PlansPage } from './plans/PlansPage';
import { ReviewPage } from './review/ReviewPage';
import { ViewSwitch } from '../app/ViewSwitch';
import { MonthTab } from './month/MonthTab';
import { SharesPage } from './shares/SharesPage';

vi.mock('react-plaid-link', () => ({
  usePlaidLink: () => ({ open: vi.fn(), ready: false, error: null, exit: vi.fn() }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const accounts = [account(CHECKING, 'depository', 500000), account(CARD, 'credit', 85012)];
const transactions = [
  txn('txnGROCERYAAAAAAAAAAAA', '2026-11-20', -120400, { merchant: 'Whole Foods' }),
  txn('txnTRAVELAAAAAAAAAAAAA', '2026-11-10', -21000, {
    category: 'TRAVEL',
    merchant: 'Amtrak',
    pending: true,
  }),
];
const full = () =>
  fakeApi({
    'GET /api/data': () => ({
      body: dataBody({
        sandbox: true,
        banks: [
          bank(),
          bank({
            id: 'bankBBBBBBBBBBBBBBBBBB',
            name: 'Zeta Credit Union',
            status: 'login_required',
          }),
        ],
        accounts,
        transactions,
        budgets: { '2026-10': {}, '2026-11': { FOOD_AND_DRINK: 100000, TRAVEL: 15000 } },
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
        ],
      }),
    }),
  });

describe('accessibility (axe)', () => {
  it('sign-in screen', async () => {
    fakeApi({ 'GET /api/auth/session': () => ({ status: 401 }) });
    const { container } = render(<App />);
    await screen.findByLabelText('Username');
    await expectNoAxeViolations(container);
  });

  it('Month with limits, over budget, and the limits editor', async () => {
    const user = userEvent.setup();
    full();
    const { container } = renderScreen(<MonthTab view="budget" />);
    await screen.findByRole('list', { name: 'Spending by category' });
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Change limits' }));
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Pick a month' }));
    await expectNoAxeViolations(container);
  });

  it('Month from December 2026: flexible lines, bills, set-asides and their editor', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const user = userEvent.setup();
    const limits = { FOOD_AND_DRINK: 40000, RENT_AND_UTILITIES: 200000, TRAVEL: 10000 };
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? [];
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            categories: [
              { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
              { key: 'RENT_AND_UTILITIES', name: 'Rent & utilities', kind: 'spending' },
              { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
              { key: 'INCOME', name: 'Income', kind: 'income' },
            ],
            transactions: [
              txn('txnJANFOODAAAAAAAAAAAA', '2027-01-10', -25000),
              txn('txnJANRENTAAAAAAAAAAAA', '2027-01-02', -207500, {
                category: 'RENT_AND_UTILITIES',
              }),
              txn('txnJANTRIPAAAAAAAAAAAA', '2027-01-12', -34000, { category: 'TRAVEL' }),
            ].filter((t) => months.includes(t.data.plaid.date.slice(0, 7))),
            budgets: Object.fromEntries(months.map((m) => [m, limits])),
          }),
        };
      },
    });
    const { container } = renderScreen(<MonthTab view="budget" />);
    await screen.findByRole('list', { name: 'Set-asides' });
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: /Travel/ }));
    await screen.findByRole('list', { name: 'Travel transactions' });
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Change limits' }));
    await screen.findByLabelText('Travel, a year');
    await expectNoAxeViolations(container);
  });

  it('Month with a budget line opened into its transactions', async () => {
    const user = userEvent.setup();
    full();
    const { container } = renderScreen(<MonthTab view="budget" />);
    await user.click(await screen.findByRole('button', { name: /Food & drink/ }));
    await screen.findByRole('list', { name: 'Food & drink transactions' });
    await expectNoAxeViolations(container);
  });

  it('Transactions list, edit sheet and split', async () => {
    const user = userEvent.setup();
    full();
    const { container } = renderScreen(<MonthTab view="transactions" />);
    await screen.findByText('2 transactions');
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: /Amtrak/ }));
    const sheet = screen.getByRole('dialog');
    await expectNoAxeViolations(container);
    await user.click(within(sheet).getByRole('button', { name: 'Split this charge' }));
    await expectNoAxeViolations(container);
  });

  it('Accounts', async () => {
    full();
    const { container } = renderScreen(<AccountsPage />);
    await screen.findByText(/Your net worth is/);
    await expectNoAxeViolations(container);
  });

  it('Shares holdings with lots, the lot form and what if', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank({ lastSyncAt: '2026-11-23T14:59:00.000Z' })],
          lots: [
            {
              id: 'lotMARCHAAAAAAAAAAAAAA',
              data: {
                ticker: 'BNKA',
                owner: 'p1',
                date: '2026-03-31',
                sharesE4: 79_280,
                costCents: 144_631,
                aspp: true,
                sales: [],
                createdAt: '2026-11-23T00:00:00.000Z',
              },
            },
          ],
          watchlist: [
            {
              id: 'watchNVDAAAAAAAAAAAAAA',
              data: {
                ticker: 'NVDA',
                addedOn: '2026-11-01',
                addedCloseCents: 12_500,
                createdAt: '2026-11-01T00:00:00.000Z',
              },
            },
          ],
          quotes: [
            {
              ticker: 'BNKA',
              name: 'Northwind Financial',
              fetchedAt: '2026-11-23T08:00:00.000Z',
              asOf: '2026-11-21',
              closeCents: 18_493,
              yearLowCents: 15_000,
              yearHighCents: 22_000,
              returnBps: { y1: 1234, y3: null, y5: null },
              dividend12mCents: 240,
              pe: { now: 1450, avg5y: null, note: null },
            },
          ],
          sharesSetup: { prices: true, earnings: true },
        }),
      }),
    });
    const user = userEvent.setup();
    const { container } = renderScreen(<SharesPage view="holdings" />);
    await user.click(await screen.findByRole('checkbox', { name: /BNKA, Mar 31, 2026/ }));
    await user.click(screen.getByRole('button', { name: 'Add a lot' }));
    await expectNoAxeViolations(container);
  });

  it('More: banks, sandbox tools, rules, categories, appearance', async () => {
    const api = full();
    api.fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ authenticated: true }), { status: 200 })),
    );
    window.history.pushState({}, '', '/more');
    const { container } = render(<App />);
    await screen.findByRole('list', { name: 'Linked banks' });
    await expectNoAxeViolations(container);
    window.history.pushState({}, '', '/');
  });

  it('Insights', async () => {
    const months = Array.from({ length: 13 }, (_, i) => {
      const d = new Date(Date.UTC(2025, 10 + i, 1));
      return d.toISOString().slice(0, 7);
    });
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, months, transactions, budgets: {} }),
      }),
    });
    const { container } = renderScreen(<InsightsPage />);
    await screen.findByRole('slider', { name: 'Spending by month' });
    await expectNoAxeViolations(container);
  });

  it('Monthly summary', async () => {
    const months = Array.from({ length: 13 }, (_, i) =>
      new Date(Date.UTC(2025, 10 + i, 1)).toISOString().slice(0, 7),
    );
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          months,
          transactions,
          budgets: { '2026-11': { FOOD_AND_DRINK: 50000 } },
        }),
      }),
    });
    const { container } = renderScreen(<SummaryPage />, {
      path: '/summary/:month',
      url: '/summary/2026-11',
    });
    await screen.findByRole('article');
    await expectNoAxeViolations(container);
  });

  it('month budget with a move, and a weekly report offering one', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const move = {
      key: 'r1:joint:OTHER:FOOD_AND_DRINK',
      from: 'OTHER',
      to: 'FOOD_AND_DRINK',
      cents: 6000,
    };
    fakeApi({
      'GET /api/data': (_body, query) => {
        const months = query.get('months')?.split(',') ?? ['2027-01'];
        return {
          body: dataBody({
            banks: [bank()],
            accounts,
            months,
            transactions: [txn('txnJANFOODAAAAAAAAAAAA', '2027-01-10', -25000)],
            budgets: Object.fromEntries(
              months.map((m) => [m, { FOOD_AND_DRINK: 46000, OTHER: 4000 }]),
            ),
            budgetsByOwner: {
              '2027-01': { p1: {}, p2: {}, joint: { FOOD_AND_DRINK: 40000, OTHER: 10000 } },
            },
            budgetMoves: { '2027-01': { p1: [], p2: [], joint: [move] } },
            reports: [
              {
                id: 'reportAAAAAAAAAAAAAAAA',
                data: {
                  content: {
                    kind: 'weekly',
                    title: 'A week in January',
                    headline: 'Food & drink is close to its limit.',
                    summary: 'Other has room to spare.',
                    sections: [],
                    steps: [],
                    budgetMoves: [
                      {
                        owner: 'joint',
                        from: 'OTHER',
                        to: 'FOOD_AND_DRINK',
                        cents: 2000,
                        why: 'Room.',
                      },
                    ],
                  },
                  period: { from: '2027-01-10', to: '2027-01-16' },
                  budgetMonth: '2027-01',
                  unverified: [],
                  decisions: {},
                  createdAt: '2027-01-16T12:00:00.000Z',
                },
              },
            ],
          }),
        };
      },
    });
    const { container } = renderScreen(
      <>
        <MonthTab view="budget" />
        <ReviewPage />
      </>,
    );
    await screen.findByRole('heading', { name: 'Moved for January' });
    await screen.findByRole('region', { name: 'Budget moves' });
    await expectNoAxeViolations(container);
  });

  it('monthly summary by kind', async () => {
    vi.setSystemTime(new Date('2027-01-20T17:00:00Z'));
    const year = Array.from({ length: 13 }, (_, i) =>
      new Date(Date.UTC(2025, 11 + i, 1)).toISOString().slice(0, 7),
    );
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          months: year,
          transactions: [
            txn('txnDECRENTAAAAAAAAAAAA', '2026-12-02', -187500, {
              category: 'RENT_AND_UTILITIES',
            }),
            txn('txnDECMEDAAAAAAAAAAAAA', '2026-12-09', -26500, { category: 'MEDICAL' }),
            txn('txnDECFOODAAAAAAAAAAAA', '2026-12-05', -41200),
          ],
          budgets: {
            '2026-12': { FOOD_AND_DRINK: 60000, RENT_AND_UTILITIES: 180000, MEDICAL: 10000 },
          },
        }),
      }),
    });
    const { container } = renderScreen(<SummaryPage />, {
      path: '/summary/:month',
      url: '/summary/2026-12',
    });
    await screen.findByRole('table', { name: 'Set-asides' });
    await expectNoAxeViolations(container);
  });

  it('person switcher and whose-account choices', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({ banks: [bank()], accounts, people: { p1: 'Alex', p2: 'Sam' } }),
      }),
    });
    const { container } = renderScreen(
      <>
        <ViewSwitch />
        <AccountsPage />
      </>,
    );
    await screen.findByRole('radio', { name: 'Combined' });
    await screen.findAllByRole('combobox', { name: 'Whose account' });
    await expectNoAxeViolations(container);
  });

  it('Plans with every kind of plan, and the add form', async () => {
    const user = userEvent.setup();
    const created = '2026-11-01T00:00:00.000Z';
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          people: { p1: 'Alex', p2: 'Sam' },
          plans: [
            {
              id: 'planAAAAAAAAAAAAAAAAAA',
              data: {
                type: 'goal',
                kind: 'trip',
                name: 'Japan',
                targetCents: 800_000,
                aim: 'spring 2028',
                status: 'active',
                createdAt: created,
              },
            },
            {
              id: 'planBBBBBBBBBBBBBBBBBB',
              data: {
                type: 'promo',
                name: 'Card 0% APR',
                balanceCents: 240_000,
                endDate: '2027-01-07',
                status: 'active',
                createdAt: created,
              },
            },
            {
              id: 'planCCCCCCCCCCCCCCCCCC',
              data: {
                type: 'income',
                name: 'Tax refund',
                amountCents: 150_000,
                date: '2027-03-01',
                cadence: 'once',
                status: 'done',
                createdAt: created,
              },
            },
          ],
        }),
      }),
    });
    const { container } = renderScreen(<PlansPage />);
    await screen.findByRole('list', { name: 'What joint savings are for' });
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Add a 0% APR promotion' }));
    await expectNoAxeViolations(container);
  });

  it('Review with a full report and a past one', async () => {
    const user = userEvent.setup();
    const content = {
      kind: 'weekly',
      title: 'Week of November 17',
      headline: 'A calm week.',
      summary: 'You spent $1,065.',
      sections: [{ heading: 'Groceries', status: 'act', paragraphs: ['Groceries ran high.'] }],
      steps: [{ id: 'plan-meals', text: 'Plan meals.', why: 'Groceries ran high.' }],
      explanations: [
        { title: 'Guests', likelihood: 'plausible', evidence: 'a', against: 'b', check: 'c' },
      ],
      questions: ['Raise the grocery budget?'],
      sinceLast: [{ item: 'Cancel the gym', status: 'open', note: 'Still charged.' }],
      gaps: ['Cash is not in the data.'],
    };
    const row = (id: string, createdAt: string) => ({
      id,
      data: {
        content,
        period: { from: '2026-11-17', to: '2026-11-23' },
        unverified: ['310'],
        decisions: { 'plan-meals': 'done' },
        createdAt,
      },
    });
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          banks: [bank()],
          reports: [
            row('reportAAAAAAAAAAAAAAAA', '2026-11-23T12:00:00.000Z'),
            row('reportBBBBBBBBBBBBBBBB', '2026-11-16T12:00:00.000Z'),
          ],
        }),
      }),
    });
    const { container } = renderScreen(<ReviewPage />);
    await screen.findByRole('list', { name: 'Past weekly optimization reports' });
    await expectNoAxeViolations(container);
    await user.click(screen.getByText('Guests'));
    await user.click(screen.getByRole('button', { name: 'Delete this report' }));
    await expectNoAxeViolations(container);
  });

  it('Log with an entry compared', async () => {
    const user = userEvent.setup();
    fakeApi({
      'GET /api/data': (_body, query) => ({
        body: dataBody({
          banks: [bank()],
          accounts,
          months: query.get('months')?.split(',') ?? ['2026-10', '2026-11'],
          transactions,
          log: [
            {
              id: 'logRAISEAAAAAAAAAAAAAA',
              data: {
                type: 'income',
                date: '2026-11-15',
                text: 'Raise',
                amountCents: 600_000,
                createdAt: '2026-11-02T00:00:00.000Z',
              },
            },
          ],
        }),
      }),
    });
    const { container } = renderScreen(<MonthTab view="log" />);
    await user.click(await screen.findByRole('button', { name: 'Compare' }));
    await screen.findByRole('table');
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Add to the log' }));
    await expectNoAxeViolations(container);
  });

  it('the whole shell with tabs', async () => {
    fakeApi({
      'GET /api/auth/session': () => ({ body: { authenticated: true } }),
      'GET /api/data': () => ({ body: dataBody({ banks: [bank()], accounts, transactions }) }),
    });
    const { container } = render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    await screen.findByText('Set a monthly budget to see what you can spend each day.');
    await expectNoAxeViolations(container);
  });
});
