import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataProvider } from '../../app/DataProvider';
import { ViewProvider } from '../../app/ViewProvider';
import { expectNoAxeViolations } from '../../test/axe';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { bank, NOW } from '../../test/screens';
import { SharesPage } from './SharesPage';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderRecord() {
  return render(
    <MemoryRouter initialEntries={['/shares/record']}>
      <DataProvider>
        <ViewProvider>
          <Routes>
            <Route path="/shares/record" element={<SharesPage view="record" />} />
          </Routes>
        </ViewProvider>
      </DataProvider>
    </MemoryRouter>,
  );
}

const lot = (
  ticker: string,
  date: string,
  costCents: number,
  more: Record<string, unknown> = { account: 'roth' },
) => ({
  id: `lot${ticker.padEnd(19, 'A')}`,
  data: {
    ticker,
    owner: 'p1',
    date,
    sharesE4: 100_000,
    costCents,
    aspp: false,
    sales: [] as { date: string; sharesE4: number; proceedsCents: number }[],
    createdAt: '2026-11-23T00:00:00.000Z',
    ...more,
  },
});

const quote = (ticker: string, closeCents: number, more: Record<string, unknown> = {}) => ({
  ticker,
  name: `${ticker} Corp`,
  fetchedAt: '2026-11-23T08:00:00.000Z',
  asOf: '2026-11-21',
  closeCents,
  yearLowCents: 1_000,
  yearHighCents: 90_000,
  returnBps: { y1: 1234, y3: null, y5: null },
  dividend12mCents: 240,
  pe: { now: 1450, avg5y: null, note: null },
  ...more,
});

