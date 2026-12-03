import { describe, expect, it } from 'vitest';
import { categoryIndex, DEFAULT_CATEGORIES } from './categories.js';
import { findRecurring, findUnusual, merchantKey, spendingByMonth } from './insights.js';
import type { TxnRecord } from './plaidSchemas.js';

let n = 0;
function t(
  date: string,
  cents: number,
  merchant: string | null,
  extra: Partial<TxnRecord['plaid']> = {},
): { id: string; data: Pick<TxnRecord, 'user' | 'plaid'> } {
  return {
    id: `t${String(++n)}`,
    data: {
      user: {},
      plaid: {
        accountId: 'a',
        date,
        authorizedDate: null,
        name: merchant ? merchant.toUpperCase() : 'UNKNOWN',
        merchant,
        cents,
        currency: 'USD',
        pending: false,
        category: 'ENTERTAINMENT',
        categoryDetailed: null,
        ...extra,
      },
    },
  };
}
const data = (rows: ReturnType<typeof t>[]) => rows.map((r) => r.data);

describe('merchantKey', () => {
  it('ignores store numbers, symbols and case', () => {
    expect(merchantKey(t('2026-01-01', -1, 'NETFLIX.COM #1234').data)).toBe('netflix com');
    expect(merchantKey(t('2026-01-01', -1, null, { name: 'SQ *CORNER CAFE 0042' }).data)).toBe(
      'sq corner cafe',
    );
  });
});

describe('spendingByMonth', () => {
  it('totals spending per month in order, ignoring income', () => {
    const cats = categoryIndex(DEFAULT_CATEGORIES);
    const rows = data([
      t('2026-10-03', -1000, 'A'),
      t('2026-11-03', -2500, 'A'),
      t('2026-11-04', 9000, 'Pay', { category: 'INCOME' }),
    ]);
    expect(spendingByMonth(rows, ['2026-10', '2026-11', '2026-12'], cats)).toEqual([
      { month: '2026-10', cents: 1000 },
      { month: '2026-11', cents: 2500 },
      { month: '2026-12', cents: 0 },
    ]);
  });
});

describe('findRecurring', () => {
  it('finds a monthly charge, its next date and monthly cost', () => {
    const rows = data([
      t('2026-08-15', -1599, 'Netflix'),
      t('2026-09-15', -1599, 'Netflix'),
      t('2026-10-15', -1599, 'Netflix'),
      t('2026-11-15', -1699, 'Netflix'),
    ]);
    const [r] = findRecurring(rows, '2026-11-23');
    expect(r).toMatchObject({
      merchant: 'Netflix',
      typicalCents: 1599,
      monthlyCents: 1599,
      lastDate: '2026-11-15',
      nextDate: '2026-12-15',
      count: 4,
    });
    expect(r?.cadence.name).toBe('monthly');
  });

  it('allows a few days of drift and handles month ends', () => {
    const rows = data([
      t('2026-01-31', -500, 'Gym'),
      t('2026-03-02', -500, 'Gym'),
      t('2026-03-31', -500, 'Gym'),
    ]);
    const [r] = findRecurring(rows, '2026-04-05');
    expect(r?.cadence.name).toBe('monthly');
    expect(r?.nextDate).toBe('2026-04-30');
  });

  it('finds weekly and every-2-weeks charges with their monthly cost', () => {
    const weekly = data([
      t('2026-11-02', -1000, 'Farm box'),
      t('2026-11-09', -1000, 'Farm box'),
      t('2026-11-16', -1000, 'Farm box'),
    ]);
    expect(findRecurring(weekly, '2026-11-20')[0]).toMatchObject({
      monthlyCents: Math.round((1000 * 52) / 12),
    });
    const biweekly = data([
      t('2026-10-05', -5000, 'Cleaner'),
      t('2026-10-19', -5000, 'Cleaner'),
      t('2026-11-02', -5000, 'Cleaner'),
    ]);
    expect(findRecurring(biweekly, '2026-11-10')[0]?.cadence.name).toBe('biweekly');
  });

  it('needs three charges, even spacing and amounts within 10%', () => {
    expect(
      findRecurring(data([t('2026-10-15', -100, 'A'), t('2026-11-15', -100, 'A')]), '2026-11-20'),
    ).toEqual([]);
    expect(
      findRecurring(
        data([t('2026-09-01', -100, 'B'), t('2026-09-20', -100, 'B'), t('2026-11-15', -100, 'B')]),
        '2026-11-20',
      ),
    ).toEqual([]);
    expect(
      findRecurring(
        data([
          t('2026-09-15', -1000, 'C'),
          t('2026-10-15', -1000, 'C'),
          t('2026-11-15', -1200, 'C'),
        ]),
        '2026-11-20',
      ),
    ).toEqual([]);
  });

  it('drops a charge that has stopped', () => {
    const rows = data([
      t('2026-05-15', -900, 'Old app'),
      t('2026-06-15', -900, 'Old app'),
      t('2026-07-15', -900, 'Old app'),
    ]);
    expect(findRecurring(rows, '2026-11-23')).toEqual([]);
  });

  it('ignores money in and pending charges', () => {
    const rows = data([
      t('2026-09-01', 5000, 'Refunds Inc'),
      t('2026-10-01', 5000, 'Refunds Inc'),
      t('2026-11-01', 5000, 'Refunds Inc'),
      t('2026-09-03', -100, 'P'),
      t('2026-10-03', -100, 'P'),
      t('2026-11-03', -100, 'P', { pending: true }),
    ]);
    expect(findRecurring(rows, '2026-11-05')).toEqual([]);
  });

  it('leaves out credit card payments (the purchases are counted already), not other loans', () => {
    const card = {
      category: 'LOAN_PAYMENTS',
      categoryDetailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT',
    };
    const student = {
      category: 'LOAN_PAYMENTS',
      categoryDetailed: 'LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT',
    };
    const rows = data([
      t('2026-09-23', -6400, 'WF Credit Card', card),
      t('2026-10-23', -6400, 'WF Credit Card', card),
      t('2026-11-23', -6400, 'WF Credit Card', card),
      t('2026-09-28', -26635, 'Student loans', student),
      t('2026-10-28', -26635, 'Student loans', student),
      t('2026-11-28', -26635, 'Student loans', student),
    ]);
    expect(findRecurring(rows, '2026-11-28').map((r) => r.merchant)).toEqual(['Student loans']);
  });
});

