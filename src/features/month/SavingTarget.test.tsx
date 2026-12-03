import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectNoAxeViolations } from '../../test/axe';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { account, bank, CHECKING, renderScreen, txn } from '../../test/screens';
import { CategoriesSection } from '../more/CategoriesSection';
import { MonthTab } from './MonthTab';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-20T17:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const id = (name: string) => `txn${name}`.padEnd(22, 'A');
const categories = [
  { key: 'FOOD_AND_DRINK', name: 'Food & drink', kind: 'spending' },
  { key: 'RENT_AND_UTILITIES', name: 'Rent & utilities', kind: 'spending' },
  { key: 'MEDICAL', name: 'Medical', kind: 'spending' },
  { key: 'TRAVEL', name: 'Travel', kind: 'spending' },
  { key: 'OTHER', name: 'Other', kind: 'spending' },
  { key: 'INCOME', name: 'Income', kind: 'income' },
];
const accounts = [
  account(CHECKING, 'depository', 500000),
  account('acctLOANAAAAAAAAAAAAAA', 'loan', 1500000, {
    itemId: 'manual',
    manual: { updatedAt: '2026-11-01T12:00:00.000Z', minimumCents: 30000 },
  }),
];
// $2,000 every 2 weeks: 26 a year, so $4,333.33 a month.
const pay = [
  '2026-10-02',
  '2026-10-16',
  '2026-10-30',
  '2026-11-13',
  '2026-11-27',
  '2026-12-11',
  '2026-12-25',
  '2027-01-08',
].map((date, i) =>
  txn(id(`PAY${String(i)}`), date, 200000, { category: 'INCOME', name: 'ACME PAYROLL' }),
);
const spending = [
  txn(id('RENTDEC'), '2026-12-03', -150000, { category: 'RENT_AND_UTILITIES' }),
  txn(id('FOODDEC'), '2026-12-10', -70000),
  txn(id('DOCTORDEC'), '2026-12-12', -25000, { category: 'MEDICAL' }),
  txn(id('RENTJAN'), '2027-01-03', -150000, { category: 'RENT_AND_UTILITIES' }),
  txn(id('FOODJAN'), '2027-01-10', -20000),
];
const limits = { FOOD_AND_DRINK: 60000, RENT_AND_UTILITIES: 150000, MEDICAL: 10000, TRAVEL: 20000 };

/** Answers for whichever months are asked for, as the server does. */
function household(savingTargetCents: number | null) {
  return fakeApi({
    'GET /api/data': (_body, query) => {
      const months = query.get('months')?.split(',') ?? [];
      return {
        body: dataBody({
          banks: [bank()],
          accounts,
          categories,
          months,
          transactions: [...pay, ...spending].filter((t) =>
            months.includes(t.data.plaid.date.slice(0, 7)),
          ),
          budgets: Object.fromEntries(months.map((m) => [m, limits])),
          savingTargetCents,
        }),
      };
    },
    'POST /api/edit/settings': () => ({ body: { ok: true } }),
    'POST /api/edit/category-budget-kind': () => ({ body: { ok: true } }),
  });
}

const sum = () => screen.findByRole('list', { name: 'How the flexible total is worked out' });
const row = (list: HTMLElement, label: string) => within(list).getByText(label).closest('li');

