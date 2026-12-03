import { describe, expect, it } from 'vitest';
import { movedToSavings } from './savingsFlow.js';
import type { SavingsAccount } from './plans.js';

const account = (id: string, subtype: string, extra: Partial<SavingsAccount> = {}) => ({
  id,
  plaid: { type: 'depository', subtype, currentCents: 0 },
  user: {},
  closed: false,
  ...extra,
});
const accounts: SavingsAccount[] = [
  account('save', 'savings'),
  account('cd', 'cd'),
  account('check', 'checking'),
  // A checking account ticked as savings on Accounts counts too.
  account('ticked', 'checking', { user: { savings: true } }),
  // And a savings account unticked does not.
  account('unticked', 'savings', { user: { savings: false } }),
];
const t = (accountId: string, date: string, cents: number, detailed: string | null = null) => ({
  plaid: { accountId, date, cents, categoryDetailed: detailed } as never,
});

describe('movedToSavings', () => {
  it('adds what went into the savings accounts and takes off what came out', () => {
    const flow = movedToSavings(
      accounts,
      [
        t('save', '2026-12-01', 150_000),
        t('ticked', '2026-12-15', 50_000),
        t('save', '2026-12-20', -40_000),
        // Checking and an unticked account are not savings.
        t('check', '2026-12-02', 900_000),
        t('unticked', '2026-12-02', 900_000),
        // Another month.
        t('save', '2026-11-30', 70_000),
      ],
      '2026-12',
    );
    expect(flow).toEqual({
      month: '2026-12',
      inCents: 200_000,
      outCents: 40_000,
      netCents: 160_000,
      interestCents: 0,
    });
  });

  it('counts interest apart: nobody moved it', () => {
    const flow = movedToSavings(
      accounts,
      [
        t('save', '2026-12-31', 2_298, 'INCOME_INTEREST_EARNED'),
        t('cd', '2026-12-31', 1_717, 'INCOME_DIVIDENDS'),
        t('save', '2026-12-05', 10_000),
      ],
      '2026-12',
    );
    expect(flow).toMatchObject({ inCents: 10_000, netCents: 10_000, interestCents: 4_015 });
  });

  it('nets a transfer between two savings accounts to nothing', () => {
    const flow = movedToSavings(
      accounts,
      [t('save', '2026-12-03', -100_000), t('cd', '2026-12-03', 100_000)],
      '2026-12',
    );
    expect(flow.netCents).toBe(0);
  });

  it('leaves out a closed account, as Plans does', () => {
    const flow = movedToSavings(
      [account('gone', 'savings', { closed: true })],
      [t('gone', '2026-12-03', 100_000)],
      '2026-12',
    );
    expect(flow.netCents).toBe(0);
  });
});
