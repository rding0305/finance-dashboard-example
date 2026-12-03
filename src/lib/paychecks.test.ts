import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import {
  findPaychecks,
  incomeByMonth,
  incomeBySource,
  paydaysIn,
  payerName,
  takeHomePerMonth,
} from './paychecks.js';
import type { TxnRecord } from './plaidSchemas.js';

const cats = categoryIndex(DEFAULT_CATEGORIES);

function dep(
  date: string,
  cents: number,
  name = 'ACME PAYROLL',
  extra: Partial<TxnRecord['plaid']> = {},
  user: TxnRecord['user'] = {},
): Pick<TxnRecord, 'user' | 'plaid'> {
  return {
    user,
    plaid: {
      accountId: 'checking',
      date,
      authorizedDate: null,
      name,
      merchant: null,
      cents,
      currency: 'USD',
      pending: false,
      category: 'INCOME',
      categoryDetailed: 'INCOME_SALARY',
      ...extra,
    },
  };
}

/** Every 2 weeks on Fridays, one a day early for a holiday (June 18). */
const federal = [
  '2026-06-05',
  '2026-06-18',
  '2026-07-02',
  '2026-07-17',
  '2026-07-31',
  '2026-08-14',
  '2026-08-28',
  '2026-09-11',
  '2026-09-25',
  '2026-10-09',
  '2026-10-23',
  '2026-11-06',
  '2026-11-20',
].map((d) =>
  dep(d, 250_000, 'DFAS-CLEVELAND DES:FED SALARY ID:XXXXX1234 INDN:DOE JANE M CO ID:XXXXX5678 PPD'),
);

describe('findPaychecks', () => {
  it('finds pay every 2 weeks, holidays and all, and spreads it over the year', () => {
    const [p, ...rest] = findPaychecks(federal, '2026-11-24', cats);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({
      payer: 'DFAS-CLEVELAND FED SALARY',
      accountId: 'checking',
      typicalCents: 250_000,
      latestCents: 250_000,
      // 26 paychecks a year ÷ 12.
      perMonthCents: 541_667,
      usualPerMonth: 2,
      lastDate: '2026-11-20',
      nextDate: '2026-12-04',
    });
    expect(p?.cadence.name).toBe('biweekly');
    expect(p?.dates).toHaveLength(13);
  });

  it('tells twice a month from every 2 weeks', () => {
    const semi = [
      '2026-08-14',
      '2026-08-31',
      '2026-09-15',
      '2026-09-30',
      '2026-10-15',
      '2026-10-30',
    ].map((d) => dep(d, 300_000));
    const [p] = findPaychecks(semi, '2026-11-05', cats);
    expect(p?.cadence.name).toBe('semimonthly');
    expect(p?.perMonthCents).toBe(600_000);
    expect(p?.usualPerMonth).toBe(2);
  });

  it('leaves out interest, dividends, small deposits, spending and pending pay', () => {
    const monthly = ['2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31'];
    const found = findPaychecks(
      [
        ...monthly.map((d) =>
          dep(d, 1_200, 'INTEREST PAID', { categoryDetailed: 'INCOME_INTEREST_EARNED' }),
        ),
        ...monthly.map((d) => dep(d, 50_000, 'DIVIDEND', { categoryDetailed: 'INCOME_DIVIDENDS' })),
        ...monthly.map((d) => dep(d, 5_000, 'CASH BACK', { categoryDetailed: null })),
        ...monthly.map((d) => dep(d, 90_000, 'RENT FROM ROOMMATE', { category: 'TRANSFER_IN' })),
        ...monthly.map((d) => dep(d, 200_000, 'SIDE GIG', {}, { category: 'INCOME' })),
        dep('2026-11-20', 200_000, 'SIDE GIG', { pending: true }),
      ],
      '2026-11-05',
      cats,
    );
    expect(found.map((p) => [p.payer, p.cadence.name])).toEqual([['SIDE GIG', 'monthly']]);
  });

  it('allows one odd paycheck, shows a raise, and counts a split deposit once', () => {
    const found = findPaychecks(
      [
        dep('2026-09-02', 200_000),
        dep('2026-09-16', 200_000),
        // A bonus in one paycheck.
        dep('2026-09-30', 450_000),
        dep('2026-10-14', 100_000),
        dep('2026-10-14', 100_000),
        dep('2026-10-28', 200_000),
        dep('2026-11-11', 215_000),
      ],
      '2026-11-24',
      cats,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ typicalCents: 200_000, latestCents: 215_000 });
    expect(found[0]?.dates).toHaveLength(6);
  });

  it('drops pay that stopped, and keeps an old schedule out of a new one', () => {
    const oldJob = ['2026-05-01', '2026-06-01', '2026-07-01'].map((d) => dep(d, 400_000, 'OLD CO'));
    const newJob = [
      dep('2026-08-07', 320_000, 'NEW CO'),
      ...['2026-09-04', '2026-09-18', '2026-10-02', '2026-10-16', '2026-10-30', '2026-11-13'].map(
        (d) => dep(d, 300_000, 'NEW CO'),
      ),
    ];
    const found = findPaychecks([...oldJob, ...newJob], '2026-11-24', cats);
    expect(found.map((p) => [p.payer, p.cadence.name, p.dates.length])).toEqual([
      ['NEW CO', 'biweekly', 6],
    ]);
  });
});

