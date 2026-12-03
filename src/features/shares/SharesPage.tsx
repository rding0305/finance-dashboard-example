/**
 * Shares, in four views (subtabs, like the Month tab's): Check-in, the month's routine from your
 * own rules; Holdings, the lots you own (as your brokerage lists them), when each turns long-term,
 * what each is worth at the last close, how that compares with target shares you set, and the
 * arithmetic of a sale; the Watchlist, every watched stock ranked by your factor score; and the
 * Record, your own stock picks against the same dollars in VOO. A
 * stock's own page (StockPage) holds everything about one stock. Facts and your own rules only
 * (docs/SHARES_SPEC.md): gains are signed numbers in plain ink.
 *
 * A person's view shows their own lots; Combined shows everyone's. The watchlist is the household's.
 */
import { useState } from 'react';
import { Link, NavLink } from 'react-router';
import {
  formatShares,
  lotNow,
  realizedSales,
  sharesLeft,
  type LotRecord,
  type QuoteSummary,
} from '../../lib/shares';
import { washSaleNote, washSaleText } from '../../lib/washSale';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { useView } from '../../app/viewContext';
import { Button, GroupedList, Page, Problem, Section } from '../../app/ui';
import { Allocation } from './Allocation';
import { CheckIn } from './CheckIn';
import { exact, percent, shortDate, signed } from './format';
import { LotForm } from './LotForm';
import { RecordView } from './Record';
import { useSharesModel, type SharesModel } from './sharesModel';
import { HoldBadge } from './stockParts';
import { longTermSummary } from './stockText';
import { stockPath } from './paths';
import { Watchlist } from './Watchlist';
import { WhatIf } from './WhatIf';

export type SharesView = 'check-in' | 'holdings' | 'watchlist' | 'record';

const SUBTABS: { view: SharesView; path: string; label: string }[] = [
  { view: 'check-in', path: '/shares', label: 'Check-in' },
  { view: 'holdings', path: '/shares/holdings', label: 'Holdings' },
  { view: 'watchlist', path: '/shares/watchlist', label: 'Watchlist' },
  { view: 'record', path: '/shares/record', label: 'Record' },
];