describe('findUnusual', () => {
  const cats = categoryIndex(DEFAULT_CATEGORIES);

  it('never flags a card payment or transfer', () => {
    const payment = t('2026-11-10', -90000, 'Card payment', { category: 'LOAN_PAYMENTS' });
    expect(
      findUnusual([payment], { since: '2026-11-01', thresholdCents: 20000, categories: cats }),
    ).toEqual([]);
  });

  const history = [
    t('2026-08-01', -5000, 'Grocer'),
    t('2026-09-01', -6000, 'Grocer'),
    t('2026-10-01', -5500, 'Grocer'),
  ];

  it('flags a charge at least 3× the usual once there are 3 earlier ones', () => {
    const big = t('2026-11-10', -16500, 'Grocer');
    const [u] = findUnusual([...history, big], {
      since: '2026-11-01',
      thresholdCents: 20000,
      categories: cats,
    });
    expect(u).toMatchObject({ id: big.id, reason: 'large', usualCents: 5500, multiple: 3 });
  });

  it('does not flag a small charge that is only a few dollars over a tiny usual', () => {
    const lunch = [
      t('2026-08-01', -500, 'Burger place'),
      t('2026-09-01', -550, 'Burger place'),
      t('2026-10-01', -475, 'Burger place'),
    ];
    // 3.4× the usual $5.00, but only $17 more.
    expect(
      findUnusual([...lunch, t('2026-11-10', -1700, 'Burger place')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toEqual([]);
    // $25 or more over the usual is flagged.
    expect(
      findUnusual([...lunch, t('2026-11-10', -3000, 'Burger place')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toHaveLength(1);
  });

  it('does not flag just under 3×, or with fewer than 3 earlier charges', () => {
    expect(
      findUnusual([...history, t('2026-11-10', -16499, 'Grocer')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toEqual([]);
    expect(
      findUnusual([t('2026-10-01', -100, 'Rare'), t('2026-11-10', -100000, 'Rare')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toEqual([]);
  });

  it('flags a first charge at or above the threshold at a new merchant', () => {
    const first = t('2026-11-12', -20000, 'Furniture Co');
    expect(
      findUnusual([first], { since: '2026-11-01', thresholdCents: 20000, categories: cats })[0],
    ).toMatchObject({
      reason: 'new',
    });
    expect(
      findUnusual([t('2026-11-12', -19999, 'Lamp Co')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toEqual([]);
  });

  it('only looks at charges since the given date', () => {
    expect(
      findUnusual([t('2026-10-12', -50000, 'Old big')], {
        since: '2026-11-01',
        thresholdCents: 20000,
        categories: cats,
      }),
    ).toEqual([]);
  });
});