describe('payerName', () => {
  it("prefers Plaid's merchant, and drops ids and the account holder from a deposit's description", () => {
    expect(payerName({ merchant: 'Acme', name: 'ACME DES:PAYROLL ID:1' })).toBe('Acme');
    expect(
      payerName({ merchant: null, name: 'ACME CORP DES:PAYROLL INDN:DOE JANE CO ID:9 PPD' }),
    ).toBe('ACME CORP PAYROLL');
    expect(payerName({ merchant: null, name: 'NORTHWIND SERV' })).toBe('NORTHWIND SERV');
  });
});

describe('paydaysIn and takeHomePerMonth', () => {
  it('calls out a third paycheck in a month, and totals regular take-home', () => {
    const [fed] = findPaychecks(federal, '2026-11-24', cats);
    if (!fed) throw new Error('expected a paycheck');
    expect(paydaysIn(fed, '2026-07')).toEqual({ count: 3, extraCents: 250_000 });
    expect(paydaysIn(fed, '2026-10')).toEqual({ count: 2, extraCents: 0 });
    expect(takeHomePerMonth([fed, { ...fed, perMonthCents: 100 }])).toBe(541_767);
  });
});

describe('incomeByMonth and incomeBySource', () => {
  const txns = [
    ...federal,
    dep('2026-10-31', 1_500, 'INTEREST PAID', { categoryDetailed: 'INCOME_INTEREST_EARNED' }),
    dep('2026-10-12', 40_000, 'ZELLE FROM MOM', { categoryDetailed: null }),
    dep('2026-10-20', 90_000, 'IRS TREAS 310 TAX REF', { categoryDetailed: 'INCOME_TAX_REFUND' }),
    // Not income: a transfer in, and spending.
    dep('2026-10-05', 500_000, 'FROM SAVINGS', { category: 'TRANSFER_IN' }),
    dep('2026-10-06', -5_000, 'CAFE', { category: 'FOOD_AND_DRINK' }),
  ];
  const paychecks = findPaychecks(txns, '2026-11-24', cats);

  it('splits each month into paychecks and the rest, counting paydays', () => {
    expect(incomeByMonth(txns, ['2026-07', '2026-10', '2026-12'], cats, paychecks)).toEqual([
      { month: '2026-07', cents: 750_000, paycheckCents: 750_000, paydays: 3 },
      { month: '2026-10', cents: 631_500, paycheckCents: 500_000, paydays: 2 },
      { month: '2026-12', cents: 0, paycheckCents: 0, paydays: 0 },
    ]);
  });

  it('names each source, paychecks first, and folds the small ones together', () => {
    expect(incomeBySource(txns, ['2026-10'], cats, paychecks)).toEqual([
      { name: 'DFAS-CLEVELAND FED SALARY', cents: 500_000, paycheck: true },
      { name: 'Tax refunds', cents: 90_000, paycheck: false },
      { name: 'ZELLE FROM MOM', cents: 40_000, paycheck: false },
      { name: 'Interest and dividends', cents: 1_500, paycheck: false },
    ]);
    const many = Array.from({ length: 9 }, (_, i) =>
      dep(`2026-10-${String(10 + i)}`, (i + 1) * 1_000, `PAYER ${String.fromCharCode(65 + i)}`, {
        categoryDetailed: null,
      }),
    );
    const folded = incomeBySource(many, ['2026-10'], cats, []);
    expect(folded).toHaveLength(7);
    expect(folded.at(-1)).toEqual({ name: 'Everything else', cents: 6_000, paycheck: false });
  });
});
