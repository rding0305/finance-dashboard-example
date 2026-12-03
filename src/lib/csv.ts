/**
 * CSV downloads. Text a spreadsheet would run as a formula (starting with = + - @, a tab or a
 * carriage return) gets a leading apostrophe, the usual defense against CSV formula injection:
 * merchant names and notes come from banks and people, not from this app. Amounts are written as
 * plain numbers in dollars, money in positive, so spreadsheets can add them up.
 */
import { categoryParts, type CategoryIndex } from './categories.js';
import type { People } from './commonSchemas.js';
import { monthOf } from './dates.js';
import { sectorOf } from './sectors.js';
import type { AccountRecord, TxnRecord } from './plaidSchemas.js';
import {
  dividendYieldBps,
  peMissingText,
  sinceAddedBps,
  type QuoteSummary,
  type WatchRecord,
} from './shares.js';

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string | number): string {
  if (typeof value === 'number') return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const row = (cells: (string | number)[]) => cells.map(csvCell).join(',');

export function transactionsCsv(input: {
  txns: readonly { id: string; data: Pick<TxnRecord, 'user' | 'plaid'> }[];
  accounts: readonly {
    id: string;
    plaid: Pick<AccountRecord['plaid'], 'name' | 'mask'>;
    user: AccountRecord['user'];
  }[];
  categories: CategoryIndex;
  people: People | null;
  /** Only transactions in these months. */
  months: readonly string[];
}): string {
  const accounts = new Map(input.accounts.map((a) => [a.id, a]));
  const months = new Set(input.months);
  const whose = (owner: AccountRecord['user']['owner']) =>
    owner === 'joint' ? 'Joint' : owner && input.people ? input.people[owner] : '';
  const lines = [
    row(['Date', 'Description', 'Account', 'Whose', 'Category', 'Amount', 'Pending', 'Notes']),
  ];
  const sorted = input.txns
    .filter((t) => months.has(monthOf(t.data.plaid.date)))
    .sort((a, b) => a.data.plaid.date.localeCompare(b.data.plaid.date) || a.id.localeCompare(b.id));
  for (const { data } of sorted) {
    const account = accounts.get(data.plaid.accountId);
    const accountName = account
      ? `${account.plaid.name}${account.plaid.mask ? ` ending ${account.plaid.mask}` : ''}`
      : '';
    for (const part of categoryParts(data)) {
      lines.push(
        row([
          data.plaid.date,
          data.plaid.merchant ?? data.plaid.name,
          accountName,
          whose(account?.user.owner),
          input.categories.get(part.category).name,
          part.cents / 100,
          data.plaid.pending ? 'yes' : 'no',
          data.user.notes ?? '',
        ]),
      );
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** A factor score to one decimal; blank without one. */
const scoreText = (v: number | null) => (v === null ? '' : Math.round(v * 10) / 10);

/** Hundredths (of a percent, or of a ratio) as a plain number; blank when there's none. */
const hundredths = (v: number | null) => (v === null ? '' : v / 100);

/**
 * The price-history and filing figures (src/lib/fundamentals.ts), named the same in the CSV and
 * the Regression Explorer's watchlist table: percentages, except book-to-market, a plain ratio.
 */
export const MORE_COLUMNS = [
  'Return 12 to 1 months ago (%)',
  'Volatility 1 year (%)',
  'Max drawdown 1 year (%)',
  'Earnings yield (%)',
  'Book-to-market',
  'FCF yield on EV (%)',
  'Gross profitability (%)',
  'Asset growth 1 year (%)',
] as const;

/** The figures for MORE_COLUMNS, in order, in plain units; null where there's none. */
export function moreNumbers(q: Pick<QuoteSummary, 'history' | 'fundamentals'>): (number | null)[] {
  const pct = (v: number | null) => (v === null ? null : v / 100);
  const { history: h, fundamentals: f } = q;
  return [
    pct(h.prior11m),
    pct(h.vol1y),
    pct(h.maxDrawdown1y),
    pct(f.earningsYield),
    f.bookToMarket === null ? null : f.bookToMarket / 10_000,
    pct(f.fcfYield),
    pct(f.grossProfitability),
    pct(f.assetGrowth),
  ];
}

/** Design M's four figures: the three ratios in percent, residual momentum as it is. */
export const DESIGN_M_COLUMNS = [
  'Cash profitability (%)',
  'Cash value (%)',
  'Net payout yield (%)',
  'Residual momentum',
] as const;

/** The figures for DESIGN_M_COLUMNS, in order; null where there's none. */
export function designMNumbers(q: Pick<QuoteSummary, 'designM'>): (number | null)[] {
  const m = q.designM;
  const pct = (v: number | null | undefined) =>
    v === null || v === undefined ? null : Math.round(v * 1_000_000) / 10_000;
  return [
    pct(m?.cashProfitability),
    pct(m?.cashValue),
    pct(m?.netPayoutYield),
    m?.residualMomentum ?? null,
  ];
}

/**
 * The watchlist as shown, one row per stock in the same order: the published numbers side by side,
 * money in dollars, returns and yields in percent, price-to-earnings as a ratio. Blank where the
 * screen has no figure, with the screen's reason in Note.
 */
export function watchlistCsv(
  watchlist: readonly { data: WatchRecord }[],
  quotes: ReadonlyMap<string, QuoteSummary>,
  /** Design M's score and rank by ticker (src/lib/factorScore.ts); blank without. */
  scores: ReadonlyMap<string, { score: number | null; rank: number | null }> = new Map(),
): string {
  const lines = [
    row([
      'Ticker',
      'Name',
      'Sector',
      'SEC industry code',
      'Prices as of',
      'Close',
      '52-week low',
      '52-week high',
      'Total return 1 year (%)',
      'Total return 3 years (%)',
      'Total return 5 years (%)',
      'Dividends last 12 months (per share)',
      'Dividend yield (%)',
      'Price-to-earnings now',
      'Price-to-earnings 5-year average',
      ...MORE_COLUMNS,
      'Filings period end',
      ...DESIGN_M_COLUMNS,
      'Factor score',
      'Factor rank',
      'Added on',
      'Change since added (%)',
      'Note',
    ]),
  ];
  for (const { data: w } of watchlist) {
    const q = quotes.get(w.ticker);
    if (!q) {
      const note = w.notFound ? "The price source doesn't know this ticker" : 'No prices yet';
      lines.push(
        row([
          w.ticker,
          ...Array<string>(14 + MORE_COLUMNS.length + DESIGN_M_COLUMNS.length + 3).fill(''),
          w.addedOn,
          '',
          note,
        ]),
      );
      continue;
    }
    lines.push(
      row([
        w.ticker,
        q.name ?? '',
        sectorOf(q.sic) ?? '',
        q.sic ?? '',
        q.asOf,
        q.closeCents / 100,
        q.yearLowCents / 100,
        q.yearHighCents / 100,
        hundredths(q.returnBps.y1),
        hundredths(q.returnBps.y3),
        hundredths(q.returnBps.y5),
        q.dividend12mCents / 100,
        hundredths(dividendYieldBps(q)),
        hundredths(q.pe.now),
        hundredths(q.pe.avg5y),
        ...moreNumbers(q).map((v) => v ?? ''),
        q.fundamentals.asOf ?? '',
        ...designMNumbers(q).map((v) => v ?? ''),
        scoreText(scores.get(w.ticker)?.score ?? null),
        scores.get(w.ticker)?.rank ?? '',
        w.addedOn,
        hundredths(sinceAddedBps(w.addedCloseCents, q.closeCents)),
        peMissingText(q.pe) ?? '',
      ]),
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