const serve = (lots: unknown[], quotes: unknown[], watched: string[] = []) =>
  fakeApi({
    'GET /api/data': () => ({
      body: dataBody({
        banks: [bank({ lastSyncAt: '2026-11-23T14:59:00.000Z' })],
        lots,
        quotes,
        watchlist: watched.map((ticker) => ({
          id: `watch${ticker.padEnd(17, 'A')}`,
          data: {
            ticker,
            addedOn: '2026-11-01',
            addedCloseCents: 12_500,
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        })),
        sharesSetup: { prices: true, earnings: true },
      }),
    }),
  });

describe('Shares: Record', () => {
  it('says what will show before any stock is in a Roth IRA', async () => {
    serve([lot('BNKA', '2026-03-31', 144_631, {})], [quote('BNKA', 18_493)]);
    renderRecord();
    expect(await screen.findByRole('heading', { name: 'Your stocks against VOO' })).toBeVisible();
    expect(screen.getByText(/No stock lots in a Roth IRA yet\./)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Lot by lot' })).not.toBeInTheDocument();
    expect(
      screen.getByText(/What counts: lots held in a Roth IRA, leaving out VOO\./),
    ).toBeVisible();
  });

  it('sets the Roth IRA stocks against the same dollars in VOO, lot by lot', async () => {
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 5000, tickers: ['VOO'], catchAll: false },
          { id: 'tilt', name: 'Tilt', targetBps: 2000, tickers: ['AVUV'], catchAll: false },
          { id: 'stocks', name: 'Stocks', targetBps: 3000, tickers: [], catchAll: true },
        ],
        apart: ['BNKA'],
      }),
    );
    const june = '2026-06-01';
    serve(
      [
        lot('AAA', june, 100_000),
        // Bought on the day of the last close, and not marked yet.
        lot('BBB', '2026-11-21', 50_000),
        // None of these count: taxable, the benchmark, a named fund, held apart.
        lot('CCC', june, 100_000, {}),
        lot('VOO', june, 100_000),
        lot('AVUV', june, 100_000),
        lot('BNKA', june, 100_000),
      ],
      [
        quote('AAA', 12_000, { since: { [june]: { total: 1.23, price: 1.2 } } }),
        quote('BBB', 5_000),
        quote('VOO', 60_000, { since: { [june]: { total: 1.1, price: 1.09 } } }),
      ],
      ['AAA'],
    );
    const { container } = renderRecord();

    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent ===
            'Since Jun 1, 2026, your stocks are $130.00 ahead of the same dollars in VOO.',
      ),
    ).toBeVisible();
    const section = screen.getByRole('region', { name: 'Your stocks against VOO' });
    const fact = (term: string) => within(section).getByText(term).closest('div');
    expect(fact('Paid for the lots')).toHaveTextContent('$1,000.00');
    expect(fact('Worth now, with what was sold')).toHaveTextContent('$1,200.00');
    expect(fact('With dividends reinvested')).toHaveTextContent('$1,230.00');
    expect(fact('The same dollars in VOO')).toHaveTextContent('$1,100.00');
    expect(fact('Ahead of VOO')).toHaveTextContent('+$130.00 (+11.8%)');
    expect(section).toHaveTextContent(
      "It stands on 5 months, to the Nov 21, 2026 close. A real edge of ordinary size still trails about one time in four over five years, so read this as a record, not a verdict. 1 lot waits for a price refresh and isn't in these figures.",
    );
    expect(section).toHaveTextContent(
      'What counts: lots held in a Roth IRA, leaving out VOO and AVUV, and BNKA held apart.',
    );

    const rows = within(screen.getByRole('list', { name: 'Lots against VOO' })).getAllByRole(
      'listitem',
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(
      'AAA, bought Jun 1, 2026+$130.00Paid $1,000.00. Worth $1,200.00 at the last close.With dividends reinvested: $1,230.00. The same dollars in VOO: $1,100.00.',
    );
    expect(rows[1]).toHaveTextContent(
      "BBB, bought Nov 21, 2026WaitingPaid $500.00. Worth $500.00 at the last close.BBB's close for one of its days isn't in yet. It follows the next price refresh.",
    );
    expect(
      within(screen.getByRole('list', { name: 'Lots against VOO' })).getByRole('link', {
        name: 'AAA',
      }),
    ).toHaveAttribute('href', '/shares/stock/AAA');

    const ranks = within(
      screen.getByRole('list', { name: 'Ranks of the stocks you hold' }),
    ).getAllByRole('listitem');
    expect(ranks.map((li) => li.textContent)).toEqual([
      "AAANot ranked: its figures haven't been worked out yet",
      "BBBNot on your watchlist, so it isn't ranked",
    ]);
    expect(screen.getByRole('region', { name: 'Where your stocks rank now' })).toHaveTextContent(
      "Nothing sold in the last 12 months. A sale inside a Roth IRA isn't taxed.",
    );
    await expectNoAxeViolations(container);
  });

  it('shows a lot behind VOO, a sale, and nothing compared yet', async () => {
    const june = '2026-06-01';
    const sold = '2026-09-01';
    serve(
      [
        lot('AAA', june, 100_000, {
          account: 'roth',
          sales: [{ date: sold, sharesE4: 100_000, proceedsCents: 95_000 }],
        }),
      ],
      [
        quote('VOO', 60_000, {
          since: { [june]: { total: 1.1, price: 1.1 }, [sold]: { total: 1.1, price: 1.1 } },
        }),
      ],
    );
    renderRecord();
    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent ===
            'Since Jun 1, 2026, your stocks are $50.00 behind the same dollars in VOO.',
      ),
    ).toBeVisible();
    const section = screen.getByRole('region', { name: 'Your stocks against VOO' });
    expect(within(section).getByText('Behind VOO').closest('div')).toHaveTextContent(
      '−$50.00 (−5.0%)',
    );
    expect(screen.getByRole('list', { name: 'Lots against VOO' })).toHaveTextContent(
      "AAA, bought Jun 1, 2026−$50.00Paid $1,000.00. Sold for $950.00.With dividends reinvested: $950.00. The same dollars in VOO: $1,000.00.It was sold in full and is no longer watched, so the dividends it paid aren't counted.",
    );
    const ranks = screen.getByRole('region', { name: 'Where your stocks rank now' });
    expect(ranks).toHaveTextContent('None of these lots is still held.');
    expect(ranks).toHaveTextContent('Sold in the last 12 months: $950.00. A sale inside');
  });

  it('waits when no lot can be compared yet', async () => {
    serve([lot('AAA', '2026-11-21', 100_000)], [quote('AAA', 10_000)], ['AAA']);
    renderRecord();
    expect(
      await screen.findByText(
        '1 lot recorded, waiting for a price refresh before it can be compared.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('list', { name: 'Lots against VOO' })).toHaveTextContent(
      "AAA's close for one of its days isn't in yet.",
    );
  });
});