describe('Month: saving target', () => {
  it('asks for a target, and saves one in whole cents', async () => {
    const user = userEvent.setup();
    const { calls } = household(null);
    renderScreen(<MonthTab view="budget" />);
    await user.click(await screen.findByRole('button', { name: 'Set a saving target' }));
    await user.type(screen.getByLabelText('Keep each month'), '3,000');
    await user.click(screen.getByRole('button', { name: 'Save target' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      savingTargetCents: 300000,
    });
  });

  it('refuses an amount it cannot read, and removes the target when asked', async () => {
    const user = userEvent.setup();
    const { calls } = household(100000);
    renderScreen(<MonthTab view="budget" />);
    await user.click(await screen.findByRole('button', { name: 'Change the target' }));
    const input = screen.getByLabelText('Keep each month');
    expect(input).toHaveValue('1000');
    await user.clear(input);
    await user.type(input, 'lots');
    await user.click(screen.getByRole('button', { name: 'Save target' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Use a number like 3000.');
    expect(calls.some((c) => c.route === 'POST /api/edit/settings')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Remove the target' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/settings')?.body).toEqual({
      savingTargetCents: null,
    });
  });

  it('works the flexible total backwards from the target, line by line', async () => {
    household(100000);
    renderScreen(<MonthTab view="budget" />);
    const list = await sum();
    expect(row(list, 'Regular take-home')).toHaveTextContent('$4,333.33');
    expect(row(list, 'Regular take-home')).toHaveTextContent('ACME PAYROLL (every 2 weeks)');
    expect(row(list, 'Saving target')).toHaveTextContent('−$1,000');
    expect(row(list, 'Required loan payments')).toHaveTextContent('−$300');
    expect(row(list, 'Required loan payments')).toHaveTextContent('Typed on 1 loan, on Accounts');
    expect(row(list, 'Bills expected')).toHaveTextContent('−$1,500');
    expect(row(list, 'Bills expected')).toHaveTextContent('Rent & utilities');
    expect(row(list, 'Set-asides')).toHaveTextContent('−$300');
    expect(row(list, 'Set-asides')).toHaveTextContent('Medical, Travel');
    // 4,333.33 - 1,000 - 300 - 1,500 - 300.
    expect(row(list, 'Flexible total')).toHaveTextContent('$1,233.33');
    const section = screen.getByRole('region', { name: 'Saving target' });
    expect(section).toHaveTextContent(
      "Keeping $1,000 a month leaves $1,233.33 for flexible spending. Your flexible limits add up to $600: $633.33 isn't given to any line.",
    );
  });

  it('reports this month so far without a verdict, and the finished months of the year', async () => {
    household(100000);
    renderScreen(<MonthTab view="budget" />);
    await sum();
    const section = screen.getByRole('region', { name: 'Saving target' });
    expect(section).toHaveTextContent(
      'So far in January: $2,000 in, $1,500 on bills and $200 on flexible spending. The month is checked when it ends.',
    );
    // December: 4,000 in, less 1,500 + 700 + 250 spent and 300 on the loan.
    expect(section).toHaveTextContent(
      'Budget year so far (December): kept $1,250 against $1,000, $250 above.',
    );
  });

  it('checks a finished month, leaving set-aside spending out of it', async () => {
    household(100000);
    renderScreen(<MonthTab view="budget" />, { path: '/', url: '/?month=2026-12' });
    await sum();
    const section = screen.getByRole('region', { name: 'Saving target' });
    expect(section).toHaveTextContent(
      'In December, $4,000 came in. Bills ($1,500), flexible spending ($700) and loan payments ($300) left $1,500. The target and set-asides needed $1,300: $200 above. Set-aside spending of $250 is left out of this check.',
    );
  });

  it('says so when the target does not fit, and when the limits are above what it allows', async () => {
    household(300000);
    renderScreen(<MonthTab view="budget" />, { path: '/', url: '/?month=2026-12' });
    const list = await sum();
    expect(row(list, 'Flexible total')).toHaveTextContent('−$766.67');
    const section = screen.getByRole('region', { name: 'Saving target' });
    expect(section).toHaveTextContent(
      "Keeping $3,000 a month doesn't fit: the target, loan payments, bills and set-asides come to $766.67 more than regular take-home.",
    );
    expect(section).toHaveTextContent('$1,366.67 above what the target allows.');
    expect(section).toHaveTextContent('The target and set-asides needed $3,300: $1,800 short.');
  });

  it('only says when it starts in a month before December 2026', async () => {
    household(100000);
    renderScreen(<MonthTab view="budget" />, { path: '/', url: '/?month=2026-11' });
    const section = await screen.findByRole('region', { name: 'Saving target' });
    expect(section).toHaveTextContent(
      'You mean to keep $1,000 a month. It counts from December 2026.',
    );
    expect(screen.queryByRole('list', { name: 'How the flexible total is worked out' })).toBeNull();
  });
});

describe('accessibility (axe)', () => {
  it('the sum and a month that fell short, then the editor', async () => {
    const user = userEvent.setup();
    household(300000);
    const { container } = renderScreen(<MonthTab view="budget" />, {
      path: '/',
      url: '/?month=2026-12',
    });
    await sum();
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Change the target' }));
    await screen.findByLabelText('Keep each month');
    await expectNoAxeViolations(container);
  });

  it('the budget kind of each category', async () => {
    household(null);
    const { container } = renderScreen(<CategoriesSection />);
    await screen.findByLabelText('In the budget, Medical is');
    await expectNoAxeViolations(container);
  });
});

describe('More: a category in the budget', () => {
  it('starts each spending category at its kind and saves a change', async () => {
    const user = userEvent.setup();
    const { calls } = household(null);
    renderScreen(<CategoriesSection />);
    expect(await screen.findByLabelText('In the budget, Medical is')).toHaveValue('setAside');
    expect(screen.getByLabelText('In the budget, Rent & utilities is')).toHaveValue('bills');
    expect(screen.getByLabelText('In the budget, Food & drink is')).toHaveValue('flexible');
    expect(screen.queryByLabelText('In the budget, Income is')).toBeNull();
    await user.selectOptions(screen.getByLabelText('In the budget, Travel is'), 'flexible');
    expect(calls.find((c) => c.route === 'POST /api/edit/category-budget-kind')?.body).toEqual({
      key: 'TRAVEL',
      budgetKind: 'flexible',
    });
  });
});
