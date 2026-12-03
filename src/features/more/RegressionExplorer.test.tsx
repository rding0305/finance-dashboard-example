import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectNoAxeViolations } from '../../test/axe';
import { dataBody, fakeApi } from '../../test/fakeApi';
import { NOW, renderScreen, txn } from '../../test/screens';
import { TUNE_ALPHAS, TUNE_L1_RATIOS } from '../../lib/regression';
import { RegressionExplorer } from './RegressionExplorer';
import { makeSnapshot } from './regressionSnapshots';
import { alphaAt, alphaPosition, formatNumber, parseDecimal } from './regressionFormat';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Bills that follow temperature exactly (bill = 200 − 2·temp), plus a constant column. June has
 * no temperature (left out); July has no bill (predicted).
 */
const CSV = [
  'month,temp,rain,fee,bill',
  'Jan,30,3,5,140',
  'Feb,35,1,5,130',
  'Mar,45,4,5,110',
  'Apr,55,2,5,90',
  'May,65,5,5,70',
  'Jun,NA,1,5,60',
  'Jul,70,2,5,',
].join('\n');

const file = (text: string, name: string) => new File([text], name, { type: 'text/csv' });

/** /api/data answers with whichever months are asked for, and these transactions. */
function api(transactions: unknown[] = []) {
  return fakeApi({
    'GET /api/data': (_body, query) => ({
      body: dataBody({
        months: query.get('months')?.split(',') ?? ['2026-10', '2026-11'],
        transactions,
      }),
    }),
  });
}

function open() {
  const user = userEvent.setup();
  const { container } = renderScreen(<RegressionExplorer />);
  return { user, container };
}

async function upload(text = CSV, name = 'bills.csv') {
  const { calls } = api();
  const { user, container } = open();
  await user.upload(screen.getByLabelText('Choose a CSV or JSON file'), file(text, name));
  await screen.findByText(/^Read /);
  return { user, container, calls };
}

