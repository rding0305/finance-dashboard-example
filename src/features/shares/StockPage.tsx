/**
 * One stock: everything the app knows about it in one place. Where it stands (score, rank, the
 * four figures, and for a stock you hold, the yearly review's working with your Hold flag and
 * the next lot to turn long-term), your position, its published facts, and the workings folded
 * away (how the score is worked out, month-end ranks, more numbers). Reached from the Watchlist,
 * Holdings and Check-in; Back returns to where you were.
 */
import { useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { SIGNAL_NAMES, SIGNAL_WEIGHTS } from '../../lib/factorScore';
import { dividendYieldBps, formatShares, sinceAddedBps } from '../../lib/shares';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { Button, Page, Problem, Section } from '../../app/ui';
import { BackLink } from './BackLink';
import { exact, percent, shortDate, signed } from './format';
import { MAX_HOLD_NOTE } from './holds';
import { noScoreReason, useSharesModel, type SharesModel } from './sharesModel';
import { earnings, longTermSummary, returns } from './stockText';
import { DesignMSection } from './DesignM';
import {
  Fact,
  HeldBadge,
  HoldBadge,
  MonthEndRanks,
  MoreNumbers,
  ScoreLabel,
  Workings,
} from './stockParts';

/** "Hold" on a stock you own: keep it whatever the factor score says, with an optional note. */
function HoldControl({
  ticker,
  hold,
  onChange,
}: {
  ticker: string;
  hold: { note: string } | undefined;
  onChange: (on: boolean, note: string) => void;
}) {
  return (
    <span className="flex flex-wrap items-center gap-3">
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          className="size-5 accent-cobalt"
          aria-label={`Hold ${ticker}`}
          checked={hold !== undefined}
          onChange={(e) => {
            onChange(e.target.checked, hold?.note ?? '');
          }}
        />
        Hold: keep it whatever the score says
      </label>
      {hold && (
        <input
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-ink-2 bg-surface px-3 text-small text-ink"
          aria-label={`Why you hold ${ticker}`}
          placeholder="Why (optional), like LTCG lock"
          maxLength={MAX_HOLD_NOTE}
          value={hold.note}
          onChange={(e) => {
            onChange(true, e.target.value);
          }}
        />
      )}
    </span>
  );
}

function Stock({
  model,
  ticker,
  onChanged,
}: {
  model: SharesModel;
  ticker: string;
  onChanged: () => void;
}) {
  const navigate = useNavigate();
  const heldId = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const watch = model.watchlist.find((w) => w.data.ticker === ticker);
  const quote = model.quotes.get(ticker);
  const score = model.scores.get(ticker);
  const held = model.held.has(ticker);
  const position = model.positions.get(ticker);
  const hold = held ? model.holds[ticker] : undefined;
  const review = model.reviewOf(ticker);
  const history = model.history.get(ticker);

  if (!watch && !held) {
    return (
      <Page title={ticker}>
        <BackLink />
        <p className="text-ink-2">
          {ticker} isn't on your watchlist, and you hold no shares of it.
        </p>
      </Page>
    );
  }

  async function remove() {
    if (!watch) return;
    setBusy(true);
    try {
      await api('/api/edit/watch-delete', { body: { id: watch.id } });
      onChanged();
      void navigate('/shares/watchlist', { replace: true });
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Removing failed. Try again.');
      setBusy(false);
    }
  }

  const rank = score?.rank ?? null;
  const value = score?.score ?? null;
  const since = quote && watch ? sinceAddedBps(watch.data.addedCloseCents, quote.closeCents) : null;
  const yieldBps = quote ? dividendYieldBps(quote) : null;
  const gainPct =
    position && position.gainCents !== null && position.costCents > 0
      ? Math.round((position.gainCents / position.costCents) * 10_000)
      : null;
  const labels = (score?.labels ?? []).filter((l) => !(held && l.kind === 'bottom'));
  const flagged = review?.status.review === true;

  return (
    <Page
      title={quote?.name ? `${quote.name} (${ticker})` : ticker}
      status={
        <p className="text-small text-ink-2">
          {quote ? (
            <>
              <span className="tabular text-ink">{exact(quote.closeCents)}</span> at the{' '}
              {shortDate(quote.asOf)} close.
            </>
          ) : watch?.data.notFound ? (
            `The price source doesn't know ${ticker}. Check the ticker; if it's mistyped, stop watching it and add the right one.`
          ) : (
            'No prices yet. They arrive with the next refresh.'
          )}
        </p>
      }
    >
      <div className="-mt-4 flex flex-col gap-2">
        <BackLink />
        {(held || labels.length > 0 || flagged) && (
          <p className="-ml-2">
            {held && <HeldBadge />}
            {hold && <HoldBadge />}
            {labels.map((l) => (
              <ScoreLabel key={l.label} label={l.label} tone={l.tone} />
            ))}
            {flagged && !hold && <ScoreLabel label="Review" tone="mulberry" />}
          </p>
        )}
      </div>

      <Section id={`${heldId}-stands`} title="Where it stands">
        {value === null || rank === null ? (
          <p>
            No score: {noScoreReason(score, quote, watch?.data.notFound === true)}. A stock is
            scored once it has all four figures.
          </p>
        ) : (
          <p>
            <span className="font-semibold">
              Score <span className="tabular">{Math.round(value)}</span>
            </span>
            , <span className="tabular">#{rank}</span> of {model.scored} with a score.
          </p>
        )}
        {review && (
          <p>
            {review.text}
            {flagged && hold && ' Your Hold flag keeps it.'}
            {position?.next &&
              ` Your ${shortDate(position.next.date)} lot turns long-term on ${shortDate(position.next.longTermFrom)}.`}
          </p>
        )}
        {score && !score.financial && (
          <dl className="flex flex-col rounded-xl bg-surface px-4 py-2">
            {score.workings.map((w) => (
              <div key={w.signal} className="flex min-h-9 items-center justify-between gap-4">
                <dt>
                  {SIGNAL_NAMES[w.signal]}
                  <span className="text-small text-ink-2">, weight {SIGNAL_WEIGHTS[w.signal]}</span>
                </dt>
                <dd className="tabular">
                  {w.percentile === null ? '—' : Math.round(w.percentile)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <p className="text-small text-ink-2">
          Each figure is 0 (lowest of the ranked stocks) to 100 (highest). The score is design
          M&apos;s, at the weights the test used; it ranks, and doesn&apos;t predict returns.
        </p>
        {quote && score && <Workings quote={quote} score={score} />}
        {history && history.length > 0 && <MonthEndRanks history={history} />}
      </Section>

      {held && position && (
        <Section id={`${heldId}-position`} title="Your position">
          <p>
            {formatShares(position.sharesE4)} shares in {position.lots}{' '}
            {position.lots === 1 ? 'lot' : 'lots'}, cost{' '}
            <span className="tabular">{exact(position.costCents)}</span>
            {position.worthCents !== null && (
              <>
                , worth <span className="tabular">{exact(position.worthCents)}</span>
              </>
            )}
            .
            {position.gainCents !== null && (
              <>
                {' '}
                Gain if all sold today:{' '}
                <span className="tabular">{signed(position.gainCents)}</span>
                {gainPct !== null && <span className="tabular"> ({percent(gainPct)})</span>}.
              </>
            )}
          </p>
          <p className="text-small">{longTermSummary(position)}</p>
          <HoldControl
            ticker={ticker}
            hold={hold}
            onChange={(on, note) => {
              model.setHold(ticker, on, note);
            }}
          />
          <Link
            to="/shares/holdings"
            className="inline-flex min-h-11 items-center self-start font-semibold text-cobalt"
          >
            Lots, sales and What if are under Holdings
          </Link>
        </Section>
      )}

      {quote && (
        <Section id={`${heldId}-facts`} title="Published numbers">
          <dl className="flex flex-col gap-1 text-small">
            <Fact term="52-week range">
              {exact(quote.yearLowCents)} to {exact(quote.yearHighCents)}
            </Fact>
            <Fact term="Total return">{returns(quote.returnBps)}</Fact>
            <Fact term="Dividends, last 12 months">
              {quote.dividend12mCents === 0
                ? 'None'
                : `${exact(quote.dividend12mCents)} a share (${percent(yieldBps ?? 0, false)} of the price)`}
            </Fact>
            <Fact term="Price-to-earnings">{earnings(quote.pe)}</Fact>
            {watch && (
              <Fact term={`Since you added it on ${shortDate(watch.data.addedOn)}`}>
                {since === null ? 'No price yet' : percent(since)}
              </Fact>
            )}
          </dl>
          <MoreNumbers quote={quote} />
        </Section>
      )}

      {quote?.designM && <DesignMSection id={`${heldId}-design-m`} figures={quote.designM} />}

      {watch && (
        <div className="flex flex-col gap-1">
          {problem && <Problem>{problem}</Problem>}
          <Button
            kind="subtle"
            className="self-start"
            disabled={busy || held}
            title={held ? 'Currently held in Lots' : undefined}
            aria-label={`Stop watching ${ticker}`}
            aria-describedby={held ? heldId : undefined}
            onClick={() => void remove()}
          >
            Stop watching
          </Button>
          {held && (
            <p id={heldId} className="text-small text-ink-2">
              Currently held in Lots, so it stays on the watchlist.
            </p>
          )}
        </div>
      )}
    </Page>
  );
}

export function StockPage() {
  const { error } = useAppData();
  const { model, reload } = useSharesModel();
  const ticker = (useParams()['ticker'] ?? '').toUpperCase();
  if (!model) {
    return (
      <Page title={ticker || 'Shares'}>
        {error ? <Problem>{error}</Problem> : <p className="text-ink-2">Loading…</p>}
      </Page>
    );
  }
  return <Stock key={ticker} model={model} ticker={ticker} onChanged={reload} />;
}
