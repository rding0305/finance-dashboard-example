import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataProvider } from '../../app/DataProvider';
import { ViewProvider } from '../../app/ViewProvider';
import { expectNoAxeViolations } from '../../test/axe';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { bank, NOW } from '../../test/screens';
import { ScoreSettingsPage } from './ScoreSettings';
import { SharesPage } from './SharesPage';
import { StockPage } from './StockPage';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Shares at an address, with every Shares route, as the app mounts them. */
function renderShares(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <DataProvider>
        <ViewProvider>
          <Routes>
            <Route path="/shares" element={<SharesPage view="check-in" />} />
            <Route path="/shares/holdings" element={<SharesPage view="holdings" />} />
            <Route path="/shares/watchlist" element={<SharesPage view="watchlist" />} />
            <Route path="/shares/settings" element={<ScoreSettingsPage />} />
            <Route path="/shares/stock/:ticker" element={<StockPage />} />
          </Routes>
        </ViewProvider>
      </DataProvider>
    </MemoryRouter>,
  );
}

const lot = (id: string, date: string, sharesE4: number, costCents: number, ticker = 'BNKA') => ({
  id,
  data: {
    ticker,
    owner: 'p1',
    date,
    sharesE4,
    costCents,
    aspp: true,
    sales: [] as { date: string; sharesE4: number; proceedsCents: number }[],
    createdAt: '2026-11-23T00:00:00.000Z',
  },
});

const bnka = {
  ticker: 'BNKA',
  name: 'Northwind Financial',
  fetchedAt: '2026-11-23T08:00:00.000Z',
  asOf: '2026-11-21',
  closeCents: 18_493,
  yearLowCents: 15_000,
  yearHighCents: 22_000,
  returnBps: { y1: 1234, y3: -500, y5: null },
  dividend12mCents: 240,
  pe: { now: 1450, avg5y: 1100, note: null },
};

const nvda = {
  ...bnka,
  ticker: 'NVDA',
  name: 'NVIDIA Corp',
  closeCents: 14_000,
  dividend12mCents: 0,
  pe: { now: null, avg5y: null, note: 'losses' },
};

const watch = (ticker: string, extra: Record<string, unknown> = {}) => ({
  id: `watch${ticker.padEnd(17, 'A')}`,
  data: {
    ticker,
    addedOn: '2026-11-01',
    addedCloseCents: 12_500,
    createdAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  },
});

function body(overrides: Record<string, unknown> = {}) {
  return dataBody({
    banks: [bank({ lastSyncAt: '2026-11-23T14:59:00.000Z' })],
    lots: [
      lot('lotMARCHAAAAAAAAAAAAAA', '2026-03-31', 79_280, 144_631),
      lot('lotAPRILAAAAAAAAAAAAAA', '2026-04-30', 75_600, 144_623),
    ],
    watchlist: [watch('NVDA')],
    quotes: [bnka, nvda],
    sharesSetup: { prices: true, earnings: true },
    ...overrides,
  });
}

const serve = (overrides: Record<string, unknown> = {}, more: Parameters<typeof fakeApi>[0] = {}) =>
  fakeApi({ 'GET /api/data': () => ({ body: body(overrides) }), ...more });

/** The tickers on the Watchlist, in the order shown. */
const tickersShown = async () =>
  within(await screen.findByRole('list', { name: 'Watched stocks' }))
    .getAllByRole('link')
    .map((a) => a.getAttribute('href')?.split('/').pop());

const rowOf = async (ticker: string) => {
  const list = await screen.findByRole('list', { name: 'Watched stocks' });
  const row = within(list)
    .getAllByRole('link')
    .find((a) => a.getAttribute('href') === `/shares/stock/${ticker}`);
  if (!row) throw new Error(`No ${ticker} row`);
  return row;
};

/** All four design M figures at one value: a higher one ranks higher. */
const designM = (v: number, over: Record<string, number | null> = {}) => ({
  asOf: '2026-10-30',
  cashProfitability: v,
  cashValue: v,
  netPayoutYield: v,
  residualMomentum: v,
  momentumMonth: '2026-10',
  momentumEstimatedMonths: 2,
  workings: {},
  ...over,
});

// The score fixtures: DDD ranks first (every figure the highest), AAA last (#4 of 4). The older
// figures stay on each stock as published numbers, and rank nothing.
const figures = (ticker: string, mom: number, ey: number) => ({
  ticker,
  sic: 3674,
  asOf: '2026-10-30',
  designM: designM(ey / 1000),
  history: { prior11m: mom, vol1y: 2000, maxDrawdown1y: -1000 },
  fundamentals: {
    asOf: '2026-09-30',
    latestBalance: '2026-09-30',
    earningsYield: ey,
    bookToMarket: null,
    fcfYield: null,
    grossProfitability: null,
    assetGrowth: 500,
  },
});
const four = [
  figures('AAA', 3000, 100),
  figures('BBB', 2000, 200),
  figures('CCC', 1000, 300),
  figures('DDD', 0, 900),
];
const fourQuotes = four.map((f) => ({ ...bnka, ...f, name: null }));
const fourWatched = ['AAA', 'BBB', 'CCC', 'DDD'].map((t) => watch(t));
const heldAaa = lot('lotAAAAAAAAAAAAAAAAAAA', '2026-03-31', 10_000, 15_000, 'AAA');
const snap = (month: string) => ({ month, takenAt: `${month}-28T08:00:00.000Z`, stocks: four });
const scoredBody = (extra: Record<string, unknown> = {}) => ({
  lots: [],
  watchlist: fourWatched,
  quotes: fourQuotes,
  ...extra,
});
const heldBody = (snapshots: unknown[]) => scoredBody({ lots: [heldAaa], snapshots });
/**
 * AAA was first bought on March 31, 2026, so its yearly review is each April, read from March's
 * month-end. These put the clock in its first review month, with that month-end saved.
 */
const REVIEW_DAY = new Date('2027-04-12T15:00:00Z');
const atReview = [snap('2027-02'), snap('2027-03')];

describe('Shares: the four views', () => {
  it('opens on Check-in, with Holdings, the Watchlist and the Record as subtabs', async () => {
    serve();
    renderShares('/shares');
    const nav = await screen.findByRole('navigation', { name: 'Shares views' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Check-in', '/shares'],
      ['Holdings', '/shares/holdings'],
      ['Watchlist', '/shares/watchlist'],
      ['Record', '/shares/record'],
    ]);
    expect(links[0]).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'November check-in' })).toBeInTheDocument();
    await userEvent.setup().click(within(nav).getByRole('link', { name: 'Watchlist' }));
    expect(await screen.findByRole('heading', { name: 'Watchlist' })).toBeInTheDocument();
  });
});

