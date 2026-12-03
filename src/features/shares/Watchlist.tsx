/**
 * Watchlist: every watched stock on one line, in rank order by design M's score (docs/SATELLITE_SPEC.md,
 * decision 6), with its labels. Filters and a search narrow the list; a row opens the stock's own
 * page, where everything about it lives. The filter and search sit in the address, so coming back
 * from a stock returns to the same list. The add box takes one ticker or a pasted list (commas,
 * spaces or new lines); Download CSV saves the whole list, whatever is filtered.
 */
import { useId, useState, type ClipboardEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { watchlistCsv } from '../../lib/csv';
import { todayIn } from '../../lib/dates';
import { MAX_WATCH } from '../../lib/shares';
import { api, ApiError } from '../../app/api';
import { saveBlob } from '../../app/download';
import { ChevronRightIcon } from '../../app/icons';
import { Button, GroupedList, Problem, Section } from '../../app/ui';
import { Basis } from './Basis';
import { stockPath } from './paths';
import { noScoreReason, type SharesModel } from './sharesModel';
import { HeldBadge, HoldBadge, ScoreLabel } from './stockParts';
import { addManyMessage, splitTickers, type AddManyResult } from './watchAdd';

const field = 'min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

interface Row {
  id: string;
  ticker: string;
  name: string | null;
  rank: number | null;
  score: number | null;
  held: boolean;
  hold: boolean;
  review: boolean;
  labels: { label: string; tone: 'pine' | 'mulberry' }[];
  /** Why there's no score, when there isn't one. */
  reason: string | null;
}

/** One row per watched stock: ranked first in rank order, then the unscored, grouped by why. */
function rowsOf(model: SharesModel): Row[] {
  return model.watchlist
    .map((w): Row => {
      const { ticker } = w.data;
      const quote = model.quotes.get(ticker);
      const score = model.scores.get(ticker);
      const held = model.held.has(ticker);
      const hold = held && model.holds[ticker] !== undefined;
      const rank = score?.rank ?? null;
      return {
        id: w.id,
        ticker,
        name: quote?.name ?? null,
        rank,
        score: score?.score ?? null,
        held,
        hold,
        // Your Hold flag keeps the stock, so it carries no Review label.
        review: !hold && (model.reviewOf(ticker)?.status.review ?? false),
        // On a stock you hold, the yearly review takes the place of the bottom labels.
        labels: (score?.labels ?? []).filter((l) => !(held && l.kind === 'bottom')),
        reason: rank === null ? noScoreReason(score, quote, w.data.notFound === true) : null,
      };
    })
    .sort(
      (a, b) =>
        (a.rank ?? Infinity) - (b.rank ?? Infinity) ||
        (a.reason ?? '').localeCompare(b.reason ?? '') ||
        a.ticker.localeCompare(b.ticker),
    );
}

interface Filter {
  key: string;
  label: string;
  test: (r: Row) => boolean;
}

function filtersOf(model: SharesModel): Filter[] {
  return [
    { key: 'all', label: 'All', test: () => true },
    { key: 'held', label: 'Held', test: (r) => r.held },
    ...model.settings.labels.map((l): Filter => ({
      key: `label-${l.label}`,
      label: l.label,
      test: (r) => r.labels.some((x) => x.label === l.label),
    })),
    { key: 'review', label: 'Review', test: (r) => r.review },
    { key: 'none', label: 'No score', test: (r) => r.rank === null },
  ];
}

function StockRow({ row }: { row: Row }) {
  return (
    <li>
      <Link
        to={stockPath(row.ticker)}
        className="flex min-h-11 items-center gap-3 px-4 py-2 focus-visible:outline-2 focus-visible:outline-cobalt"
      >
        <span className="tabular w-10 shrink-0 text-small text-ink-2">
          {row.rank === null ? '—' : `#${String(row.rank)}`}
        </span>
        <span className="min-w-0 flex-1">
          <span className="font-semibold">{row.ticker}</span>
          {row.held && <HeldBadge />}
          {row.hold && <HoldBadge />}
          {row.labels.map((l) => (
            <ScoreLabel key={l.label} label={l.label} tone={l.tone} />
          ))}
          {row.review && <ScoreLabel label="Review" tone="mulberry" />}
          <span className="block truncate text-small text-ink-2">
            {row.reason === null ? (row.name ?? '') : `No score: ${row.reason}`}
          </span>
        </span>
        {row.score !== null && (
          <span className="tabular shrink-0">
            <span className="sr-only">score </span>
            {Math.round(row.score)}
          </span>
        )}
        <ChevronRightIcon className="size-4 shrink-0 text-ink-2" />
      </Link>
    </li>
  );
}

function AddStocks({
  unwatchedHeld,
  open,
  onChanged,
}: {
  unwatchedHeld: readonly string[];
  open: boolean;
  onChanged: () => void;
}) {
  const id = useId();
  const [ticker, setTicker] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function add() {
    setDone(null);
    const { valid, invalid } = splitTickers(ticker);
    if (invalid.length > 0) {
      setProblem(
        `${invalid.join(', ')} ${invalid.length === 1 ? "isn't a ticker" : "aren't tickers"}. Use tickers like NVDA or BRK.B.`,
      );
      return;
    }
    if (valid.length === 0) {
      setProblem('Type a ticker like NVDA or BRK.B, or paste a list.');
      return;
    }
    if (valid.length > MAX_WATCH) {
      setProblem(
        `That's ${String(valid.length)} tickers; the watchlist holds ${String(MAX_WATCH)}.`,
      );
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      if (valid.length === 1) {
        await api('/api/edit/watch-add', { body: { ticker: valid[0] } });
        setTicker('');
      } else {
        const r = await api<AddManyResult>('/api/edit/watch-add-many', {
          body: { tickers: valid },
        });
        setDone(addManyMessage(r));
        // Leave what wasn't added in the box, to fix or try again.
        setTicker([...r.notFound, ...r.full].join(', '));
      }
      onChanged();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Adding failed. Try again.');
    }
    setBusy(false);
  }

  /** Adds every held stock not yet watched, as a pasted list would (the limit still applies). */
  async function syncHeld() {
    setDone(null);
    setProblem(null);
    setBusy(true);
    try {
      const r = await api<AddManyResult>('/api/edit/watch-add-many', {
        body: { tickers: unwatchedHeld.slice(0, MAX_WATCH) },
      });
      setDone(addManyMessage(r));
      onChanged();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Adding failed. Try again.');
    }
    setBusy(false);
  }

  /** A pasted column of tickers keeps its breaks: a one-line box would run them together. */
  function onPaste(e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text');
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const input = e.currentTarget;
    const start = input.selectionStart ?? ticker.length;
    const end = input.selectionEnd ?? ticker.length;
    const flat = text
      .trim()
      .split(/\s*[\r\n]+\s*/)
      .join(', ');
    setTicker(ticker.slice(0, start) + flat + ticker.slice(end));
  }

  return (
    <details className="rounded-xl bg-surface px-4" open={open || undefined}>
      <summary className="min-h-11 cursor-pointer content-center font-semibold">Add stocks</summary>
      <div className="flex flex-col gap-3 pb-4">
        {unwatchedHeld.length > 0 && (
          <div className="flex flex-col gap-1">
            <Button
              kind="quiet"
              className="self-start"
              disabled={busy}
              aria-describedby={`${id}-sync-help`}
              onClick={() => void syncHeld()}
            >
              Sync held tickers ({unwatchedHeld.length})
            </Button>
            <p id={`${id}-sync-help`} className="text-small text-ink-2">
              Adds what you hold in Lots but don't watch yet: {unwatchedHeld.join(', ')}.
            </p>
          </div>
        )}
        <form
          aria-label="Watch a stock"
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <label htmlFor={`${id}-ticker`} className="flex flex-1 flex-col gap-1 font-semibold">
            Ticker
            <input
              id={`${id}-ticker`}
              className={`${field} uppercase`}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              maxLength={2000}
              placeholder="NVDA"
              aria-describedby={`${id}-ticker-help`}
              value={ticker}
              onPaste={onPaste}
              onChange={(e) => {
                setTicker(e.target.value);
              }}
            />
          </label>
          <Button type="submit" disabled={busy}>
            Watch
          </Button>
        </form>
        <p id={`${id}-ticker-help`} className="text-small text-ink-2">
          One ticker, or a list separated by commas, spaces or new lines (up to {MAX_WATCH} on the
          list). Write share classes with a dot, like BRK.B.
        </p>
        <div role="status" aria-live="polite">
          {done && <p className="text-small">{done}</p>}
        </div>
        {problem && <Problem>{problem}</Problem>}
      </div>
    </details>
  );
}

export function Watchlist({ model, onChanged }: { model: SharesModel; onChanged: () => void }) {
  const id = useId();
  const [params, setParams] = useSearchParams();
  const rows = rowsOf(model);
  const filters = filtersOf(model);
  const filter = filters.find((f) => f.key === params.get('show')) ?? filters[0];
  const query = params.get('q') ?? '';
  const needle = query.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (filter?.test(r) ?? true) &&
      (needle === '' ||
        r.ticker.toLowerCase().includes(needle) ||
        (r.name ?? '').toLowerCase().includes(needle)),
  );
  const set = (key: 'show' | 'q', value: string) => {
    const next = new URLSearchParams(params);
    if (value === '' || (key === 'show' && value === 'all')) next.delete(key);
    else next.set(key, value);
    // Replaced, not pushed: Back leaves the list rather than stepping through each filter.
    setParams(next, { replace: true });
  };
  const watched = new Set(model.watchlist.map((w) => w.data.ticker));
  const unwatchedHeld = [...model.held].filter((t) => !watched.has(t)).sort();

  return (
    <Section id="watchlist-heading" title="Watchlist">
      <Basis model={model} />
      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-x-4">
            <Link
              to="/shares/settings"
              className="inline-flex min-h-11 items-center px-2 font-semibold text-cobalt"
            >
              Score settings
            </Link>
            <Button
              kind="quiet"
              onClick={() => {
                saveBlob(
                  new Blob(
                    [
                      watchlistCsv(
                        rows.flatMap((r) => model.watchlist.filter((w) => w.id === r.id)),
                        model.quotes,
                        model.scores,
                      ),
                    ],
                    { type: 'text/csv;charset=utf-8' },
                  ),
                  `watchlist-${todayIn(new Date())}.csv`,
                );
              }}
            >
              Download CSV
            </Button>
          </div>
          <label htmlFor={`${id}-q`} className="flex flex-col gap-1 text-small font-semibold">
            Find a stock
            <input
              id={`${id}-q`}
              type="search"
              className={`${field} font-normal`}
              autoComplete="off"
              spellCheck={false}
              placeholder="NVDA or Nvidia"
              value={query}
              onChange={(e) => {
                set('q', e.target.value);
              }}
            />
          </label>
          <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
            {filters.map((f) => {
              const on = f.key === filter?.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={on}
                  className={`min-h-11 rounded-full border px-3 text-small ${
                    on
                      ? 'border-cobalt bg-cobalt font-semibold text-on-cobalt'
                      : 'border-ink-2 text-ink'
                  }`}
                  onClick={() => {
                    set('show', f.key);
                  }}
                >
                  {f.label} <span className="tabular">{rows.filter(f.test).length}</span>
                </button>
              );
            })}
          </div>
          <p className="text-small text-ink-2" role="status" aria-live="polite">
            {shown.length === rows.length
              ? `All ${String(rows.length)} stocks, highest score first.`
              : `${String(shown.length)} of ${String(rows.length)} stocks.`}
          </p>
          {shown.length > 0 && (
            <GroupedList label="Watched stocks" ordered>
              {shown.map((r) => (
                <StockRow key={r.id} row={r} />
              ))}
            </GroupedList>
          )}
        </>
      )}
      {rows.length === 0 && (
        <p className="text-ink-2">
          No stocks watched yet. Add tickers below to see their published numbers side by side and
          rank them by your own weights.
        </p>
      )}
      <AddStocks unwatchedHeld={unwatchedHeld} open={rows.length === 0} onChanged={onChanged} />
    </Section>
  );
}
