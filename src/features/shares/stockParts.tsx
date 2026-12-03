/**
 * The pieces a stock is shown with, shared by the Watchlist and a stock's own page: its badges,
 * its facts, and the three folded workings (how the score is worked out, month-end ranks, more
 * numbers).
 */
import {
  SIGNAL_NAMES,
  SIGNAL_WEIGHTS,
  SIGNALS,
  type FactorScore,
  type LabelRule,
} from '../../lib/factorScore';
import { isFinancial } from '../../lib/fundamentals';
import { shortMonth, type MonthEnd } from '../../lib/reviewRule';
import type { QuoteSummary } from '../../lib/shares';
import { peMissingText } from '../../lib/shares';
import { percent, shortDate, signalText } from './format';

export function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-ink-2">{term}</dt>
      <dd className="tabular text-right">{children}</dd>
    </div>
  );
}

const dash = '—';
const pct = (v: number | null, signed = true) => (v === null ? dash : percent(v, signed));

/** Why the filing figures are blank, when it's the filings as a whole (not one figure). */
function filingsLine(quote: QuoteSummary): string {
  const { asOf, latestBalance } = quote.fundamentals;
  if (asOf) {
    const from = `Filing figures are from the balance sheet of ${shortDate(asOf)} and the 12 months to then.`;
    return isFinancial(quote.sic)
      ? `${from} As a financial company, FCF yield and gross profit to assets don't apply.`
      : from;
  }
  if (latestBalance) {
    return `No filing figures: the SEC's data for this company ends with the balance sheet of ${shortDate(latestBalance)}, more than 200 days before the latest close.`;
  }
  const { note } = quote.pe;
  if (note === 'not-set-up' || note === 'no-filings' || note === 'unavailable') {
    return `No filing figures: ${(peMissingText(quote.pe) ?? '').toLowerCase()}.`;
  }
  return 'No filing figures: no balance sheet in the last 200 days of filings.';
}

/**
 * The longer list of facts, closed by default so the list stays short: price history first, then
 * figures from the company's filings. A dash means there's not enough history, or the company
 * doesn't report what that figure needs.
 */
export function MoreNumbers({ quote }: { quote: QuoteSummary }) {
  const { history: h, fundamentals: f } = quote;
  return (
    <details className="text-small">
      <summary className="min-h-11 cursor-pointer content-center font-semibold text-cobalt">
        More numbers
      </summary>
      <dl className="flex flex-col gap-1">
        <Fact term="Return 12 to 1 months ago">{pct(h.prior11m)}</Fact>
        <Fact term="Volatility, last year (annualized)">{pct(h.vol1y, false)}</Fact>
        <Fact term="Largest drop from a high, last year">{pct(h.maxDrawdown1y)}</Fact>
        <Fact term="Earnings yield (E/P)">{pct(f.earningsYield, false)}</Fact>
        <Fact term="Book-to-market">
          {f.bookToMarket === null ? dash : (f.bookToMarket / 10_000).toFixed(2)}
        </Fact>
        <Fact term="Free-cash-flow yield on enterprise value">{pct(f.fcfYield, false)}</Fact>
        <Fact term="Gross profit to assets">{pct(f.grossProfitability, false)}</Fact>
        <Fact term="Asset growth over a year">{pct(f.assetGrowth)}</Fact>
      </dl>
      <p className="mt-2 text-ink-2">
        {filingsLine(quote)} A dash means there isn't enough price history, or the company doesn't
        report what that figure needs.
      </p>
    </details>
  );
}

const one = (n: number) => n.toFixed(1);

/**
 * "How the score is worked out": each of the four figures with its percentile and how many it
 * was ranked among, and the weighted sum, so the score can be checked by hand.
 */
export function Workings({ quote, score }: { quote: QuoteSummary; score: FactorScore }) {
  const total = SIGNALS.reduce((n, sig) => n + SIGNAL_WEIGHTS[sig], 0);
  return (
    <details className="text-small">
      <summary className="min-h-11 cursor-pointer content-center font-semibold text-cobalt">
        How the score is worked out
      </summary>
      <p className="mb-2 text-ink-2">
        {score.sector
          ? `Sector: ${score.sector} (SEC industry code ${String(quote.sic ?? '')}).`
          : 'Sector: not known yet.'}{' '}
        A percentile is where the figure falls among the ranked stocks that have it: 0 the lowest,
        100 the highest.
      </p>
      <dl className="flex flex-col gap-1">
        {score.workings.map((w) => (
          <div key={w.signal} className="flex items-baseline justify-between gap-4">
            <dt className="text-ink-2">
              {SIGNAL_NAMES[w.signal]}{' '}
              <span className="tabular text-ink">{signalText(w.signal, w.value)}</span>
            </dt>
            <dd className="tabular text-right">
              {score.financial
                ? 'not ranked'
                : w.percentile === null
                  ? 'no figure'
                  : `${one(w.percentile)} of ${String(w.among)}`}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 tabular">
        {score.score === null
          ? score.financial
            ? "No score: financial companies aren't ranked."
            : 'No score until all four figures are there.'
          : `Score = (${score.workings
              .map((w) => `${String(SIGNAL_WEIGHTS[w.signal])} × ${one(w.percentile ?? 0)}`)
              .join(' + ')}) ÷ ${String(total)} = ${one(score.score)}.`}
      </p>
    </details>
  );
}

/**
 * The stock's past month-ends, newest first, each ranked by design M's score: the history the
 * yearly review reads.
 */
export function MonthEndRanks({ history }: { history: readonly MonthEnd[] }) {
  return (
    <details className="text-small">
      <summary className="min-h-11 cursor-pointer content-center font-semibold text-cobalt">
        Month-end ranks
      </summary>
      <p className="mb-2 text-ink-2">
        From the figures saved at each month's end, ranked among the stocks on the list then. Each
        line gives the close its figures are from. A month-end saved before the four figures were
        kept has no score.
      </p>
      <dl className="flex flex-col gap-1">
        {history.map((m) => (
          <div key={m.month} className="flex items-baseline justify-between gap-4">
            <dt className="text-ink-2">
              {shortMonth(m.month)}
              {m.asOf ? `, ${shortDate(m.asOf)} close` : ''}
            </dt>
            <dd className="tabular text-right">
              {m.rank === null || m.score === null
                ? 'No score'
                : `${String(Math.round(m.score))}, #${String(m.rank)} of ${String(m.scored)}${
                    m.below ? ', outside the top half' : ''
                  }`}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** You've chosen to keep this one whatever the score says: outlined in Cobalt, apart from the
 * score's own labels. */
export function HoldBadge() {
  return (
    <span className="ml-2 inline-block rounded-full border border-cobalt px-2 align-baseline text-small font-semibold text-cobalt">
      Hold
    </span>
  );
}

/** A quiet outlined label: this stock has shares left in Lots. */
export function HeldBadge() {
  return (
    <span className="ml-2 inline-block rounded-full border border-ink-2 px-2 align-baseline text-small font-normal text-ink-2">
      Held
    </span>
  );
}

/** A rule label from the factor score's cutoffs (Buy, Trim), outlined in its colour. */
export function ScoreLabel({ label, tone }: { label: string; tone: LabelRule['tone'] }) {
  return (
    <span
      className={`ml-2 inline-block rounded-full border px-2 align-baseline text-small font-semibold ${
        tone === 'pine' ? 'border-pine text-pine' : 'border-mulberry text-mulberry'
      }`}
    >
      {label}
    </span>
  );
}