describe('Shares: Holdings', () => {
  it('shows each lot’s worth, gain and long-term date, and the stock’s totals', async () => {
    serve();
    renderShares('/shares/holdings');
    const stocks = await screen.findByRole('list', { name: 'Shares by stock' });
    // The name opens the stock's own page.
    expect(
      within(stocks).getByRole('link', { name: 'Northwind Financial (BNKA)' }),
    ).toHaveAttribute('href', '/shares/stock/BNKA');
    // 15.488 shares at $184.93 is $2,864.20; they cost $2,892.54.
    expect(within(stocks).getByText('$2,864.20')).toBeInTheDocument();
    expect(within(stocks).getByText(/15\.488 shares in 2 lots/)).toBeInTheDocument();
    expect(
      within(stocks).getByText(/Next: the Mar 31, 2026 lot, long-term from Apr 1, 2027/),
    ).toBeInTheDocument();

    const lots = screen.getByRole('list', { name: 'Lots held' });
    const march = within(lots).getByText('BNKA, Mar 31, 2026').closest('li');
    expect(march).not.toBeNull();
    if (!march) return;
    expect(within(march).getByText('$1,466.13')).toBeInTheDocument();
    expect(within(march).getByText('+$19.82')).toBeInTheDocument();
    expect(within(march).getByText(/Long-term from Apr 1, 2027, in 129 days/)).toBeInTheDocument();
    expect(screen.getByText('Prices from the Nov 21, 2026 close.')).toBeInTheDocument();
    // The watchlist is its own view now.
    expect(screen.queryByRole('list', { name: 'Watched stocks' })).not.toBeInTheDocument();
  });

  it('adds a lot from the brokerage’s shares and price per share', async () => {
    const { calls } = serve(
      { lots: [] },
      { 'POST /api/edit/lot-save': () => ({ body: { ok: true, id: 'lotNEWAAAAAAAAAAAAAAAA' } }) },
    );
    const user = userEvent.setup();
    renderShares('/shares/holdings');
    await user.click(await screen.findByRole('button', { name: 'Add a lot' }));
    const form = screen.getByRole('form', { name: 'Add a lot' });
    await user.type(within(form).getByLabelText('Day bought'), '2026-05-31');
    await user.type(within(form).getByLabelText('Shares'), '11.544');
    await user.type(within(form).getByLabelText('Price paid per share'), '187.93');
    expect(within(form).getByText('$2,169.46')).toBeInTheDocument();
    await user.click(within(form).getByRole('button', { name: 'Add lot' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/lot-save')?.body).toEqual({
      lot: {
        ticker: 'BNKA',
        owner: 'p1',
        date: '2026-05-31',
        sharesE4: 115_440,
        costCents: 216_946,
        aspp: true,
        sales: [],
      },
    });
  });

  it('adds a lot held in a Roth IRA, and refuses a stock purchase plan lot there', async () => {
    const { calls } = serve(
      { lots: [] },
      { 'POST /api/edit/lot-save': () => ({ body: { ok: true, id: 'lotNEWAAAAAAAAAAAAAAAA' } }) },
    );
    const user = userEvent.setup();
    renderShares('/shares/holdings');
    await user.click(await screen.findByRole('button', { name: 'Add a lot' }));
    const form = screen.getByRole('form', { name: 'Add a lot' });
    await user.type(within(form).getByLabelText('Day bought'), '2026-11-03');
    await user.type(within(form).getByLabelText('Shares'), '2.5');
    await user.type(within(form).getByLabelText('Price paid per share'), '120');
    // A new lot starts in the taxable account.
    expect(within(form).getByLabelText(/^Held in/)).toHaveValue('taxable');
    await user.selectOptions(within(form).getByLabelText(/^Held in/), 'Roth IRA');
    // The plan box is ticked by default: the plan's shares can't be in a Roth IRA.
    await user.click(within(form).getByRole('button', { name: 'Add lot' }));
    expect(
      within(form).getByText(
        "A stock purchase plan lot can't be in a Roth IRA. Untick the plan or pick the taxable account.",
      ),
    ).toBeInTheDocument();
    expect(calls.find((c) => c.route === 'POST /api/edit/lot-save')).toBeUndefined();
    await user.click(
      within(form).getByLabelText('Bought through the employee stock purchase plan'),
    );
    await user.click(within(form).getByRole('button', { name: 'Add lot' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/lot-save')?.body).toEqual({
      lot: {
        ticker: 'BNKA',
        owner: 'p1',
        date: '2026-11-03',
        sharesE4: 25_000,
        costCents: 30_000,
        aspp: false,
        account: 'roth',
        sales: [],
      },
    });
  });

  it('warns that a sale at a loss may fall under the wash-sale rule', async () => {
    serve({
      lots: [
        // 6.742 shares bought at $214.51: below its cost at $184.93.
        lot('lotLOSSAAAAAAAAAAAAAAA', '2026-08-31', 67_420, 144_623),
        // The plan bought again three weeks ago, above today's price too? No: at $182.43, a gain.
        lot('lotNEWAAAAAAAAAAAAAAAA', '2026-10-31', 79_280, 144_631),
      ],
    });
    renderShares('/shares/holdings');
    const lots = await screen.findByRole('list', { name: 'Lots held' });
    const august = within(lots).getByText('BNKA, Aug 31, 2026').closest('li');
    expect(august).toHaveTextContent(
      'A sale at a loss now may fall under the wash-sale rule: BNKA was bought on Oct 31, 2026, and the stock purchase plan buys it again within 30 days. If so, the loss on as many shares as are bought is put off until those shares are sold.',
    );
    // The October lot is at a gain: nothing to warn about.
    const october = within(lots).getByText('BNKA, Oct 31, 2026').closest('li');
    expect(october).not.toHaveTextContent('wash-sale');
  });

  it('shows a Roth IRA lot without the one-year wait', async () => {
    const roth = lot('lotROTHAAAAAAAAAAAAAAA', '2026-11-03', 10_000, 15_000);
    serve({ lots: [{ ...roth, data: { ...roth.data, aspp: false, account: 'roth' } }] });
    renderShares('/shares/holdings');
    const stocks = await screen.findByRole('list', { name: 'Shares by stock' });
    expect(stocks).toHaveTextContent(
      "The lot is in a Roth IRA: a sale isn't taxed, so there is no one-year wait.",
    );
    const lots = screen.getByRole('list', { name: 'Lots held' });
    expect(lots).toHaveTextContent('1 shares at $150.00, in a Roth IRA.');
    expect(lots).toHaveTextContent(
      "A sale isn't taxed in a Roth IRA, so there is no one-year wait.",
    );
    expect(lots).not.toHaveTextContent('Long-term from');
  });

  it('works out a sale without saving anything', async () => {
    const { calls } = serve();
    const user = userEvent.setup();
    renderShares('/shares/holdings');
    await user.click(await screen.findByRole('checkbox', { name: /BNKA, Mar 31, 2026/ }));
    await user.selectOptions(screen.getByLabelText('Put the money in'), 'NVDA');
    expect(
      screen.getByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent ===
            'Selling that lot would bring $1,466.13. Gain realized: $0.00 long-term and +$19.82 short-term.',
      ),
    ).toBeInTheDocument();
    const split = screen.getByRole('list', { name: 'Your shares before and after' });
    expect(within(split).getByText('100.0% now, 48.8% after')).toBeInTheDocument();
    expect(within(split).getByText('0.0% now, 51.2% after')).toBeInTheDocument();
    expect(calls.every((c) => c.route === 'GET /api/data')).toBe(true);
  });

  it('says when prices aren’t set up, and still lists lots at cost', async () => {
    serve({ quotes: [], sharesSetup: { prices: false, earnings: false } });
    renderShares('/shares/holdings');
    expect(await screen.findByText(/Prices aren't set up yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh prices' })).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Shares by stock' })).toHaveTextContent('$2,892.54');
  });
});