describe('RegressionExplorer', () => {
  it('starts with only the data choices, and says files stay in the browser', () => {
    api();
    open();
    expect(screen.getByRole('heading', { name: 'Regression Explorer' })).toBeInTheDocument();
    expect(
      screen.getByText(
        /never uploaded\. Nothing is kept unless you save a setup or a snapshot, and those stay in this browser on this device\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Load from app data')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Model' })).not.toBeInTheDocument();
  });

  it('reads a CSV, defaults to the last column as target, and fits live', async () => {
    const { user, calls } = await upload();
    expect(screen.getByText('Read bills.csv: 7 rows and 4 numeric columns.')).toBeInTheDocument();
    expect(screen.getByText(/Left out \(not all numbers\): month\. Rows are named by month\./));
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('bill');
    for (const f of ['temp', 'rain', 'fee']) expect(screen.getByLabelText(f)).toBeChecked();
    expect(
      screen.getByText(
        /5 rows used; 1 with a blank bill predicted; 1 left out for a blank feature/,
      ),
    ).toBeInTheDocument();

    // Fit on temp alone with no penalty: exact.
    await user.click(screen.getByLabelText('rain'));
    await user.click(screen.getByLabelText('fee'));
    const alpha = screen.getByLabelText('Alpha (penalty strength)');
    await user.clear(alpha);
    await user.type(alpha, '0');
    expect(await screen.findByText('R² 1.000')).toBeInTheDocument();

    const weights = screen.getByRole('table', { name: 'Weights' });
    const temp = within(weights).getByRole('rowheader', { name: /temp/ });
    expect(temp.closest('tr')).toHaveTextContent('−2');
    expect(screen.getByRole('img', { name: 'Actual against fitted bill' })).toBeInTheDocument();
    // Nothing about the file went over the network: the only requests are the app's own data.
    expect(calls.every((c) => c.route === 'GET /api/data')).toBe(true);
  });

  it('predicts rows with a blank target in their own table, sortable by the prediction', async () => {
    const { user } = await upload([CSV, 'Aug,20,1,5,', 'Sep,50,1,5,'].join('\n'));
    await user.click(screen.getByLabelText('rain'));
    await user.click(screen.getByLabelText('fee'));
    const alpha = screen.getByLabelText('Alpha (penalty strength)');
    await user.clear(alpha);
    await user.type(alpha, '0');
    const table = await screen.findByRole('table', { name: 'Predicted values for unlabeled rows' });
    const rows = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.textContent);
    expect(rows()).toEqual(['Jul60', 'Aug160', 'Sep100']);
    await user.click(within(table).getByRole('button', { name: 'Predicted bill' }));
    expect(rows()).toEqual(['Aug160', 'Sep100', 'Jul60']);
    expect(within(table).getByRole('columnheader', { name: /Predicted bill/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });

  it('loads monthly spending by category from the app, one row per full month', async () => {
    api([
      txn('txnSEPAAAAAAAAAAAAAAAA', '2026-09-10', -12_000),
      txn('txnOCTAAAAAAAAAAAAAAAA', '2026-10-02', -30_000, { category: 'TRAVEL' }),
      txn('txnOCTBBBBBBBBBBBBBBBB', '2026-10-12', -4_500),
    ]);
    const { user } = open();
    const load = await screen.findByRole('button', { name: 'Load' });
    await user.click(load);
    expect(
      await screen.findByText(
        'Loaded monthly spending by category (Combined): 12 rows and 3 numeric columns.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('Total');
    expect(screen.getByLabelText('Travel')).toBeChecked();
    expect(screen.getByLabelText('Food & drink')).toBeChecked();
    const all = screen.getByRole('table', { name: 'Every row: actual, fitted and residual' });
    expect(
      within(all).getByRole('rowheader', { name: 'October 2026' }).closest('tr'),
    ).toHaveTextContent('October 2026345');
  });

  it('loads the watchlist table from the app, one row per watched stock, with no target chosen for it', async () => {
    // BNKA is held and marked Hold on Shares (this browser).
    localStorage.setItem('shares-holds', JSON.stringify({ BNKA: { note: 'LTCG lock' } }));
    const quote = (ticker: string, closeCents: number, y1: number) => ({
      ticker,
      name: null,
      fetchedAt: '2026-11-23T08:00:00.000Z',
      asOf: '2026-11-21',
      closeCents,
      yearLowCents: 10_000,
      yearHighCents: 20_000,
      returnBps: { y1, y3: y1 * 2, y5: y1 * 3 },
      dividend12mCents: 0,
      pe: { now: 1500, avg5y: 1200, note: null },
    });
    const watch = (ticker: string) => ({
      id: `wat${ticker.padEnd(19, 'A')}`,
      data: {
        ticker,
        addedOn: '2026-11-01',
        addedCloseCents: null,
        createdAt: '2026-11-01T00:00:00.000Z',
      },
    });
    const { calls } = fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          watchlist: [watch('BNKA'), watch('NVDA'), watch('ZZZZ')],
          quotes: [quote('BNKA', 15_000, 1000), quote('NVDA', 18_000, 2500)],
          lots: [
            {
              id: 'lotBNKAAAAAAAAAAAAAAAA',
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
        }),
      }),
    });
    const { user } = open();
    await user.selectOptions(screen.getByLabelText('Load from app data'), 'Watchlist table');
    expect(screen.getByText(/One row per stock on the Shares watchlist/)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Load' }));
    expect(
      await screen.findByText('Loaded the watchlist table: 3 rows and 9 numeric columns.'),
    ).toBeInTheDocument();
    // Held is a flag to look at, not to fit on: there, but unticked, and a tag in the rows.
    expect(screen.getByLabelText('Held')).not.toBeChecked();
    expect(screen.getByLabelText('Close')).toBeChecked();
    const rows = screen.getByRole('table', { name: 'Every row: actual, fitted and residual' });
    expect(within(rows).getByRole('rowheader', { name: /^BNKA/ })).toHaveTextContent(
      'BNKAHeldHold',
    );
    expect(within(rows).getByRole('rowheader', { name: /^NVDA/ })).toHaveTextContent(/^NVDA$/);
    await user.click(
      within(screen.getByRole('group', { name: 'Filter rows' })).getByRole('button', {
        name: 'Held',
      }),
    );
    expect(
      within(rows)
        .getAllByRole('rowheader')
        .map((h) => h.textContent),
    ).toEqual(['BNKAHeldHold']);
    // A Hold pill too: the tag never changes a figure, the score or the labels.
    const pills = screen.getByRole('group', { name: 'Filter rows' });
    expect(
      within(pills)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All', 'Held', 'Hold']);
    await user.click(within(pills).getByRole('button', { name: 'Hold' }));
    expect(within(rows).getAllByRole('rowheader')).toHaveLength(1);
    localStorage.removeItem('shares-holds');
    expect(screen.getByText(/Rows are named by Ticker\./)).toBeInTheDocument();
    // The same generic rule as any file: the last column is the target until someone picks one.
    expect(screen.getByLabelText('Predict (target)')).toHaveValue(
      'Price-to-earnings 5-year average',
    );
    expect(calls.every((c) => c.route === 'GET /api/data')).toBe(true);
  });

  it('says why the watchlist table cannot load when no stock has prices', async () => {
    fakeApi({
      'GET /api/data': () => ({
        body: dataBody({
          watchlist: [
            {
              id: 'watZZZZAAAAAAAAAAAAAAA',
              data: {
                ticker: 'ZZZZ',
                addedOn: '2026-11-01',
                addedCloseCents: null,
                createdAt: '2026-11-01T00:00:00.000Z',
              },
            },
          ],
        }),
      }),
    });
    const { user } = open();
    await user.selectOptions(screen.getByLabelText('Load from app data'), 'Watchlist table');
    await user.click(await screen.findByRole('button', { name: 'Load' }));
    expect(
      await screen.findByText('No stock on the watchlist has prices yet.'),
    ).toBeInTheDocument();
  });

  it('flags a constant feature and sorts the row table by residual', async () => {
    const { user } = await upload();
    expect(screen.getByText('Same in every row: no effect')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Residual' }));
    const header = screen.getByRole('columnheader', { name: /Residual/ });
    expect(header).toHaveAttribute('aria-sort', 'descending');
    await user.click(screen.getByRole('button', { name: /Residual/ }));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
  });

  it('explains bad settings and files instead of fitting', async () => {
    const { user } = await upload();
    const l1 = screen.getByLabelText('L1 ratio');
    await user.clear(l1);
    await user.type(l1, '2');
    expect(await screen.findByText('The L1 ratio must be between 0 and 1.')).toBeInTheDocument();

    await user.upload(screen.getByLabelText('Choose another file'), file('a,b\nx,y\n', 'w.csv'));
    expect(await screen.findByText(/No column in the file holds numbers\./)).toHaveTextContent(
      'No column in the file holds numbers. Still showing bills.csv.',
    );
  });

  it('has no accessibility violations with a fit, predictions and the row table open', async () => {
    const { container } = await upload();
    await screen.findByRole('table', { name: 'Predicted values for unlabeled rows' });
    await expectNoAxeViolations(container);
  });
});

describe('RegressionExplorer: auto-tune', () => {
  it('sets alpha and the L1 ratio to the best pair and shows the cross-validated RMSE', async () => {
    const { user } = await upload();
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    const status = await screen.findByText(
      /^Best of 156 pairs by leave-one-out cross-validation on 5 rows, lowest RMSE: alpha /,
    );
    const alpha = Number(screen.getByLabelText<HTMLInputElement>('Alpha (penalty strength)').value);
    const l1 = Number(screen.getByLabelText<HTMLInputElement>('L1 ratio').value);
    expect(TUNE_ALPHAS).toContain(alpha);
    expect(TUNE_L1_RATIOS).toContain(l1);
    expect(status).toHaveTextContent(`alpha ${formatNumber(alpha)}, L1 ratio ${formatNumber(l1)}`);
    // The fit line: the paragraph that starts with R².
    const fitLine = () =>
      screen.getByText((_, el) => el?.tagName === 'P' && el.textContent.startsWith('R² '));
    await waitFor(() => {
      expect(fitLine()).toHaveTextContent(
        /, cross-validated RMSE \S+, out-of-fold Spearman ρ \S+ at alpha/,
      );
    });

    // Another alpha is another model: its cross-validated error isn't known, so it isn't shown.
    const box = screen.getByLabelText('Alpha (penalty strength)');
    await user.clear(box);
    await user.type(box, '7');
    await waitFor(() => {
      expect(fitLine()).not.toHaveTextContent('cross-validated');
    });
    // A different target makes the search's result stale, so it goes too.
    await user.selectOptions(screen.getByLabelText('Predict (target)'), 'rain');
    expect(screen.queryByText(/^Best of 156 pairs/)).not.toBeInTheDocument();
  });

  it('says why it cannot run when too few rows are complete', async () => {
    const { user } = await upload('x,y\n1,2\n2,\n3,5\n', 'tiny.csv');
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    expect(
      await screen.findByText(
        'Auto-tune needs at least 3 rows with the target and every chosen feature filled in.',
      ),
    ).toBeInTheDocument();
  });
});

describe('RegressionExplorer: saved setups', () => {
  afterEach(() => {
    localStorage.clear();
  });

  const seed = (presets: unknown[]) => {
    localStorage.setItem('regression-presets', JSON.stringify(presets));
  };

  it('saves the setup on this device, loads it back in one click, replaces and deletes it', async () => {
    const { user } = await upload();
    await user.click(screen.getByLabelText('rain'));
    const alpha = screen.getByLabelText('Alpha (penalty strength)');
    await user.clear(alpha);
    await user.type(alpha, '0.25');
    await user.type(screen.getByLabelText('Name this setup'), 'Bills by temp');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    expect(await screen.findByText('Saved "Bills by temp".')).toBeInTheDocument();
    expect(screen.getByLabelText('Name this setup')).toHaveValue('');
    const list = screen.getByRole('list', { name: 'Saved setups' });
    expect(within(list).getByText('Bills by temp')).toBeInTheDocument();
    expect(
      within(list).getByText('bill from 2 features at alpha 0.25, L1 ratio 0.5, on bills.csv'),
    );
    const stored = JSON.parse(localStorage.getItem('regression-presets') ?? '[]') as Record<
      string,
      unknown
    >[];
    expect(stored[0]).toMatchObject({
      name: 'Bills by temp',
      source: { from: 'file', name: 'bills.csv' },
      target: 'bill',
      features: ['temp', 'fee'],
      alpha: 0.25,
      l1Ratio: 0.5,
    });
    // Only names and settings: none of the file's numbers.
    expect(localStorage.getItem('regression-presets')).not.toContain('140');

    await user.click(screen.getByLabelText('rain'));
    await user.clear(alpha);
    await user.type(alpha, '9');
    await user.click(screen.getByRole('button', { name: 'Load Bills by temp' }));
    expect(await screen.findByText('Loaded "Bills by temp".')).toBeInTheDocument();
    expect(alpha).toHaveValue('0.25');
    expect(screen.getByLabelText('rain')).not.toBeChecked();
    expect(screen.getByLabelText('temp')).toBeChecked();

    await user.type(screen.getByLabelText('Name this setup'), 'bills BY temp');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    expect(await screen.findByText('Replaced "bills BY temp".')).toBeInTheDocument();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Delete bills BY temp' }));
    expect(await screen.findByText('Deleted "bills BY temp".')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Saved setups' })).not.toBeInTheDocument();
    expect(localStorage.getItem('regression-presets')).toBe('[]');
  });

  it('rebuilds an app table for its setup straight from a fresh page', async () => {
    seed([
      {
        name: 'Travel only',
        source: { from: 'app', table: 'monthly-spending' },
        target: 'Total',
        features: ['Travel', 'Gone'],
        alpha: 0.5,
        l1Ratio: 1,
        savedAt: '2026-11-20T00:00:00.000Z',
      },
    ]);
    api([
      txn('txnOCTAAAAAAAAAAAAAAAA', '2026-10-02', -30_000, { category: 'TRAVEL' }),
      txn('txnOCTBBBBBBBBBBBBBBBB', '2026-10-12', -4_500),
    ]);
    const { user } = open();
    expect(screen.queryByLabelText('Name this setup')).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Total from 2 features at alpha 0.5, L1 ratio 1, on monthly spending by category',
      ),
    );
    await screen.findByRole('button', { name: 'Load' }); // the months are in
    await user.click(screen.getByRole('button', { name: 'Load Travel only' }));
    expect(
      await screen.findByText('Loaded "Travel only". Not in this data, so left out: Gone.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^Loaded monthly spending by category \(Combined\)/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('Total');
    expect(screen.getByLabelText('Travel')).toBeChecked();
    expect(screen.getByLabelText('Food & drink')).not.toBeChecked();
    expect(screen.getByLabelText('Alpha (penalty strength)')).toHaveValue('0.5');
  });

  it('asks for the file first when a setup was saved on one', async () => {
    seed([
      {
        name: 'Bills',
        source: { from: 'file', name: 'bills.csv' },
        target: 'bill',
        features: ['temp'],
        alpha: 0.1,
        l1Ratio: 0.5,
        savedAt: '2026-11-20T00:00:00.000Z',
      },
    ]);
    api();
    const { user } = open();
    await user.click(screen.getByRole('button', { name: 'Load Bills' }));
    expect(
      await screen.findByText('Choose bills.csv first, then load "Bills".'),
    ).toBeInTheDocument();
    await user.upload(
      screen.getByLabelText('Choose a CSV or JSON file'),
      file('a,b\n1,2\n3,4\n', 'other.csv'),
    );
    await screen.findByText(/^Read other\.csv/);
    await user.click(screen.getByRole('button', { name: 'Load Bills' }));
    expect(
      await screen.findByText(
        'This data has no bill column. Choose bills.csv, then load "Bills" again.',
      ),
    ).toBeInTheDocument();
  });

  it('shows no saved setups section before data when storage holds nothing usable', () => {
    localStorage.setItem('regression-presets', '{broken');
    api();
    open();
    expect(screen.queryByRole('heading', { name: 'Saved setups' })).not.toBeInTheDocument();
  });

  it('has no accessibility violations with a tuned fit and a saved setup', async () => {
    const { user, container } = await upload();
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    await screen.findByText(/^Best of 156 pairs/);
    await user.type(screen.getByLabelText('Name this setup'), 'Bills');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    await screen.findByText('Saved "Bills".');
    await expectNoAxeViolations(container);
  });
});

describe('RegressionExplorer: calculated columns', () => {
  afterEach(() => {
    localStorage.clear();
  });

  async function addColumn(
    user: ReturnType<typeof userEvent.setup>,
    op: string,
    a: string,
    b?: string,
    name?: string,
  ) {
    await user.selectOptions(screen.getByLabelText('Operation'), op);
    await user.selectOptions(screen.getByLabelText('Column A'), a);
    if (b) await user.selectOptions(screen.getByLabelText('Column B'), b);
    const box = screen.getByLabelText('Name');
    await user.clear(box);
    if (name) await user.type(box, name);
    await user.click(screen.getByRole('button', { name: 'Add column' }));
  }

  it('adds a ratio and a log from the lists, usable as a feature or the target', async () => {
    const { user } = await upload();
    expect(screen.getByLabelText('Name')).toHaveAttribute('placeholder', 'temp / rain');
    await addColumn(user, 'Ratio (A ÷ B)', 'temp', 'rain');
    expect(
      await screen.findByText(
        'Added "temp / rain". Tick it under features, or pick it as the target, to use it.',
      ),
    ).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Calculated columns' });
    expect(within(list).getByText('temp / rain')).toBeInTheDocument();
    expect(within(list).getByText('temp ÷ rain')).toBeInTheDocument();
    // In like any column: unticked to start, then ticked into the fit.
    const box = screen.getByLabelText('temp / rain');
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(screen.getByRole('table', { name: 'Weights' })).toHaveTextContent('temp / rain');

    await user.selectOptions(screen.getByLabelText('Operation'), 'Log (ln A)');
    expect(screen.queryByLabelText('Column B')).not.toBeInTheDocument();
    await addColumn(user, 'Log (ln A)', 'bill', undefined, 'log bill');
    await user.selectOptions(screen.getByLabelText('Predict (target)'), 'log bill');
    expect(await screen.findByText(/^Actual against fitted log bill/)).toBeInTheDocument();
  });

  it('refuses a name that is taken and says so', async () => {
    const { user } = await upload();
    await addColumn(user, 'Difference (A − B)', 'temp', 'rain', 'fee');
    expect(await screen.findByText("There's already a column called fee.")).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Calculated columns' })).not.toBeInTheDocument();
  });

  it('removes a column with the ones made from it, and moves the target off them', async () => {
    const { user } = await upload();
    await addColumn(user, 'Ratio (A ÷ B)', 'temp', 'rain');
    await addColumn(user, 'Log (ln A)', 'temp / rain');
    await user.selectOptions(screen.getByLabelText('Predict (target)'), 'ln(temp / rain)');
    await user.click(screen.getByRole('button', { name: 'Remove temp / rain' }));
    expect(await screen.findByText('Removed "temp / rain".')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Calculated columns' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('bill');
    expect(screen.queryByRole('option', { name: 'ln(temp / rain)' })).not.toBeInTheDocument();
  });

  it('saves calculated columns with a setup and puts them back when it is loaded', async () => {
    const { user, container } = await upload();
    await addColumn(user, 'Ratio (A ÷ B)', 'temp', 'rain', 'heat per rain');
    await user.click(screen.getByLabelText('heat per rain'));
    await user.type(screen.getByLabelText('Name this setup'), 'With ratio');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    await screen.findByText('Saved "With ratio".');
    expect(screen.getByText(/, with 1 calculated column$/)).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem('regression-presets') ?? '[]') as {
      derived: unknown;
    }[];
    expect(stored[0]?.derived).toEqual([
      { op: 'ratio', a: 'temp', b: 'rain', label: 'heat per rain' },
    ]);
    await expectNoAxeViolations(container);

    // Choosing the file again starts clean; loading the setup re-makes the column and ticks it.
    await user.upload(screen.getByLabelText('Choose another file'), file(CSV, 'bills.csv'));
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Calculated columns' })).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Load With ratio' }));
    expect(await screen.findByText('Loaded "With ratio".')).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Calculated columns' })).getByText('heat per rain'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('heat per rain')).toBeChecked();
  });

  it('removes a calculated column that was not made without touching the real column of that name', async () => {
    localStorage.setItem(
      'regression-presets',
      JSON.stringify([
        {
          name: 'Clash',
          source: { from: 'file', name: 'bills.csv' },
          derived: [{ op: 'log', a: 'bill', b: null, label: 'temp' }],
          target: 'bill',
          features: ['temp', 'rain'],
          alpha: 0.1,
          l1Ratio: 0.5,
          savedAt: '2026-11-20T00:00:00.000Z',
        },
      ]),
    );
    const { user } = await upload();
    await user.click(screen.getByRole('button', { name: 'Load Clash' }));
    await screen.findByText(/^Loaded "Clash"\./);
    expect(screen.getByLabelText('temp')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Remove temp' }));
    expect(screen.getByLabelText('temp')).toBeChecked();
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('bill');
  });

  it('clears the calculated-column message when other data loads', async () => {
    const { user } = await upload();
    await addColumn(user, 'Ratio (A ÷ B)', 'temp', 'rain');
    await screen.findByText(/^Added "temp \/ rain"/);
    await user.upload(screen.getByLabelText('Choose another file'), file(CSV, 'again.csv'));
    await screen.findByText(/^Read again\.csv/);
    expect(screen.queryByText(/^Added "temp \/ rain"/)).not.toBeInTheDocument();
  });

  it('says which calculated columns a setup could not re-make from this data', async () => {
    localStorage.setItem(
      'regression-presets',
      JSON.stringify([
        {
          name: 'Elsewhere',
          source: { from: 'file', name: 'bills.csv' },
          derived: [
            { op: 'log', a: 'temp', b: null, label: 'ln(temp)' },
            { op: 'ratio', a: 'humidity', b: 'temp', label: 'humid ratio' },
          ],
          target: 'bill',
          features: ['ln(temp)', 'humid ratio'],
          alpha: 0.1,
          l1Ratio: 0.5,
          savedAt: '2026-11-20T00:00:00.000Z',
        },
      ]),
    );
    const { user } = await upload();
    await user.click(screen.getByRole('button', { name: 'Load Elsewhere' }));
    expect(
      await screen.findByText(
        'Loaded "Elsewhere". Not in this data, so left out: humid ratio. Calculated columns not made: humid ratio (There\'s no numeric column called humidity.)',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('ln(temp)')).toBeChecked();
    expect(screen.getByText(/^Not made from this data: humid ratio/)).toBeInTheDocument();
  });
});

describe('RegressionExplorer: saved snapshots', () => {
  afterEach(() => {
    localStorage.clear();
  });

  /** A stored snapshot, as the module would write it. */
  function stored(id: string, label: string) {
    const made = makeSnapshot({
      id,
      label,
      source: 'old.csv',
      target: 'y',
      alpha: 1,
      l1Ratio: 0,
      r2: 0.5,
      rmse: 2,
      cvRmse: null,
      spearman: null,
      settings: '',
      rawIntercept: 0,
      weights: [{ feature: 'x', weight: 1, rawWeight: 1, mean: 0, sd: 1, constant: false }],
      labelColumn: null,
      badgeRules: [],
      rows: [
        { rowLabel: '1', actual: 3, fitted: 1, residual: 2 },
        { rowLabel: '2', actual: 1, fitted: 2, residual: -1 },
      ],
      now: new Date(NOW),
    });
    if (!made.ok) throw new Error(made.error);
    return made.snapshot;
  }

  const today = new Date(NOW).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  it('saves the run on screen, then shows its weights and sortable rows from the history', async () => {
    const { user, container } = await upload();
    expect(screen.getByLabelText('Snapshot name')).toHaveAttribute(
      'placeholder',
      `bills.csv, ${today}`,
    );
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    expect(await screen.findByText(`Saved snapshot "bills.csv, ${today}".`)).toBeInTheDocument();

    const raw = localStorage.getItem('regression-snapshots') ?? '[]';
    const [kept] = JSON.parse(raw) as {
      label: string;
      alpha: number;
      cvRmse: number | null;
      rows: { labels: string[]; actual: number[] };
    }[];
    expect(kept).toMatchObject({ alpha: 0.1, cvRmse: null });
    expect(kept?.rows.labels).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May']);
    expect(kept?.rows.actual).toEqual([140, 130, 110, 90, 70]);

    await user.click(screen.getByText('Saved snapshots (1)'));
    const list = screen.getByRole('list', { name: 'Saved snapshots' });
    const item = within(list).getByRole('listitem');
    expect(item).toHaveTextContent(
      /at alpha 0\.1, L1 ratio 0\.5\. bill from 3 features on bills\.csv, 5 rows\./,
    );
    await user.click(within(item).getByRole('button', { name: `View bills.csv, ${today}` }));
    expect(within(item).getByRole('table', { name: 'Weights' })).toBeInTheDocument();
    await user.click(within(item).getByText('Every row (5)'));
    const rows = within(item).getByRole('table', {
      name: 'Every row: actual, fitted and residual',
    });
    await user.click(within(rows).getByRole('button', { name: 'Residual' }));
    expect(within(rows).getByRole('columnheader', { name: /Residual/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await expectNoAxeViolations(container);
    await user.click(within(item).getByRole('button', { name: `Hide bills.csv, ${today}` }));
    expect(within(item).queryByRole('table', { name: 'Weights' })).not.toBeInTheDocument();
  });

  it('names a snapshot after the setup in use, and keeps the cross-validated RMSE of a tuned run', async () => {
    const { user } = await upload();
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    await screen.findByText(/^Best of 156 pairs/);
    await user.type(screen.getByLabelText('Name this setup'), 'Bills by temp');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Snapshot name')).toHaveAttribute(
        'placeholder',
        `Bills by temp, ${today}`,
      );
    });
    // Once the fit shows the tuned pair's cross-validated RMSE, a snapshot keeps it.
    await waitFor(() => {
      expect(
        screen.getByText((_, el) => el?.tagName === 'P' && el.textContent.startsWith('R² ')),
      ).toHaveTextContent('cross-validated RMSE');
    });
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    expect(await screen.findByText(/^Saved snapshot "Bills by temp, /)).toBeInTheDocument();
    const [kept] = JSON.parse(localStorage.getItem('regression-snapshots') ?? '[]') as {
      cvRmse: number | null;
    }[];
    expect(kept?.cvRmse).toEqual(expect.any(Number));
  });

  it('stops naming snapshots after a setup once the settings change, or it is deleted', async () => {
    const { user } = await upload();
    await user.type(screen.getByLabelText('Name this setup'), 'Bills');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    const name = screen.getByLabelText('Snapshot name');
    expect(name).toHaveAttribute('placeholder', `Bills, ${today}`);
    await user.click(screen.getByLabelText('rain'));
    expect(name).toHaveAttribute('placeholder', `bills.csv, ${today}`);
    await user.click(screen.getByLabelText('rain'));
    expect(name).toHaveAttribute('placeholder', `Bills, ${today}`);
    await user.click(screen.getByRole('button', { name: 'Delete Bills' }));
    expect(name).toHaveAttribute('placeholder', `bills.csv, ${today}`);
  });

  it('keeps 50, dropping the oldest and saying so', async () => {
    localStorage.setItem(
      'regression-snapshots',
      JSON.stringify(
        Array.from({ length: 50 }, (_, i) => stored(`s${String(i)}`, `Run ${String(i)}`)),
      ),
    );
    const { user } = await upload();
    expect(screen.getByText('Saved snapshots (50)')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Snapshot name'), 'Newest');
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    expect(
      await screen.findByText(
        'Saved snapshot "Newest". The oldest, "Run 49", was dropped to keep 50.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Saved snapshots (50)')).toBeInTheDocument();
    expect(screen.getByLabelText('Snapshot name')).toHaveValue('');
  });

  it('compares only with an earlier snapshot of the same data and target', async () => {
    localStorage.setItem(
      'regression-snapshots',
      JSON.stringify([
        stored('c', 'Newest'),
        { ...stored('b', 'Other data'), source: 'else.csv' },
        stored('a', 'Oldest'),
      ]),
    );
    api();
    const { user } = open();
    await user.click(screen.getByText('Saved snapshots (3)'));
    expect(
      screen.queryByRole('button', { name: 'Compare Other data with previous' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Compare Newest with previous' }));
    expect(screen.getByRole('region', { name: 'Changes since Oldest' })).toBeInTheDocument();
  });

  it('shows the history before any data is loaded, and deletes a snapshot', async () => {
    localStorage.setItem(
      'regression-snapshots',
      JSON.stringify([stored('b', 'Second'), stored('a', 'First')]),
    );
    api();
    const { user } = open();
    await user.click(screen.getByText('Saved snapshots (2)'));
    const list = screen.getByRole('list', { name: 'Saved snapshots' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.querySelector('.font-semibold')?.textContent),
    ).toEqual(['Second', 'First']);
    await user.click(screen.getByRole('button', { name: 'Delete Second' }));
    expect(await screen.findByText('Deleted snapshot "Second".')).toBeInTheDocument();
    expect(screen.getByText('Saved snapshots (1)')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('regression-snapshots') ?? '[]')).toHaveLength(1);
  });
});

describe('RegressionExplorer: advanced modeling & preprocessing', () => {
  afterEach(() => {
    localStorage.clear();
  });

  /** 6 periods of 5 rows: y follows x, with one wild value in period q3. */
  const PANEL = [
    'period,x,z,y',
    ...Array.from({ length: 30 }, (_, i) => {
      const period = `q${String(Math.floor(i / 5) + 1)}`;
      const x = (i * 7) % 11;
      const z = (i * 3) % 5;
      const y = i === 12 ? 900 : 2 * x + z + ((i * 13) % 3);
      return `${period},${String(x)},${String(z)},${String(y)}`;
    }),
  ].join('\n');

  async function openPanel(text = PANEL, name = 'panel.csv') {
    const { user, container } = await upload(text, name);
    await user.click(screen.getByText('Advanced modeling & preprocessing'));
    return { user, container };
  }

  const fitLine = () =>
    screen.getByText((_, el) => el?.tagName === 'P' && el.textContent.startsWith('R² '));

  it('is closed at first, and says how many settings are changed', async () => {
    const { user } = await upload(PANEL, 'panel.csv');
    expect(screen.getByLabelText('Scaling')).not.toBeVisible();
    await user.click(screen.getByText('Advanced modeling & preprocessing'));
    const impute = screen.getByLabelText('Fill blank feature cells with 0 (the median rank)');
    expect(impute).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Scaling'), 'Rank normalize [-1, 1]');
    expect(impute).toBeEnabled();
    expect(screen.getByText('(1 setting changed)')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Huber robust weighting (2-pass)'));
    expect(screen.getByText('(2 settings changed)')).toBeInTheDocument();
  });

  it('offers text and number columns as the period column, and blocks the purge gap until it can apply', async () => {
    const { user } = await openPanel();
    const group = screen.getByLabelText('Period / group column');
    expect(
      within(group)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['None', 'period', 'x', 'z']);
    const gap = screen.getByLabelText('Purge gap (periods)');
    expect(gap).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText('Cross-validation split'),
      'Contiguous blocked 5-fold',
    );
    expect(gap).toBeDisabled();
    await user.selectOptions(group, 'period');
    expect(gap).toBeEnabled();
    expect(screen.getByLabelText('Time-decay half-life (periods)')).toBeInTheDocument();
  });

  it('runs the Huber pass and says how many rows it weighed less', async () => {
    const { user } = await openPanel();
    await user.click(screen.getByLabelText('Huber robust weighting (2-pass)'));
    await waitFor(() => {
      expect(fitLine()).toHaveTextContent(/the Huber pass gave \d+ rows? less weight\./);
    });
  });

  it('explains a bad half-life instead of fitting', async () => {
    const { user } = await openPanel();
    await user.type(screen.getByLabelText('Time-decay half-life (rows)'), 'abc');
    expect(await screen.findByText('The half-life must be a number above 0.')).toBeInTheDocument();
  });

  it('tunes by Spearman on blocked folds with a purge gap and the 1-SE rule', async () => {
    const { user } = await openPanel();
    await user.selectOptions(screen.getByLabelText('Period / group column'), 'period');
    await user.selectOptions(
      screen.getByLabelText('Cross-validation split'),
      'Contiguous blocked 5-fold',
    );
    await user.selectOptions(screen.getByLabelText('Purge gap (periods)'), '1');
    await user.selectOptions(screen.getByLabelText('Tune by'), 'Highest Spearman rank correlation');
    await user.click(screen.getByLabelText('1-SE rule'));
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    const status = await screen.findByText(/^Best of 156 pairs by \d-fold contiguous blocked/);
    expect(status).toHaveTextContent(
      'with a 1-period purge gap on 30 rows, highest mean Spearman ρ',
    );
    expect(status).toHaveTextContent(/out-of-fold Spearman ρ -?\d\.\d{3}/);
    // Any change to how it was tuned makes the result stale.
    await user.selectOptions(screen.getByLabelText('Tune by'), 'Lowest RMSE');
    expect(screen.queryByText(/^Best of 156 pairs/)).not.toBeInTheDocument();
  });

  it('saves the advanced settings with a setup and puts them back', async () => {
    const { user } = await openPanel();
    await user.selectOptions(screen.getByLabelText('Scaling'), 'Rank normalize [-1, 1]');
    await user.selectOptions(screen.getByLabelText('Period / group column'), 'period');
    await user.click(screen.getByLabelText('Non-negative weights (w ≥ 0)'));
    await user.type(screen.getByLabelText('Time-decay half-life (periods)'), '2');
    await user.type(screen.getByLabelText('Name this setup'), 'Robust');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    await screen.findByText('Saved "Robust".');
    expect(screen.getByText(/, with 4 advanced settings$/)).toBeInTheDocument();
    const [stored] = JSON.parse(localStorage.getItem('regression-presets') ?? '[]') as {
      advanced: unknown;
    }[];
    expect(stored?.advanced).toMatchObject({
      scaling: 'rank',
      group: 'period',
      nonNegative: true,
      halfLife: 2,
      huber: false,
    });

    await user.selectOptions(screen.getByLabelText('Scaling'), 'Standard (mean / SD)');
    await user.clear(screen.getByLabelText('Time-decay half-life (periods)'));
    await user.click(screen.getByLabelText('Non-negative weights (w ≥ 0)'));
    await user.click(screen.getByRole('button', { name: 'Load Robust' }));
    await screen.findByText('Loaded "Robust".');
    expect(screen.getByLabelText('Scaling')).toHaveValue('rank');
    expect(screen.getByLabelText('Period / group column')).toHaveValue('period');
    expect(screen.getByLabelText('Non-negative weights (w ≥ 0)')).toBeChecked();
    expect(screen.getByLabelText('Time-decay half-life (periods)')).toHaveValue('2');

    // On data without that column, the setup loads with no period column, and says so.
    await user.upload(
      screen.getByLabelText('Choose another file'),
      file('x,z,y\n1,2,3\n2,1,5\n3,3,4\n', 'other.csv'),
    );
    await screen.findByText(/^Read other\.csv/);
    await user.click(screen.getByRole('button', { name: 'Load Robust' }));
    expect(
      await screen.findByText(
        'Loaded "Robust". There\'s no period column here, so no period column is used.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Period / group column')).toHaveValue('');
  });

  it('keeps the settings and Spearman on a snapshot', async () => {
    const { user, container } = await openPanel();
    await user.click(screen.getByLabelText('Huber robust weighting (2-pass)'));
    await user.click(screen.getByRole('button', { name: 'Auto-tune alpha & L1' }));
    await screen.findByText(/^Best of 156 pairs/);
    await waitFor(() => {
      expect(fitLine()).toHaveTextContent('out-of-fold Spearman ρ');
    });
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    await screen.findByText(/^Saved snapshot /);
    const [kept] = JSON.parse(localStorage.getItem('regression-snapshots') ?? '[]') as {
      settings: string;
      spearman: number | null;
    }[];
    expect(kept?.settings).toBe('Huber pass.');
    expect(kept?.spearman).toEqual(expect.any(Number));
    await user.click(screen.getByText('Saved snapshots (1)'));
    expect(
      within(screen.getByRole('list', { name: 'Saved snapshots' })).getByText(
        /Huber pass\. Saved /,
      ),
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('RegressionExplorer: badges and comparing snapshots', () => {
  afterEach(() => {
    localStorage.clear();
  });

  async function addBadge(
    user: ReturnType<typeof userEvent.setup>,
    opts: { column?: string; rule?: string; value: string; label: string; colour?: string },
  ) {
    if (opts.column) await user.selectOptions(screen.getByLabelText('Column'), opts.column);
    if (opts.rule) await user.selectOptions(screen.getByLabelText('Rule'), opts.rule);
    const value = screen.getByLabelText(/^(N \(%\)|Number)$/);
    await user.clear(value);
    await user.type(value, opts.value);
    await user.type(screen.getByLabelText('Label'), opts.label);
    if (opts.colour) await user.selectOptions(screen.getByLabelText('Colour'), opts.colour);
    await user.click(screen.getByRole('button', { name: 'Add badge' }));
  }

  const rowTable = () =>
    screen.getByRole('table', { name: 'Every row: actual, fitted and residual' });
  const rowFor = (label: string) =>
    within(rowTable()).getByRole('rowheader', { name: new RegExp(`^${label}`) });

  it('labels rows by fitted share or residual cutoff, in the chosen colour', async () => {
    const { user, container } = await upload();
    await user.click(screen.getByText('Badges', { selector: 'summary' }));
    await addBadge(user, { value: '20', label: 'High' });
    expect(await screen.findByText('Added "High": Top 20% of fitted.')).toBeInTheDocument();
    await addBadge(user, {
      column: 'Residual',
      rule: 'At most (≤)',
      value: '-0.5',
      label: 'Over',
      colour: 'Mulberry',
    });
    expect(screen.getByText('(2 rules)')).toBeInTheDocument();
    // Jan has the highest fitted bill of the 5 rows used.
    expect(within(rowFor('Jan').closest('tr') as HTMLElement).getByText('High')).toHaveClass(
      'text-pine',
    );
    const over = within(rowTable()).queryAllByText('Over');
    for (const chip of over) expect(chip).toHaveClass('text-mulberry');
    await expectNoAxeViolations(container);

    await addBadge(user, { rule: 'Top N%', value: '0', label: 'None' });
    expect(
      await screen.findByText('The percentage must be above 0 and at most 100.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove badge High' }));
    expect(within(rowTable()).queryByText('High')).not.toBeInTheDocument();
  });

  it('saves badge rules with a setup and puts them back', async () => {
    const { user } = await upload();
    await user.click(screen.getByText('Badges', { selector: 'summary' }));
    await addBadge(user, { value: '40', label: 'Top' });
    await user.type(screen.getByLabelText('Name this setup'), 'With badges');
    await user.click(screen.getByRole('button', { name: 'Save setup' }));
    await screen.findByText('Saved "With badges".');
    const [stored] = JSON.parse(localStorage.getItem('regression-presets') ?? '[]') as {
      badges: unknown;
    }[];
    expect(stored?.badges).toEqual([
      { column: 'fitted', kind: 'top', value: 40, label: 'Top', tone: 'pine' },
    ]);
    await user.click(screen.getByRole('button', { name: 'Remove badge Top' }));
    expect(screen.queryByRole('list', { name: 'Badge rules' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load With badges' }));
    await screen.findByText('Loaded "With badges".');
    expect(
      within(screen.getByRole('list', { name: 'Badge rules' })).getByText('Top'),
    ).toBeInTheDocument();
  });

  it('keeps badges and ranks on a snapshot, and compares it with the one before', async () => {
    const { user, container } = await upload();
    await user.click(screen.getByText('Badges', { selector: 'summary' }));
    await addBadge(user, { value: '40', label: 'Top' });
    await user.type(screen.getByLabelText('Snapshot name'), 'First');
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    await screen.findByText('Saved snapshot "First".');
    // Without temp the fit changes: ranks, badges and weights move.
    await user.click(screen.getByLabelText('temp'));
    await user.type(screen.getByLabelText('Snapshot name'), 'Second');
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    await screen.findByText('Saved snapshot "Second".');

    const [second] = JSON.parse(localStorage.getItem('regression-snapshots') ?? '[]') as {
      badgeRules: unknown[];
      rows: { rank: number[]; badges: number[][] };
    }[];
    expect(second?.badgeRules).toHaveLength(1);
    // Without temp, June (blank temp) is back in: 6 rows, ranked 1 to 6.
    expect([...(second?.rows.rank ?? [])].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(second?.rows.badges).toHaveLength(6);

    await user.click(screen.getByText('Saved snapshots (2)'));
    // The oldest has nothing before it to compare with.
    expect(
      screen.queryByRole('button', { name: 'Compare First with previous' }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Compare Second with previous' }));
    const changes = screen.getByRole('region', { name: 'Changes since First' });
    expect(within(changes).getByText(/5 rows in both, matched by name/)).toBeInTheDocument();
    const shifts = within(changes).getByRole('list', { name: 'Weight shifts' });
    expect(within(shifts).getByText('temp')).toBeInTheDocument();
    expect(within(shifts).getByText(/→ not used/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Compare Second with previous' }));
    expect(screen.queryByRole('region', { name: 'Changes since First' })).not.toBeInTheDocument();
  });
});

describe('RegressionExplorer: the Every row table', () => {
  afterEach(() => {
    localStorage.clear();
  });
  const table = () => screen.getByRole('table', { name: 'Every row: actual, fitted and residual' });
  const bodyRows = () => within(table()).getAllByRole('row').slice(1);

  it('starts open, ranked by fitted value with #1 at the top, and sorts by any column', async () => {
    const { user } = await upload();
    expect(within(table()).getByRole('columnheader', { name: /Fitted/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    // Bills fall as temperature rises: January has the highest fitted bill.
    expect(bodyRows()[0]).toHaveTextContent(/^#1Jan/);
    expect(bodyRows().map((r) => /^#(\d)/.exec(r.textContent)?.[1])).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
    ]);
    await user.click(within(table()).getByRole('button', { name: 'month' }));
    expect(bodyRows()[0]).toHaveTextContent(/^#\dApr/);
    await user.click(within(table()).getByRole('button', { name: 'Rank' }));
    expect(bodyRows()[0]).toHaveTextContent(/^#1Jan/);
  });

  it('searches row names and filters by a badge pill', async () => {
    const { user } = await upload();
    await user.type(screen.getByLabelText('Search rows'), 'ma');
    expect(bodyRows().map((r) => within(r).getByRole('rowheader').textContent)).toEqual([
      'Mar',
      'May',
    ]);
    expect(screen.getByText('2 of 5 rows match.')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Search rows'));

    await user.click(screen.getByText('Badges', { selector: 'summary' }));
    await user.selectOptions(screen.getByLabelText('Rule'), 'Top N%');
    const value = screen.getByLabelText('N (%)');
    await user.clear(value);
    await user.type(value, '40');
    await user.type(screen.getByLabelText('Label'), 'High');
    await user.click(screen.getByRole('button', { name: 'Add badge' }));
    const pills = screen.getByRole('group', { name: 'Filter rows' });
    await user.click(within(pills).getByRole('button', { name: 'High' }));
    expect(within(pills).getByRole('button', { name: 'High' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(bodyRows()).toHaveLength(2);
    await user.click(within(pills).getByRole('button', { name: 'All' }));
    expect(bodyRows()).toHaveLength(5);
  });

  it('shows the first 20 rows at once and the rest on request', async () => {
    const big = [
      'x,y',
      ...Array.from({ length: 30 }, (_, i) => `${String(i)},${String(2 * i + (i % 3))}`),
    ].join('\n');
    const { user } = await upload(big, 'big.csv');
    expect(bodyRows()).toHaveLength(20);
    expect(screen.getByText('Showing 20 of 30.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all 30' }));
    expect(bodyRows()).toHaveLength(30);
  });

  it('remembers being closed, in this browser', async () => {
    const { user } = await upload();
    await user.click(screen.getByText('Every row (5)'));
    expect(localStorage.getItem('regression-rows-open')).toBe('0');
    expect(
      screen.queryByRole('table', { name: 'Every row: actual, fitted and residual' }),
    ).not.toBeInTheDocument();
  });
});

describe('regressionFormat', () => {
  it('formats numbers to 4 significant digits with a true minus sign', () => {
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(14.2749)).toBe('14.27');
    expect(formatNumber(-0.012345)).toBe('−0.01235');
    expect(formatNumber(1234.6)).toBe('1,235');
    expect(formatNumber(Number.NaN)).toBe('—');
  });

  it('reads typed decimals only', () => {
    expect(parseDecimal(' 0.5 ')).toBe(0.5);
    expect(parseDecimal('.25')).toBe(0.25);
    expect(parseDecimal('1e-3')).toBe(0.001);
    for (const bad of ['', '0x10', '1,5', 'abc', 'Infinity']) {
      expect(parseDecimal(bad)).toBeNaN();
    }
  });

  it('maps the alpha slider onto 0 and a log scale from 0.001 to 1,000, and back', () => {
    expect(alphaAt(0)).toBe(0);
    expect(alphaAt(1)).toBe(0.001);
    expect(alphaAt(60)).toBe(1000);
    expect(alphaPosition(0)).toBe(0);
    expect(alphaPosition(1e9)).toBe(60);
    for (const p of [1, 10, 30, 59]) expect(alphaPosition(alphaAt(p))).toBe(p);
  });
});

describe('RegressionExplorer: results first, the panel starter and the past-return note', () => {
  afterEach(() => {
    localStorage.clear();
  });

  const FEATURES = [
    'FCF_EV',
    'EP_Pos',
    'Neg_E_Flag',
    'BM',
    'CBOP',
    'Neg_Accruals',
    'Neg_AssetGrowth',
    'Mom_12_1_Vol',
    'Neg_Vol252',
    'Neg_MaxDD12m',
  ];
  /** 8 quarters of 6 stocks, shaped like scripts/build_historical_panel.py's output. */
  const PANEL = [
    ['Row', 'Period', 'Sector', ...FEATURES, 'Factor score', 'Target_Fwd_1Q_VolScaled'].join(','),
    ...Array.from({ length: 48 }, (_, i) => {
      const period = `2024-Q${String(Math.floor(i / 6) + 1)}`;
      const values = FEATURES.map((_, f) => ((i + 1) * (f + 2) * 7) % 13);
      const y = (values[0] ?? 0) - (values[3] ?? 0) / 2 + ((i * 5) % 4);
      return [`S${String(i % 6)}_${period}`, period, 'Tech', ...values, 40 + (i % 9), y].join(',');
    }),
  ].join('\n');

  it('puts the fit, with what it predicts and the penalty settings, above the model', async () => {
    await upload();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Data', 'Saved setups', 'Fit', 'Model', 'Rows']);
    const fit = screen.getByRole('region', { name: 'Fit' });
    expect(within(fit).getByText(/^Predicting/)).toHaveTextContent(
      'Predicting bill from 3 features.',
    );
    expect(within(fit).getByLabelText('Alpha (penalty strength)')).toBeInTheDocument();
    expect(within(fit).getByRole('button', { name: 'Auto-tune alpha & L1' })).toBeInTheDocument();
    expect(within(fit).getByRole('table', { name: 'Weights' })).toBeInTheDocument();
    const model = screen.getByRole('region', { name: 'Model' });
    expect(within(model).getByLabelText('Predict (target)')).toBeInTheDocument();
    expect(within(model).getByText('Advanced modeling & preprocessing')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Rows' })).getByRole('table', {
        name: 'Every row: actual, fitted and residual',
      }),
    ).toBeInTheDocument();
    // Nothing about a starter for a file that isn't the panel.
    expect(screen.queryByRole('button', { name: /starter/ })).not.toBeInTheDocument();
  });

  it("offers the historical panel a starter with the research report's settings, and tunes it", async () => {
    const { user } = await upload(PANEL, 'historical_panel.csv');
    expect(screen.queryByText('The starter setup is in use.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use the panel starter setup' }));
    expect(screen.getByLabelText('Predict (target)')).toHaveValue('Target_Fwd_1Q_VolScaled');
    for (const f of FEATURES) expect(screen.getByLabelText(f)).toBeChecked();
    expect(screen.getByLabelText('Factor score')).not.toBeChecked();
    // Tuned straight away, the way the starter says.
    const status = await screen.findByText(/^Best of 156 pairs by \d-fold contiguous blocked/);
    expect(status).toHaveTextContent('with a 1-period purge gap on 48 rows');
    expect(status).toHaveTextContent('highest mean Spearman ρ');
    expect(screen.getByText('The starter setup is in use.')).toBeInTheDocument();
    await user.click(screen.getByText('Advanced modeling & preprocessing'));
    expect(screen.getByLabelText('Scaling')).toHaveValue('rank');
    expect(screen.getByLabelText('Period / group column')).toHaveValue('Period');
    expect(
      screen.getByLabelText('Fill blank feature cells with 0 (the median rank)'),
    ).toBeChecked();
    expect(screen.getByLabelText('1-SE rule')).toBeChecked();
    // The help says what it leaves out.
    expect(screen.getByText(/including the last 8 the script holds back/)).toBeInTheDocument();
    // Changing the setup: no longer the starter's.
    await user.click(screen.getByLabelText('BM'));
    expect(screen.queryByText('The starter setup is in use.')).not.toBeInTheDocument();
  });

  it('says so when the target is a past return, and names features from the same prices', async () => {
    const csv = [
      'Ticker,Total return 1 year (%),Return 12 to 1 months ago (%),Earnings yield (%)',
      'AAA,12,10,5',
      'BBB,-4,-6,7',
      'CCC,30,25,2',
      'DDD,8,9,6',
      'EEE,-15,-11,9',
    ].join('\n');
    const { user } = await upload(csv, 'watchlist.csv');
    // The last column is the target at first: not a past return, so no note.
    expect(screen.queryByText(/has already happened/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Predict (target)'), 'Total return 1 year (%)');
    const note = screen.getByText(/has already happened/);
    expect(note).toHaveTextContent(
      'Return 12 to 1 months ago (%) is worked out from the same past prices',
    );
    expect(note).toHaveTextContent('a high R² here says nothing about what comes next');
    // The old target isn't ticked on its own: with it instead, no feature shares the prices.
    await user.click(screen.getByLabelText('Earnings yield (%)'));
    await user.click(screen.getByLabelText('Return 12 to 1 months ago (%)'));
    expect(screen.getByText(/has already happened/)).toHaveTextContent('not which will rise next');
    await user.selectOptions(screen.getByLabelText('Predict (target)'), 'Earnings yield (%)');
    expect(screen.queryByText(/has already happened/)).not.toBeInTheDocument();
  });

  it('has no accessibility violations with the starter in use', async () => {
    const { user, container } = await upload(PANEL, 'historical_panel.csv');
    await user.click(screen.getByRole('button', { name: 'Use the panel starter setup' }));
    await screen.findByText(/^Best of 156 pairs/);
    await expectNoAxeViolations(container);
  });
});