function PriceStatus({
  quotes,
  pricesSetUp,
  onRefreshed,
}: {
  quotes: readonly QuoteSummary[];
  pricesSetUp: boolean;
  onRefreshed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!pricesSetUp) {
    return (
      <p className="text-small text-ink-2">
        Prices aren't set up yet, so lots show what they cost but not what they're worth.
      </p>
    );
  }
  const latest = quotes
    .map((q) => q.asOf)
    .sort()
    .at(-1);
  async function refresh() {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ fetched: number; failed: number; waiting?: number; filings?: number }>(
        '/api/edit/prices-refresh',
        { body: {} },
      );
      const waiting = r.waiting ?? 0;
      setMessage(
        [
          r.failed > 0
            ? `${String(r.failed)} couldn't be updated. Try again later.`
            : r.fetched === 0 && waiting === 0
              ? 'Already up to date.'
              : r.fetched > 0
                ? 'Prices updated.'
                : '',
          waiting > 0
            ? `${String(waiting)} wait for the next hour: the price source allows 50 requests an hour.`
            : '',
          (r.filings ?? 0) > 0
            ? `Filing figures updated for ${String(r.filings)} of those, from their last price.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      onRefreshed();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Refreshing failed. Try again.');
    }
    setBusy(false);
  }
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-small text-ink-2">
      <span>{latest ? `Prices from the ${shortDate(latest)} close.` : 'No prices yet.'}</span>
      <Button kind="quiet" className="text-small" disabled={busy} onClick={() => void refresh()}>
        Refresh prices
      </Button>
      {message && <span role="status">{message}</span>}
    </p>
  );
}

function LotRow({
  lot,
  all,
  price,
  today,
  onEdit,
}: {
  lot: { id: string; data: LotRecord };
  /** Every lot in the household: anyone's purchase of the stock counts for the wash-sale note. */
  all: readonly { id: string; data: LotRecord }[];
  price: number | null;
  today: string;
  onEdit: () => void;
}) {
  const l = lot.data;
  const now = lotNow(l, today, price);
  const wash = washSaleNote(lot, all, today, price);
  const sold = realizedSales(l);
  const pricePaid = Math.round((l.costCents * 10_000) / l.sharesE4);
  return (
    <li className="flex flex-col gap-1 p-4">
      <span className="flex items-baseline justify-between gap-4">
        <span className="font-semibold">
          {l.ticker}, {shortDate(l.date)}
        </span>
        <span className="tabular shrink-0">
          {now.worthCents === null ? exact(now.costCents) : exact(now.worthCents)}
        </span>
      </span>
      <span className="text-small text-ink-2">
        {formatShares(l.sharesE4)} shares at <span className="tabular">{exact(pricePaid)}</span>
        {l.aspp ? ', through the stock purchase plan' : ''}
        {now.taxed ? '' : ', in a Roth IRA'}.
        {sharesLeft(l) !== l.sharesE4 && ` ${formatShares(now.sharesE4)} still held.`}
      </span>
      {now.sharesE4 > 0 && now.gainCents !== null && (
        <span className="text-small">
          Gain if sold today: <span className="tabular">{signed(now.gainCents)}</span>
          {now.gainBps !== null && <span className="tabular"> ({percent(now.gainBps)})</span>}.
        </span>
      )}
      {now.sharesE4 > 0 && (
        <span className="text-small">
          {!now.taxed
            ? "A sale isn't taxed in a Roth IRA, so there is no one-year wait."
            : now.longTerm
              ? `Long-term since ${shortDate(now.longTermFrom)}.`
              : `Long-term from ${shortDate(now.longTermFrom)}, in ${String(now.daysToLongTerm)} days.`}
        </span>
      )}
      {wash && (
        <span className="text-small text-ink-2">{washSaleText(l.ticker, wash, shortDate)}</span>
      )}
      {sold.map((s, i) => (
        <span key={`${s.date}-${String(i)}`} className="text-small text-ink-2">
          Sold {formatShares(s.sharesE4)} on {shortDate(s.date)} for{' '}
          <span className="tabular">{exact(s.proceedsCents)}</span>: a{' '}
          {!s.taxed ? '' : s.longTerm ? 'long-term ' : 'short-term '}gain of{' '}
          <span className="tabular">{signed(s.gainCents)}</span>
          {s.taxed ? '' : ', not taxed in a Roth IRA'}.
        </span>
      ))}
      <Button
        kind="subtle"
        className="self-start"
        aria-label={`Edit the ${l.ticker} lot bought ${shortDate(l.date)}`}
        onClick={onEdit}
      >
        Edit or record a sale
      </Button>
    </li>
  );
}

function Holdings({ model, onChanged }: { model: SharesModel; onChanged: () => void }) {
  const { view, people } = useView();
  const [editing, setEditing] = useState<string | null>(null);
  const { totals, lots, today, priceOf, quotes } = model;
  const held = lots.filter((l) => sharesLeft(l.data) > 0);
  const soldOut = lots.filter((l) => sharesLeft(l.data) <= 0);
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) onChanged();
  };
  const defaultOwner = view === 'combined' ? 'p1' : view;
  const nameOf = (ticker: string) => quotes.get(ticker)?.name;
  const choices = [
    ...new Set([...model.watchlist.map((w) => w.data.ticker), ...totals.map((t) => t.ticker)]),
  ].sort();

  const lotItem = (l: { id: string; data: LotRecord }) =>
    editing === l.id ? (
      <li key={l.id} className="p-2">
        <LotForm existing={l} people={people} defaultOwner={defaultOwner} onDone={done} />
      </li>
    ) : (
      <LotRow
        key={l.id}
        lot={l}
        all={model.data.lots}
        price={priceOf(l.data.ticker)}
        today={today}
        onEdit={() => {
          setEditing(l.id);
        }}
      />
    );

  return (
    <>
      <Section id="shares-heading" title="Your shares">
        {totals.length === 0 ? (
          <p className="text-ink-2">
            No shares yet. Add each lot as your brokerage lists it: the day bought, the shares and
            the price per share.
          </p>
        ) : (
          <GroupedList label="Shares by stock">
            {totals.map((t) => (
              <li key={t.ticker} className="flex flex-col gap-1 p-4">
                <span className="flex items-baseline justify-between gap-4">
                  <span className="font-semibold">
                    <Link
                      to={stockPath(t.ticker)}
                      className="text-cobalt underline-offset-4 hover:underline"
                    >
                      {nameOf(t.ticker) ? `${String(nameOf(t.ticker))} (${t.ticker})` : t.ticker}
                    </Link>
                    {model.holds[t.ticker] && <HoldBadge />}
                  </span>
                  <span className="tabular shrink-0">
                    {t.worthCents === null ? exact(t.costCents) : exact(t.worthCents)}
                  </span>
                </span>
                <span className="text-small text-ink-2">
                  {formatShares(t.sharesE4)} shares in {t.lots} {t.lots === 1 ? 'lot' : 'lots'},
                  cost <span className="tabular">{exact(t.costCents)}</span>.
                  {t.gainCents !== null && (
                    <>
                      {' '}
                      Gain if all sold today: <span className="tabular">{signed(t.gainCents)}</span>
                      .
                    </>
                  )}
                </span>
                <span className="text-small">{longTermSummary(t)}</span>
              </li>
            ))}
          </GroupedList>
        )}
      </Section>

      <Allocation holdings={totals.map((t) => ({ ticker: t.ticker, worthCents: t.worthCents }))} />

      <Section id="lots-heading" title="Lots">
        {held.length > 0 && <GroupedList label="Lots held">{held.map(lotItem)}</GroupedList>}
        {editing === 'new' ? (
          <LotForm existing={null} people={people} defaultOwner={defaultOwner} onDone={done} />
        ) : (
          <Button
            kind="quiet"
            className="self-start"
            onClick={() => {
              setEditing('new');
            }}
          >
            Add a lot
          </Button>
        )}
        {soldOut.length > 0 && (
          <details className="rounded-xl bg-surface">
            <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
              Sold lots ({soldOut.length})
            </summary>
            <ul aria-label="Sold lots" className="divide-y divide-hairline">
              {soldOut.map(lotItem)}
            </ul>
          </details>
        )}
        <p className="text-small text-ink-2">
          Shares bought through a stock purchase plan at a discount usually have that discount taxed
          as income when they're sold, even right away. The plan documents or a tax professional can
          confirm how yours are taxed.
        </p>
      </Section>

      <WhatIf lots={held} tickers={choices} priceOf={priceOf} today={today} />
    </>
  );
}

export function SharesPage({ view = 'check-in' }: { view?: SharesView }) {
  const { error } = useAppData();
  const { model, reload } = useSharesModel();

  if (!model) {
    return (
      <Page title="Shares">
        {error ? <Problem>{error}</Problem> : <p className="text-ink-2">Loading your shares…</p>}
      </Page>
    );
  }

  return (
    <Page
      title="Shares"
      status={
        <PriceStatus
          quotes={model.data.quotes}
          pricesSetUp={model.data.sharesSetup.prices}
          onRefreshed={reload}
        />
      }
    >
      <nav aria-label="Shares views" className="-mt-4 flex gap-6 border-b border-hairline">
        {SUBTABS.map((t) => (
          <NavLink
            key={t.view}
            to={t.path}
            end
            aria-current={t.view === view ? 'page' : undefined}
            className={[
              // Underlined text tabs, as on the Month tab.
              '-mb-px inline-flex min-h-11 items-center border-b-2',
              t.view === view
                ? 'border-cobalt font-semibold text-cobalt'
                : 'border-transparent text-ink-2',
            ].join(' ')}
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      {view === 'check-in' && <CheckIn model={model} />}
      {view === 'holdings' && <Holdings model={model} onChanged={reload} />}
      {view === 'watchlist' && <Watchlist model={model} onChanged={reload} />}
      {view === 'record' && <RecordView model={model} />}
    </Page>
  );
}