describe('Shares: target allocation', () => {
  async function setUp() {
    serve();
    const user = userEvent.setup();
    const { container } = renderShares('/shares/holdings');
    await user.click(await screen.findByRole('button', { name: 'Set up buckets' }));
    return { user, container };
  }
  const nth = (label: string, i: number) => {
    const el = screen.getAllByLabelText(label)[i];
    if (!el) throw new Error(`No ${label} #${String(i)}`);
    return el;
  };

  it('compares what you hold with your buckets, and marks the one furthest below target', async () => {
    const { user, container } = await setUp();
    await user.type(nth('Bucket name', 0), 'Core');
    await user.type(nth('Target (%)', 0), '50');
    await user.type(nth('Tickers in it', 0), 'voo');
    await user.click(screen.getByRole('button', { name: 'Add a bucket' }));
    await user.type(nth('Bucket name', 1), 'Satellite');
    await user.type(nth('Target (%)', 1), '50');
    await user.click(nth('Everything else goes here', 1));
    expect(screen.getByText('Targets add up to 100% of 100%.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save buckets' }));

    const table = await screen.findByRole('table', {
      name: 'Buckets: value, current and target share, drift',
    });
    const core = within(table).getByRole('rowheader', { name: /^Core/ }).closest('tr');
    const sat = within(table)
      .getByRole('rowheader', { name: /^Satellite/ })
      .closest('tr');
    // BNKA isn't named anywhere, so it rolls into Satellite: 100% there, nothing in Core.
    expect(sat).toHaveTextContent('BNKA');
    expect(sat).toHaveTextContent('100.0%50.0%+50.0%');
    expect(core).toHaveTextContent('$00.0%50.0%−50.0%');
    expect(within(core as HTMLElement).getByText('Furthest below target')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Current: Satellite 100.0%' })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Target: Core 50.0%, Satellite 50.0%' }),
    ).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('shares-allocation') ?? '{}')).toMatchObject({
      buckets: [
        { name: 'Core', targetBps: 5000, tickers: ['VOO'], catchAll: false },
        { name: 'Satellite', targetBps: 5000, tickers: [], catchAll: true },
      ],
    });

    // The next contribution, $1,400 by default, all to Core: a preview only.
    expect(screen.getByLabelText('Next contribution $')).toHaveValue('1400');
    expect(screen.getByText('If all $1,400 went to Core:')).toBeInTheDocument();
    const after = screen.getByRole('table', { name: 'Buckets after $1,400 more in Core' });
    expect(within(after).getByRole('rowheader', { name: /^Core/ }).closest('tr')).toHaveTextContent(
      '$1,400',
    );
    await expectNoAxeViolations(container);
  });

  it('keeps a stock you name as held apart out of every bucket', async () => {
    const { user, container } = await setUp();
    await user.type(nth('Bucket name', 0), 'Core');
    await user.type(nth('Target (%)', 0), '60');
    await user.type(nth('Tickers in it', 0), 'VOO');
    await user.click(screen.getByRole('button', { name: 'Add a bucket' }));
    await user.type(nth('Bucket name', 1), 'Satellite');
    await user.type(nth('Target (%)', 1), '40');
    await user.click(nth('Everything else goes here', 1));
    // Named both apart and in a bucket: one or the other.
    await user.type(screen.getByLabelText(/^Held apart from the buckets/), 'voo');
    await user.click(screen.getByRole('button', { name: 'Save buckets' }));
    expect(
      await screen.findByText('VOO is held apart and also in Core; take it out of one.'),
    ).toBeInTheDocument();
    expect(localStorage.getItem('shares-allocation')).toBeNull();

    await user.clear(screen.getByLabelText(/^Held apart from the buckets/));
    await user.type(screen.getByLabelText(/^Held apart from the buckets/), 'bnka');
    await user.click(screen.getByRole('button', { name: 'Save buckets' }));
    const table = await screen.findByRole('table', {
      name: 'Buckets: value, current and target share, drift',
    });
    // BNKA would roll into Satellite; held apart, it is in neither bucket.
    expect(table).not.toHaveTextContent('BNKA');
    expect(
      screen.getByText('Nothing is in a bucket yet, so every bucket is at 0%.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Target allocation' })).toHaveTextContent(
      'BNKA ($2,864) is held apart from the buckets and left out of these shares.',
    );
    // With every bucket at 0%, the largest target is the one furthest below.
    const core = within(table).getByRole('rowheader', { name: /^Core/ }).closest('tr');
    expect(within(core as HTMLElement).getByText('Furthest below target')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('shares-allocation') ?? '{}')).toMatchObject({
      apart: ['BNKA'],
    });
    // Editing again starts from what was saved.
    await user.click(screen.getByRole('button', { name: 'Edit buckets' }));
    expect(screen.getByLabelText(/^Held apart from the buckets/)).toHaveValue('BNKA');
    await expectNoAxeViolations(container);
  });

  it('refuses targets that don’t add up to 100%, and tickers that aren’t tickers', async () => {
    const { user } = await setUp();
    await user.type(nth('Bucket name', 0), 'Core');
    await user.type(nth('Target (%)', 0), '90');
    await user.type(nth('Tickers in it', 0), 'VOO, 1BAD');
    await user.click(screen.getByRole('button', { name: 'Save buckets' }));
    expect(
      await screen.findByText(`"1BAD" isn't a ticker (like VOO or BRK.B).`),
    ).toBeInTheDocument();
    expect(
      screen.getByText('The targets add up to 90%; they must add up to 100%.'),
    ).toBeInTheDocument();
    expect(localStorage.getItem('shares-allocation')).toBeNull();
  });

  it('shows stocks in no bucket on their own line when nothing takes the rest', async () => {
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 10_000, tickers: ['VOO'], catchAll: false },
        ],
      }),
    );
    serve();
    renderShares('/shares/holdings');
    const table = await screen.findByRole('table', {
      name: 'Buckets: value, current and target share, drift',
    });
    const rest = within(table)
      .getByRole('rowheader', { name: /^Not in a bucket/ })
      .closest('tr');
    expect(rest).toHaveTextContent('BNKA');
    expect(rest).toHaveTextContent('100.0%0.0%+100.0%');
    expect(screen.getByRole('button', { name: 'Edit buckets' })).toBeInTheDocument();
  });
});

describe('Shares: the Watchlist, one line a stock', () => {
  it('ranks the list by score, each row with its rank, labels and score, opening the stock', async () => {
    serve(scoredBody());
    const { container } = renderShares('/shares/watchlist');
    // DDD has the highest of all four figures, AAA the lowest.
    expect(await tickersShown()).toEqual(['DDD', 'CCC', 'BBB', 'AAA']);
    const top = await rowOf('DDD');
    expect(top).toHaveTextContent(/^#1DDDBuyscore \d+$/);
    // Buy is the top 12% (1 of 4); Trim the bottom 50% (2 of 4).
    expect(within(top).getByText('Buy')).toHaveClass('text-pine');
    expect(within(await rowOf('AAA')).getByText('Trim')).toHaveClass('text-mulberry');
    // The row is one line: the figures live on the stock's own page.
    expect(screen.queryByText('52-week range')).not.toBeInTheDocument();
    expect(screen.queryByText('More numbers')).not.toBeInTheDocument();
    expect(screen.getByText('All 4 stocks, highest score first.')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('says what the ranks are based on', async () => {
    serve(scoredBody({ watchlist: [...fourWatched, watch('NVDA')], snapshots: [snap('2026-10')] }));
    renderShares('/shares/watchlist');
    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent ===
            'Prices from the Oct 30, 2026 close. 4 of 5 watched stocks have a score; ranks are among those. Month-ends saved through Oct 2026. Every stock in it is at the Oct 30, 2026 close.',
      ),
    ).toBeInTheDocument();
  });

  it('says how much of the latest month-end is at its last close', async () => {
    const [first, ...rest] = four;
    const behind = { ...first, asOf: '2026-10-28' };
    serve(
      scoredBody({
        snapshots: [
          { month: '2026-10', takenAt: '2026-11-01T08:00:00.000Z', stocks: [behind, ...rest] },
        ],
      }),
    );
    renderShares('/shares/watchlist');
    expect(
      await screen.findByText(
        /Month-ends saved through Oct 2026\. 3 of 4 stocks in it are at the Oct 30, 2026 close; the rest are at earlier closes until their prices next refresh\./,
      ),
    ).toBeInTheDocument();
  });

  it('puts stocks without a score last, each saying why', async () => {
    serve(
      scoredBody({
        watchlist: [
          watch('ZZZZ', { addedCloseCents: null, notFound: true }),
          ...fourWatched,
          watch('VVV'),
          watch('BNK'),
          watch('OLD'),
        ],
        quotes: [
          ...fourQuotes,
          // Its cash profit could only be read from gross profit, and it has under 36 months of prices.
          {
            ...bnka,
            ticker: 'VVV',
            name: null,
            sic: 3674,
            designM: designM(0.2, { cashValue: null, residualMomentum: null }),
          },
          // A bank has every figure and still isn't ranked.
          { ...bnka, ticker: 'BNK', name: null, sic: 6021, designM: designM(0.95) },
          // A quote stored before the four figures existed, not fetched again yet.
          { ...bnka, ticker: 'OLD', name: null, sic: 3674 },
        ],
      }),
    );
    renderShares('/shares/watchlist');
    expect((await tickersShown()).slice(0, 4)).toEqual(['DDD', 'CCC', 'BBB', 'AAA']);
    const vvv = await rowOf('VVV');
    expect(vvv).toHaveTextContent('—VVVNo score: no cash value, residual momentum');
    expect(within(vvv).queryByText('Buy')).not.toBeInTheDocument();
    expect(await rowOf('BNK')).toHaveTextContent("No score: financial companies aren't ranked");
    expect(await rowOf('OLD')).toHaveTextContent(
      "No score: its figures haven't been worked out yet",
    );
    expect(await rowOf('ZZZZ')).toHaveTextContent('No score: ticker not known');
    // The bank's high figures don't push anyone down: DDD is still #1 of 4.
    expect(await rowOf('DDD')).toHaveTextContent(/^#1DDD/);
  });

  it('narrows the list by filter and by search, kept in the address', async () => {
    vi.setSystemTime(REVIEW_DAY);
    serve(heldBody(atReview));
    const user = userEvent.setup();
    renderShares('/shares/watchlist?show=held');
    expect(await tickersShown()).toEqual(['AAA']);
    expect(screen.getByRole('button', { name: 'Held 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1 of 4 stocks.')).toBeInTheDocument();
    // The counts say what each filter holds: Trim leaves out the held AAA, which shows Review.
    expect(screen.getByRole('button', { name: 'Trim 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All 4' }));
    expect(await tickersShown()).toEqual(['DDD', 'CCC', 'BBB', 'AAA']);
    await user.type(screen.getByLabelText('Find a stock'), 'cc');
    expect(await tickersShown()).toEqual(['CCC']);
    await user.clear(screen.getByLabelText('Find a stock'));
    await user.type(screen.getByLabelText('Find a stock'), 'nothing');
    expect(screen.queryByRole('list', { name: 'Watched stocks' })).not.toBeInTheDocument();
    expect(screen.getByText('0 of 4 stocks.')).toBeInTheDocument();
  });

  it('finds a stock by its name', async () => {
    serve();
    const user = userEvent.setup();
    renderShares('/shares/watchlist');
    const find = await screen.findByLabelText('Find a stock');
    // "all" is a search like any other (it's also the name of the first filter).
    await user.type(find, 'all');
    expect(find).toHaveValue('all');
    await user.clear(find);
    await user.type(find, 'nvidia');
    expect(await tickersShown()).toEqual(['NVDA']);
    // Found by its name, even though an unscored row shows why it has no score instead.
    expect(await rowOf('NVDA')).toHaveTextContent('No score:');
  });

  it('marks a held stock Held, and Review in place of Trim when its yearly review flags it', async () => {
    vi.setSystemTime(REVIEW_DAY);
    serve(heldBody(atReview));
    renderShares('/shares/watchlist');
    const aaa = await rowOf('AAA');
    expect(within(aaa).getByText('Held')).toBeInTheDocument();
    expect(within(aaa).getByText('Review')).toHaveClass('text-mulberry');
    expect(within(aaa).queryByText('Trim')).not.toBeInTheDocument();
    // A stock you only watch keeps its Trim label and gets no Review.
    const bbb = await rowOf('BBB');
    expect(within(bbb).getByText('Trim')).toBeInTheDocument();
    expect(bbb).not.toHaveTextContent('Review');
    await expectNoAxeViolations(screen.getByRole('list', { name: 'Watched stocks' }));
  });

  it('shows your Hold flag on a held stock, without a Review label', async () => {
    localStorage.setItem(
      'shares-holds',
      JSON.stringify({ AAA: { note: '' }, BBB: { note: 'old' } }),
    );
    vi.setSystemTime(REVIEW_DAY);
    serve(heldBody(atReview));
    renderShares('/shares/watchlist');
    const aaa = await rowOf('AAA');
    expect(within(aaa).getByText('Hold')).toHaveClass('text-cobalt');
    expect(within(aaa).queryByText('Review')).not.toBeInTheDocument();
    // A flag on a stock you don't hold is ignored.
    expect(within(await rowOf('BBB')).queryByText('Hold')).not.toBeInTheDocument();
  });

  it('adds held stocks not on the watchlist in one click', async () => {
    const { calls } = serve(
      {},
      {
        'POST /api/edit/watch-add-many': () => ({
          body: { ok: true, added: 1, already: 0, waiting: 0, notFound: [], full: [] },
        }),
      },
    );
    const user = userEvent.setup();
    renderShares('/shares/watchlist');
    await user.click(await screen.findByText('Add stocks'));
    // BNKA is held (the lots) but only NVDA is watched.
    await user.click(screen.getByRole('button', { name: 'Sync held tickers (1)' }));
    const sent = calls.find((c) => c.route === 'POST /api/edit/watch-add-many');
    expect(sent?.body).toEqual({ tickers: ['BNKA'] });
    expect(await screen.findByText(/^Added 1/)).toBeInTheDocument();
  });

  it('downloads the whole watchlist as a CSV, whatever is filtered', async () => {
    serve(
      scoredBody({ watchlist: [...fourWatched, watch('NVDA')], quotes: [...fourQuotes, nvda] }),
    );
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      blobs.push(b);
      return 'blob:https://app.test/csv';
    });
    URL.revokeObjectURL = vi.fn();
    const user = userEvent.setup();
    renderShares('/shares/watchlist?q=ddd');
    expect(await tickersShown()).toEqual(['DDD']);
    await user.click(screen.getByRole('button', { name: 'Download CSV' }));
    const lines = (await blobs[0]?.text())?.split('\r\n').filter(Boolean);
    expect(lines?.[0]).toMatch(/^Ticker,Name,Sector,SEC industry code,Prices as of,Close,/);
    // Every stock, in rank order, the unscored last.
    expect(lines?.slice(1).map((l) => l.split(',')[0])).toEqual([
      'DDD',
      'CCC',
      'BBB',
      'AAA',
      'NVDA',
    ]);
    expect(lines?.[5]).toBe(
      `NVDA,NVIDIA Corp,,,2026-11-21,140,150,220,12.34,-5,,0,0,,,${','.repeat(15)}2026-11-01,12,Earnings below zero over the last year`,
    );
  });

  it('watches a pasted list at once and leaves what wasn’t added in the box', async () => {
    const { calls } = serve(
      {},
      {
        'POST /api/edit/watch-add-many': () => ({
          body: { ok: true, added: 3, already: 1, waiting: 2, notFound: ['ZZZZ'], full: [] },
        }),
      },
    );
    const user = userEvent.setup();
    renderShares('/shares/watchlist');
    await user.click(await screen.findByText('Add stocks'));
    const box = screen.getByLabelText('Ticker');
    await user.click(box);
    // A pasted column keeps its breaks as commas (a one-line box would run them together).
    await user.paste('aapl\nMSFT\r\nnvda, zzzz\nGOOGL');
    expect(box).toHaveValue('aapl, MSFT, nvda, zzzz, GOOGL');
    await user.click(screen.getByRole('button', { name: 'Watch' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/watch-add-many')?.body).toEqual({
      tickers: ['AAPL', 'MSFT', 'NVDA', 'ZZZZ', 'GOOGL'],
    });
    expect(
      await screen.findByText(
        "Added 3 stocks. 1 was already on the list. Prices for 2 come with a refresh after the price source's hourly limit resets (it allows 50 requests an hour). No prices found for ZZZZ, so it wasn't added.",
      ),
    ).toBeInTheDocument();
    expect(box).toHaveValue('ZZZZ');
  });

  it('names anything in a list that isn’t a ticker, and sends nothing', async () => {
    const { calls } = serve();
    const user = userEvent.setup();
    renderShares('/shares/watchlist');
    await user.click(await screen.findByText('Add stocks'));
    await user.type(screen.getByLabelText('Ticker'), 'AAPL, 3M, MSFT{Enter}');
    expect(await screen.findByText(/3M isn't a ticker/)).toBeInTheDocument();
    expect(calls.every((c) => c.route === 'GET /api/data')).toBe(true);
  });

  it('opens the add box when nothing is watched yet', async () => {
    serve({ watchlist: [], lots: [] });
    renderShares('/shares/watchlist');
    expect(await screen.findByText(/No stocks watched yet/)).toBeInTheDocument();
    expect(screen.getByLabelText('Ticker')).toBeVisible();
  });
});

describe('Shares: a stock’s own page', () => {
  it('shows the stock’s published numbers', async () => {
    serve();
    const { container } = renderShares('/shares/stock/NVDA');
    expect(await screen.findByRole('heading', { name: 'NVIDIA Corp (NVDA)' })).toBeInTheDocument();
    expect(screen.getByText('$150.00 to $220.00')).toBeInTheDocument();
    expect(screen.getByText('+12.3% over 1 year, −5.0% over 3 years')).toBeInTheDocument();
    expect(screen.getByText('Earnings below zero over the last year')).toBeInTheDocument();
    expect(screen.getByText('+12.0%')).toBeInTheDocument();
    expect(screen.queryByText(/buy now|sell now/i)).not.toBeInTheDocument();
    // Opened cold, the way back is the Watchlist.
    expect(screen.getByRole('link', { name: 'Watchlist' })).toHaveAttribute(
      'href',
      '/shares/watchlist',
    );
    await expectNoAxeViolations(container);
  });

  it('opens from a Watchlist row, and Back returns to the same filtered list', async () => {
    serve(scoredBody());
    const user = userEvent.setup();
    renderShares('/shares/watchlist?show=label-Trim');
    expect(await tickersShown()).toEqual(['BBB', 'AAA']);
    await user.click(await rowOf('AAA'));
    expect(await screen.findByRole('heading', { name: 'AAA' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await tickersShown()).toEqual(['BBB', 'AAA']);
    expect(screen.getByRole('button', { name: 'Trim 2' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the longer list of facts behind More numbers, with a dash where there is none', async () => {
    const filled = {
      ...nvda,
      history: { prior11m: 1520, vol1y: 2875, maxDrawdown1y: -1834 },
      fundamentals: {
        asOf: '2026-10-26',
        earningsYield: 345,
        bookToMarket: 3512,
        fcfYield: null,
        grossProfitability: 2850,
        assetGrowth: -910,
      },
    };
    serve({ quotes: [bnka, filled] });
    const user = userEvent.setup();
    renderShares('/shares/stock/NVDA');
    const more = await screen.findByText('More numbers');
    const box = more.closest('details');
    if (!box) throw new Error('More numbers is not a details element');
    expect(within(box).getByText('Return 12 to 1 months ago')).not.toBeVisible();
    await user.click(more);
    const fact = (term: string) => within(box).getByText(term).nextElementSibling?.textContent;
    expect(fact('Return 12 to 1 months ago')).toBe('+15.2%');
    expect(fact('Volatility, last year (annualized)')).toBe('28.8%');
    expect(fact('Largest drop from a high, last year')).toBe('−18.3%');
    expect(fact('Earnings yield (E/P)')).toBe('3.5%');
    expect(fact('Book-to-market')).toBe('0.35');
    expect(fact('Free-cash-flow yield on enterprise value')).toBe('—');
    expect(fact('Gross profit to assets')).toBe('28.5%');
    expect(fact('Asset growth over a year')).toBe('−9.1%');
    expect(
      screen.getByText(/^Filing figures are from the balance sheet of Oct 26, 2026/),
    ).toBeInTheDocument();
  });

  it('says why there are no filing figures for a stock without filings', async () => {
    serve();
    renderShares('/shares/stock/NVDA');
    // NVDA's fixture reports losses but has no balance sheet: the general reason.
    expect(
      await screen.findByText(/^No filing figures: no balance sheet in the last 200 days/),
    ).toBeInTheDocument();
  });

  it('says where the SEC data stops when its last balance sheet is too old to use', async () => {
    const stale = {
      ...nvda,
      fundamentals: {
        asOf: null,
        latestBalance: '2026-03-31',
        earningsYield: null,
        bookToMarket: null,
        fcfYield: null,
        grossProfitability: null,
        assetGrowth: null,
      },
    };
    serve({ quotes: [bnka, stale] });
    renderShares('/shares/stock/NVDA');
    expect(
      await screen.findByText(
        /^No filing figures: the SEC's data for this company ends with the balance sheet of Mar 31, 2026/,
      ),
    ).toBeInTheDocument();
  });

  it('gives the score, the rank and each figure, and the workings down to the weighted sum', async () => {
    serve(scoredBody());
    const user = userEvent.setup();
    renderShares('/shares/stock/CCC');
    const stands = await screen.findByRole('region', { name: 'Where it stands' });
    // Third of four in every figure: a percentile of 66.7 in each.
    expect(stands).toHaveTextContent('Score 67, #2 of 4 with a score.');
    expect(stands).toHaveTextContent('Cash profitability, weight 4567');
    expect(stands).toHaveTextContent('Cash value, weight 1567');
    expect(stands).toHaveTextContent('Net payout yield, weight 1567');
    expect(stands).toHaveTextContent('Residual momentum, weight 2567');
    expect(stands).toHaveTextContent("The score is design M's, at the weights the test used");
    await user.click(screen.getByText('How the score is worked out'));
    const box = screen.getByText('How the score is worked out').closest('details');
    if (!box) throw new Error('No workings');
    expect(box).toHaveTextContent('Cash profitability 30.0%66.7 of 4');
    expect(box).toHaveTextContent('Residual momentum 0.3066.7 of 4');
    expect(box).toHaveTextContent(
      'Score = (45 × 66.7 + 15 × 66.7 + 15 × 66.7 + 25 × 66.7) ÷ 100 = 66.7.',
    );
    // The figures and where they come from are on the page too.
    expect(screen.getByRole('region', { name: 'Design M figures' })).toBeInTheDocument();
  });

  it('says which figures a stock is missing instead of scoring it on the rest', async () => {
    serve(
      scoredBody({
        watchlist: [watch('AAA'), watch('VVV'), watch('BNK')],
        quotes: [
          fourQuotes[0],
          {
            ...bnka,
            ticker: 'VVV',
            name: null,
            sic: 3674,
            designM: designM(0.2, { cashValue: null, residualMomentum: null }),
          },
          { ...bnka, ticker: 'BNK', name: null, sic: 6021, designM: designM(0.95) },
        ],
      }),
    );
    const { unmount } = renderShares('/shares/stock/VVV');
    expect(
      await screen.findByText(
        /No score: no cash value, residual momentum\. A stock is scored once it has all four figures\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Buy')).not.toBeInTheDocument();
    unmount();
    renderShares('/shares/stock/BNK');
    expect(await screen.findByRole('region', { name: 'Where it stands' })).toHaveTextContent(
      "No score: financial companies aren't ranked. A stock is scored once it has all four figures.",
    );
  });

  it('says when the price source doesn’t know a watched ticker', async () => {
    serve({ watchlist: [watch('ZZZZ', { addedCloseCents: null, notFound: true })] });
    renderShares('/shares/stock/ZZZZ');
    expect(await screen.findByText(/The price source doesn't know ZZZZ/)).toBeInTheDocument();
    expect(screen.getByText(/No score: ticker not known/)).toBeInTheDocument();
  });

  it('says so for a ticker you neither watch nor hold', async () => {
    serve();
    renderShares('/shares/stock/nope');
    expect(
      await screen.findByText("NOPE isn't on your watchlist, and you hold no shares of it."),
    ).toBeInTheDocument();
  });

  it('shows your position in a held stock, and keeps it from being removed', async () => {
    serve({ watchlist: [watch('BNKA')] });
    renderShares('/shares/stock/BNKA');
    const position = await screen.findByRole('region', { name: 'Your position' });
    expect(position).toHaveTextContent(
      '15.488 shares in 2 lots, cost $2,892.54, worth $2,864.20. Gain if all sold today: −$28.34 (−1.0%).',
    );
    expect(position).toHaveTextContent(
      'No lots are long-term yet. Next: the Mar 31, 2026 lot, long-term from Apr 1, 2027.',
    );
    expect(screen.getByText('Held')).toBeInTheDocument();
    const stop = screen.getByRole('button', { name: 'Stop watching BNKA' });
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute('title', 'Currently held in Lots');
    expect(stop).toHaveAccessibleDescription(
      'Currently held in Lots, so it stays on the watchlist.',
    );
  });

  it('stops watching a stock you don’t hold, and returns to the Watchlist', async () => {
    const { calls } = serve({}, { 'POST /api/edit/watch-delete': () => ({ body: { ok: true } }) });
    const user = userEvent.setup();
    renderShares('/shares/stock/NVDA');
    await user.click(await screen.findByRole('button', { name: 'Stop watching NVDA' }));
    expect(calls.find((c) => c.route === 'POST /api/edit/watch-delete')?.body).toEqual({
      id: watch('NVDA').id,
    });
    expect(await screen.findByRole('heading', { name: 'Watchlist' })).toBeInTheDocument();
  });

  it('marks a holding Hold with a note, kept in this browser', async () => {
    serve({ watchlist: [watch('BNKA')] });
    const user = userEvent.setup();
    renderShares('/shares/stock/BNKA');
    await user.click(await screen.findByLabelText('Hold BNKA'));
    await user.type(screen.getByLabelText('Why you hold BNKA'), 'LTCG lock');
    expect(JSON.parse(localStorage.getItem('shares-holds') ?? '{}')).toEqual({
      BNKA: { note: 'LTCG lock' },
    });
    // The badge, outlined in Cobalt, beside Held.
    expect(screen.getByText('Hold')).toHaveClass('text-cobalt');
    // Off again: gone from the page and from this browser.
    await user.click(screen.getByLabelText('Hold BNKA'));
    expect(screen.queryByText('Hold')).not.toBeInTheDocument();
    expect(localStorage.getItem('shares-holds')).toBe('{}');
  });

  describe('a held stock and its yearly review', () => {
    it('says when the next review is, outside its review month', async () => {
      serve(heldBody([snap('2026-09'), snap('2026-10')]));
      renderShares('/shares/stock/AAA');
      const stands = await screen.findByRole('region', { name: 'Where it stands' });
      // First bought March 31, 2026: reviewed each April, from the month after its anniversary.
      expect(stands).toHaveTextContent(
        'Reviewed each April. Next: April 2027. Your Mar 31, 2026 lot turns long-term on Apr 1, 2027.',
      );
      // #4 of 4 today, but nothing is checked between reviews.
      expect(screen.queryByText('Review')).not.toBeInTheDocument();
      expect(screen.queryByText('Trim')).not.toBeInTheDocument();
    });

    it("gives the review's working in its review month", async () => {
      vi.setSystemTime(REVIEW_DAY);
      serve(heldBody(atReview));
      renderShares('/shares/stock/AAA');
      const stands = await screen.findByRole('region', { name: 'Where it stands' });
      expect(stands).toHaveTextContent(
        'Review: #4 of 4 at the Mar 2027 month-end, outside the top half (the top 2).',
      );
      expect(screen.getByText('Review')).toHaveClass('text-mulberry');
      expect(screen.queryByText('Trim')).not.toBeInTheDocument();
    });

    it('keeps a large gain until its rank is lower still', async () => {
      vi.setSystemTime(REVIEW_DAY);
      // One share bought for $100 is worth $184.93: a gain of 85%, flagged only in the bottom 10%.
      const cheap = lot('lotAAAAAAAAAAAAAAAAAAA', '2026-03-31', 10_000, 10_000, 'AAA');
      const many = Array.from({ length: 20 }, (_, i) => `S${String(i).padStart(2, '0')}`);
      // AAA is #19 of 20: in the bottom 30%, above the bottom 10% (which starts below #18).
      const stocks = many.map((t, i) => ({ ...figures(t, 0, (20 - i) * 10) }));
      stocks[18] = { ...figures('AAA', 0, 20) };
      serve({
        lots: [cheap],
        watchlist: stocks.map((x) => watch(x.ticker)),
        quotes: stocks.map((x) => ({ ...bnka, ...x, name: null })),
        snapshots: [{ month: '2027-03', takenAt: '2027-03-31T08:00:00.000Z', stocks }],
      });
      renderShares('/shares/stock/AAA');
      const stands = await screen.findByRole('region', { name: 'Where it stands' });
      expect(stands).toHaveTextContent(
        'Review: #19 of 20 at the Mar 2027 month-end, in the bottom 10% (below #18). Its long-term lots show a gain of 85%, and a gain above 75% is flagged only in the bottom 10%.',
      );
    });

    it('lists the month-ends behind it, newest first, leaving out the month under way', async () => {
      vi.setSystemTime(REVIEW_DAY);
      serve(heldBody([...atReview, snap('2027-04')]));
      const user = userEvent.setup();
      renderShares('/shares/stock/AAA');
      await user.click(await screen.findByText('Month-end ranks'));
      const box = screen.getByText('Month-end ranks').closest('details');
      expect([...(box?.querySelectorAll('dt') ?? [])].map((t) => t.textContent)).toEqual([
        'Mar 2027, Oct 30, 2026 close',
        'Feb 2027, Oct 30, 2026 close',
      ]);
      expect(box).toHaveTextContent(
        /Mar 2027, Oct 30, 2026 close\d+, #4 of 4, outside the top half/,
      );
    });

    it('keeps a stock you marked Hold: no Review label, and the line says why', async () => {
      vi.setSystemTime(REVIEW_DAY);
      localStorage.setItem('shares-holds', JSON.stringify({ AAA: { note: '' } }));
      serve(heldBody(atReview));
      renderShares('/shares/stock/AAA');
      const stands = await screen.findByRole('region', { name: 'Where it stands' });
      expect(stands).toHaveTextContent(
        'outside the top half (the top 2). Your Hold flag keeps it.',
      );
      expect(screen.queryByText('Review')).not.toBeInTheDocument();
    });

    it('says when no month-end was saved for its review', async () => {
      vi.setSystemTime(REVIEW_DAY);
      serve(heldBody([]));
      renderShares('/shares/stock/AAA');
      expect(await screen.findByRole('region', { name: 'Where it stands' })).toHaveTextContent(
        'Its yearly review is this month, but no month-end rank was saved for March 2027.',
      );
      expect(screen.queryByText('Month-end ranks')).not.toBeInTheDocument();
      expect(screen.queryByText('Review')).not.toBeInTheDocument();
    });

    it('never reviews a financial company', async () => {
      vi.setSystemTime(REVIEW_DAY);
      serve({ quotes: [{ ...bnka, sic: 6021 }, nvda] });
      renderShares('/shares/stock/BNKA');
      expect(await screen.findByRole('region', { name: 'Where it stands' })).toHaveTextContent(
        "Financial companies aren't ranked, so it has no yearly review.",
      );
    });
  });
});

describe('Shares: score settings', () => {
  it('shows the fixed weights and the review lines, with nothing to change about either', async () => {
    serve(scoredBody());
    const { container } = renderShares('/shares/settings');
    expect(await screen.findByRole('heading', { name: 'The score' })).toBeInTheDocument();
    const weights = screen.getByText('Cash profitability').closest('dl');
    expect(weights).toHaveTextContent(
      'Cash profitability45%Cash value15%Net payout yield15%Residual momentum25%',
    );
    expect(screen.getByText(/The weights can't be changed/)).toBeInTheDocument();
    const lines = screen.getByText('A gain above 75%').closest('dl');
    expect(lines).toHaveTextContent(
      'A loss, or a gain up to 35%Outside the top halfA gain of 35% to 75%In the bottom 30%A gain above 75%In the bottom 10%',
    );
    // The old score's weights and the two-month-ends rule are gone.
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Month-ends in a row')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('labels the Watchlist by your own cutoffs, saved in this browser', async () => {
    serve(scoredBody());
    const user = userEvent.setup();
    renderShares('/shares/watchlist');
    expect(within(await rowOf('CCC')).queryByText('Buy')).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Score settings' }));
    const share = (await screen.findAllByLabelText('Share (%)'))[0];
    if (!share) throw new Error('No share field');
    await user.clear(share);
    // Emptied, it doesn't make sense: nothing is saved until it does.
    expect(screen.getByRole('status')).toHaveTextContent('a share above 0, up to 100');
    await user.type(share, '50');
    expect(JSON.parse(localStorage.getItem('shares-factor-settings') ?? '{}')).toEqual({
      labels: [
        { label: 'Buy', kind: 'top', percent: 50, tone: 'pine' },
        { label: 'Trim', kind: 'bottom', percent: 50, tone: 'mulberry' },
      ],
    });
    await user.click(screen.getByRole('button', { name: 'Back' }));
    // The ranking itself hasn't moved; the top half now carries your Buy label.
    expect(await tickersShown()).toEqual(['DDD', 'CCC', 'BBB', 'AAA']);
    expect(within(await rowOf('CCC')).getByText('Buy')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Score settings' }));
    await user.click(await screen.findByRole('button', { name: /^Reset to Buy top 12%/ }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(within(await rowOf('CCC')).queryByText('Buy')).not.toBeInTheDocument();
  });

  it('reads settings saved under the old score, keeping the labels and dropping the rest', async () => {
    localStorage.setItem(
      'shares-factor-settings',
      JSON.stringify({
        weights: { value: 0, quality: 25, momentum: 25, lowVol: 20 },
        labels: [{ label: 'Top', kind: 'top', percent: 25, tone: 'pine' }],
        rankWithin: 'sector',
        review: { percent: 50, checks: 1 },
      }),
    );
    serve(scoredBody());
    renderShares('/shares/watchlist');
    // Ranked by design M whatever the old weights said, under your own label.
    expect(await tickersShown()).toEqual(['DDD', 'CCC', 'BBB', 'AAA']);
    expect(within(await rowOf('DDD')).getByText('Top')).toBeInTheDocument();
  });
});

describe('Shares: Check-in', () => {
  const buckets = (catchAllFirst = false) =>
    JSON.stringify({
      buckets: [
        { id: 'core', name: 'Core', targetBps: 5000, tickers: ['VOO'], catchAll: catchAllFirst },
        { id: 'sat', name: 'Satellite', targetBps: 5000, tickers: [], catchAll: !catchAllFirst },
      ],
    });

  it('says in a sentence what your rules flag, then each step with its working', async () => {
    vi.setSystemTime(REVIEW_DAY);
    localStorage.setItem('shares-allocation', buckets());
    serve(heldBody(atReview));
    const { container } = renderShares('/shares');
    // AAA sits in Satellite (everything else), so Core is at 0% of 50%.
    expect(
      await screen.findByText('New cash goes to Core. 1 held stock to look at.'),
    ).toBeInTheDocument();
    const cash = screen.getByRole('region', { name: '4. Where new cash goes' });
    expect(cash).toHaveTextContent(
      "Money in the taxable account buys funds; the stocks are bought in the Roth IRA. Core is the fund bucket furthest below its target: it's 0.0% of your buckets against a target of 50.0%.",
    );
    expect(within(cash).getByLabelText('The cash is in')).toHaveValue('taxable');
    expect(within(cash).getByLabelText('Cash to invest this month $')).toHaveValue('1400');
    const held = screen.getByRole('list', { name: 'Held stocks flagged by their yearly review' });
    const aaa = within(held).getByRole('link');
    expect(aaa).toHaveAttribute('href', '/shares/stock/AAA');
    expect(aaa).toHaveTextContent(
      'AAAReview: #4 of 4 at the Mar 2027 month-end, outside the top half (the top 2).',
    );
    expect(screen.getByText('No lot turns long-term in the next 90 days.')).toBeInTheDocument();
    // The cash goes to Core, which names one fund: that is the answer, and the list of
    // top-ranked stocks stays folded.
    const top = screen.getByRole('region', { name: '5. What to buy' });
    expect(top).toHaveTextContent('$1,400.00 goes to Core: buy VOO.');
    expect(top.querySelector('details')).not.toHaveAttribute('open');
    expect(top).toHaveTextContent('1 with your top label');
    expect(within(top).getByRole('link', { hidden: true })).toHaveAttribute(
      'href',
      '/shares/stock/DDD',
    );
    await expectNoAxeViolations(container);
  });

  it('weighs a large gain only on taxable lots: a Roth IRA holding is reviewed on rank alone', async () => {
    vi.setSystemTime(REVIEW_DAY);
    // One share bought for $1: a gain far above 75%, so a taxable lot is flagged only in the
    // bottom 10%, and #4 of 4 isn't there.
    const cheap = lot('lotAAAAAAAAAAAAAAAAAAA', '2026-03-31', 10_000, 100, 'AAA');
    serve(scoredBody({ lots: [cheap], snapshots: atReview }));
    const first = renderShares('/shares');
    expect(await screen.findByText('No held stock is flagged.')).toBeInTheDocument();
    first.unmount();
    // The same lot in a Roth IRA: no tax to weigh, so it is flagged outside the top half.
    serve(
      scoredBody({
        lots: [{ ...cheap, data: { ...cheap.data, aspp: false, account: 'roth' } }],
        snapshots: atReview,
      }),
    );
    renderShares('/shares');
    expect(await screen.findByText('1 held stock to look at.')).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: 'Held stocks flagged by their yearly review' }),
    ).toHaveTextContent('outside the top half (the top 2)');
  });

  it('opens the top list when the cash goes to your bucket for individual stocks', async () => {
    // Core takes everything else here, so AAA fills it and Satellite is the one below target.
    localStorage.setItem('shares-check-in-account', 'roth');
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'etf', name: 'Funds', targetBps: 5000, tickers: ['AAA'], catchAll: false },
          { id: 'sat', name: 'Satellite', targetBps: 5000, tickers: [], catchAll: true },
        ],
      }),
    );
    serve(heldBody([snap('2026-09'), snap('2026-10')]));
    renderShares('/shares');
    const top = await screen.findByRole('region', { name: '5. What to buy' });
    expect(top.querySelector('details')).toHaveAttribute('open');
    expect(top).toHaveTextContent(
      '$1,400.00 goes to Satellite, your bucket for individual stocks. You hold 0 of 15.',
    );
    // AAA is held (as a fund here), so the rule picks from the other three, best first.
    const picks = within(top).getByRole('list', { name: 'What the buy rule gives' });
    const rows = within(picks).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/^DDD #1/);
    expect(rows.map((r) => r.textContent.slice(0, 3))).not.toContain('AAA');
    const labelled = within(top).getByRole('list', { name: "Top-ranked stocks you don't hold" });
    expect(within(labelled).getByRole('link')).toHaveTextContent(/#1 DDD Buy, score \d+/);
  });

  it('works out the amount from the cash you type, and buys one stock with it', async () => {
    localStorage.setItem('shares-check-in-account', 'roth');
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'etf', name: 'Funds', targetBps: 5000, tickers: ['AAA'], catchAll: false },
          { id: 'sat', name: 'Satellite', targetBps: 5000, tickers: [], catchAll: true },
        ],
      }),
    );
    serve(heldBody([snap('2026-09'), snap('2026-10')]));
    renderShares('/shares');
    const user = userEvent.setup();
    const field = await screen.findByLabelText('Cash to invest this month $');
    await user.clear(field);
    const top = screen.getByRole('region', { name: '5. What to buy' });
    // No amount: the rule still names the stock, without a dollar figure.
    expect(top).toHaveTextContent("This month's cash goes to Satellite");
    const first = () =>
      within(within(top).getByRole('list', { name: 'What the buy rule gives' })).getAllByRole(
        'listitem',
      );
    expect(first()).toHaveLength(1);
    expect(first()[0]).not.toHaveTextContent('$');
    // A small amount stays whole.
    await user.type(field, '1');
    expect(first()).toHaveLength(1);
    expect(first()[0]).toHaveTextContent('$1.00');
    // A large amount is still one stock: the month's cash isn't split.
    await user.clear(field);
    await user.type(field, '9000');
    expect(first()).toHaveLength(1);
    expect(first()[0]).toHaveTextContent('$9,000.00');
    expect(top).not.toHaveTextContent('2.5%');
    expect(localStorage.getItem('shares-check-in-cash')).toBe('9000');
  });

  it('sends cash in the Roth IRA to stocks first, and remembers the account', async () => {
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 6000, tickers: ['VOO'], catchAll: false },
          { id: 'sat', name: 'Satellite', targetBps: 4000, tickers: [], catchAll: true },
        ],
        apart: ['AAA'],
      }),
    );
    serve(heldBody([snap('2026-09'), snap('2026-10')]));
    const { container } = renderShares('/shares');
    const user = userEvent.setup();
    const cash = await screen.findByRole('region', { name: '4. Where new cash goes' });
    const buy = screen.getByRole('region', { name: '5. What to buy' });
    // In the taxable account the cash buys the fund.
    expect(buy).toHaveTextContent('$1,400.00 goes to Core: buy VOO.');
    await user.selectOptions(within(cash).getByLabelText('The cash is in'), 'Roth IRA');
    expect(cash).toHaveTextContent(
      "Money in the Roth IRA buys stocks while Satellite is below its target: it's 0.0% of your buckets against a target of 40.0%.",
    );
    expect(buy).toHaveTextContent(
      '$1,400.00 goes to Satellite, your bucket for individual stocks. You hold 0 of 15.',
    );
    // AAA is held apart, so the rule picks from the other three.
    const picks = within(buy).getByRole('list', { name: 'What the buy rule gives' });
    expect(within(picks).getAllByRole('listitem')[0]).toHaveTextContent(/^DDD #1/);
    expect(picks).not.toHaveTextContent('AAA');
    expect(localStorage.getItem('shares-check-in-account')).toBe('roth');
    await expectNoAxeViolations(container);
  });

  it('lists what your rule gives for a stock held apart: new plan lots, and lots to sell', async () => {
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 6000, tickers: ['VOO'], catchAll: false },
          { id: 'sat', name: 'Satellite', targetBps: 4000, tickers: [], catchAll: true },
        ],
        apart: ['BNKA'],
      }),
    );
    serve({
      lots: [
        // Long-term and above its cost: ten shares at $150 against $184.93.
        lot('lotOLDAAAAAAAAAAAAAAAA', '2025-06-30', 100_000, 150_000),
        // Below its cost and not long-term.
        lot('lotMIDAAAAAAAAAAAAAAAA', '2026-04-30', 75_600, 144_623),
        // Bought through the plan three weeks ago.
        lot('lotNEWAAAAAAAAAAAAAAAA', '2026-10-31', 79_280, 144_631),
      ],
    });
    const { container } = renderShares('/shares');
    expect(
      await screen.findByText(/^1 new plan lot to sell\. 1 lot held apart meets your sell rule\./),
    ).toBeInTheDocument();
    const step = screen.getByRole('region', { name: '1. Stock held apart' });
    expect(within(step).getByRole('link', { name: 'BNKA' })).toHaveAttribute(
      'href',
      '/shares/stock/BNKA',
    );
    const fresh = within(step).getByRole('list', { name: 'New BNKA plan lots to sell' });
    expect(fresh).toHaveTextContent('The Oct 31, 2026 lot: sell it');
    expect(fresh).toHaveTextContent(
      'Your rule sells a new stock purchase plan lot at once. 7.928 shares, worth $1,466.13; gain if sold today +$19.82.',
    );
    const sell = within(step).getByRole('list', { name: 'BNKA lots that meet your sell rule' });
    expect(sell).toHaveTextContent('The Jun 30, 2025 lot: long-term and at or above its cost');
    // 15% of the $349.30 gain is $52.40.
    expect(sell).toHaveTextContent(
      "Gain +$349.30, tax at 15.0% $52.40. You'd keep $1,796.90 of $1,849.30.",
    );
    expect(step).toHaveTextContent(
      '1 lot stays under your rule: 1 not long-term yet (the first on May 1, 2027), 1 below its cost.',
    );
    await expectNoAxeViolations(container);
  });

  it('says so when no lot held apart meets your rule, or nothing is held apart', async () => {
    serve();
    const first = renderShares('/shares');
    expect(
      await screen.findByText('You hold no stock apart from the buckets.'),
    ).toBeInTheDocument();
    first.unmount();
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 10_000, tickers: ['VOO'], catchAll: false },
        ],
        apart: ['BNKA'],
      }),
    );
    serve({ lots: [lot('lotMIDAAAAAAAAAAAAAAAA', '2026-04-30', 75_600, 144_623)] });
    renderShares('/shares');
    const step = await screen.findByRole('region', { name: '1. Stock held apart' });
    expect(step).toHaveTextContent(
      'No lot meets your sell rule: long-term, and worth at least what it cost.',
    );
    expect(step).toHaveTextContent(
      '1 lot stays under your rule: 1 not long-term yet (the first on May 1, 2027), 1 below its cost.',
    );
  });

  it('shows a stock held apart beside the buckets, counted in none', async () => {
    localStorage.setItem(
      'shares-allocation',
      JSON.stringify({
        buckets: [
          { id: 'core', name: 'Core', targetBps: 6000, tickers: ['VOO'], catchAll: false },
          { id: 'sat', name: 'Satellite', targetBps: 4000, tickers: [], catchAll: true },
        ],
        apart: ['AAA'],
      }),
    );
    serve(heldBody([snap('2026-09'), snap('2026-10')]));
    const { container } = renderShares('/shares');
    const cash = await screen.findByRole('region', { name: '4. Where new cash goes' });
    expect(cash).toHaveTextContent(
      "Money in the taxable account buys funds; the stocks are bought in the Roth IRA. Core is the fund bucket furthest below its target: it's 0.0% of your buckets against a target of 60.0%.",
    );
    expect(cash).toHaveTextContent(/AAA \(\$[\d,.]+\) is held apart from the buckets/);
    expect(screen.getByRole('region', { name: '5. What to buy' })).toHaveTextContent(
      '$1,400.00 goes to Core: buy VOO.',
    );
    await expectNoAxeViolations(container);
  });

  it('counts a stock your Hold flag keeps apart, and lists lots about to turn long-term', async () => {
    // First bought December 31, 2025: reviewed each January, from December's month-end.
    vi.setSystemTime(new Date('2027-01-10T15:00:00Z'));
    localStorage.setItem('shares-holds', JSON.stringify({ AAA: { note: '' } }));
    serve({
      ...heldBody([snap('2026-12')]),
      lots: [heldAaa, lot('lotDECAAAAAAAAAAAAAAAA', '2025-12-31', 20_000, 30_000, 'AAA')],
    });
    renderShares('/shares');
    expect(
      await screen.findByText('No held stock is flagged. 1 lot turns long-term within 90 days.'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('list', { name: 'Held stocks flagged by their yearly review' }),
    ).toHaveTextContent('AAA: your Hold flag keeps it');
    const soon = screen.getByRole('list', { name: 'Lots turning long-term within 90 days' });
    expect(soon).toHaveTextContent(
      /AAA, Mar 31, 2026Long-term from Apr 1, 2027, in 81 days\. Gain if sold today: \+\$[\d,.]+\./,
    );
  });

  it('ticks a step for the month, starting fresh in a new month', async () => {
    localStorage.setItem('shares-check-in', JSON.stringify({ month: '2026-10', done: ['cash'] }));
    serve();
    const user = userEvent.setup();
    renderShares('/shares');
    const cash = await screen.findByRole('checkbox', {
      name: '4. Where new cash goes: done this month',
    });
    // October's tick doesn't carry into November.
    expect(cash).not.toBeChecked();
    await user.click(cash);
    expect(JSON.parse(localStorage.getItem('shares-check-in') ?? '{}')).toEqual({
      month: '2026-11',
      done: ['cash'],
    });
    expect(screen.getByText(/Set up target buckets to see which one/)).toBeInTheDocument();
  });
});
