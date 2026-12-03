/**
 * Shares > Record, the part on paper (docs/SATELLITE_SPEC.md, step 4b): design M as tested and
 * the plan as traded, both against VOO from the first month-end the app ranked by design M, with
 * the ranking's quarterly rank correlation and where each registered stop rule stands. The
 * server works it out from every saved month-end (src/lib/paperRecord.ts); this only words it.
 * Nothing here is real money, and nothing says what to buy, sell or hold.
 */
import { Link } from 'react-router';
import { addMonths } from '../../lib/dates';
import {
  PAPER_START,
  STOP_AFTER_MONTHS,
  STOP_GAP_POINTS,
  STOP_IC,
  STOP_TURNOVER_BPS,
  type PaperRecord,
} from '../../lib/paperRecord';
import { BENCHMARK } from '../../lib/record';
import { GroupedList, Section } from '../../app/ui';
import { percent } from './format';
import { stockPath } from './paths';
import { Fact } from './stockParts';

const MONTH = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
/** "November 2026". */
const monthLabel = (month: string) => MONTH.format(new Date(`${month}-15T12:00:00Z`));

/** Growth of one dollar as a signed percent: 1.08 is "+8.0%". */
const grown = (growth: number) => percent(Math.round((growth - 1) * 10_000));
const dollars = (n: number) =>
  `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "+8.0 points" / "−3.2 points". */
const points = (n: number) =>
  `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n).toFixed(1)} ${Math.abs(n) === 1 ? 'point' : 'points'}`;
/** A rank correlation as "+0.031". */
const correlation = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(3)}`;
const monthsWord = (n: number) => (n === 1 ? '1 month' : `${String(n)} months`);

function Holdings({
  label,
  holdings,
  cashBps,
}: {
  label: string;
  holdings: PaperRecord['designM']['holdings'];
  cashBps: number;
}) {
  return (
    <details className="rounded-xl bg-surface">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
        {label} ({holdings.length})
      </summary>
      <ul aria-label={label} className="divide-y divide-hairline">
        {holdings.map((h) => (
          <li key={h.ticker} className="flex items-baseline justify-between gap-4 px-4 py-2">
            <span>
              <Link
                to={stockPath(h.ticker)}
                className="font-semibold text-cobalt underline-offset-4 hover:underline"
              >
                {h.ticker}
              </Link>
              <span className="text-small text-ink-2">
                {' '}
                {h.sector}, since {monthLabel(h.bought)}
              </span>
            </span>
            <span className="tabular shrink-0 text-right text-small">
              {percent(h.shareBps, false)}
              {h.growth !== null && ` (${grown(h.growth)})`}
            </span>
          </li>
        ))}
      </ul>
      <p className="px-4 py-2 text-small text-ink-2">
        Each stock's share of the portfolio now, and how far it has come since it was bought.
        {cashBps > 0 && ` ${percent(cashBps, false)} is waiting as cash.`}
      </p>
    </details>
  );
}

function Reviews({ reviews }: { reviews: PaperRecord['designM']['reviews'] }) {
  const later = reviews.slice(1);
  if (later.length === 0) {
    return (
      <p className="text-small text-ink-2">
        It is reviewed once a year, at the end of September. No review has come yet.
      </p>
    );
  }
  return (
    <details className="rounded-xl bg-surface">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
        September reviews ({later.length})
      </summary>
      <ul aria-label="September reviews" className="divide-y divide-hairline">
        {[...later].reverse().map((r) => (
          <li key={r.month} className="flex flex-col gap-1 px-4 py-2 text-small">
            <span className="font-semibold">
              {monthLabel(r.month)}: {percent(r.soldBps, false)} sold
            </span>
            {r.sold.length === 0 ? (
              <span className="text-ink-2">Nothing sold.</span>
            ) : (
              <span>Sold {r.sold.map((s) => `${s.ticker} (${s.why})`).join(', ')}.</span>
            )}
            {r.bought.length > 0 && <span>Bought {r.bought.join(', ')}.</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

function StopRules({ record }: { record: PaperRecord }) {
  const { stop, ic, months } = record;
  const known = ic.quarters.filter((q) => q.ic !== null).length;
  const rules: { key: 'ic' | 'gap' | 'turnover'; rule: string; now: string }[] = [
    {
      key: 'ic',
      rule: `Average rank correlation at or below ${correlation(STOP_IC)}`,
      now:
        ic.average === null
          ? 'No quarter measured yet'
          : `${correlation(ic.average)} over ${known === 1 ? '1 quarter' : `${String(known)} quarters`}`,
    },
    {
      key: 'gap',
      rule: `Trailing ${BENCHMARK} by more than ${String(STOP_GAP_POINTS)} points in total`,
      now: months === 0 ? 'No month counted yet' : points(stop.gapPoints),
    },
    {
      key: 'turnover',
      rule: `More than ${String(STOP_TURNOVER_BPS / 100)}% of the holdings sold in a year`,
      now:
        stop.turnoverBps === null
          ? 'No review yet'
          : `${percent(stop.turnoverBps, false)} at the last review`,
    },
  ];
  return (
    <>
      <GroupedList label="Registered stop rules">
        {rules.map((r) => (
          <li key={r.key} className="flex flex-col gap-1 p-4">
            <span>{r.rule}</span>
            <span className="text-small text-ink-2">
              Now: {r.now}.{stop.broken.includes(r.key) && ' This rule is broken.'}
            </span>
          </li>
        ))}
      </GroupedList>
      <p className="text-small text-ink-2">
        {stop.applies
          ? stop.broken.length === 0
            ? 'Five live years have passed, so the rules apply. None is broken.'
            : 'Five live years have passed, so the rules apply.'
          : `The rules apply after five live years: ${String(months)} of ${String(STOP_AFTER_MONTHS)} months so far. Until then these are only where things stand.`}{' '}
        The gap is measured before tax.
      </p>
    </>
  );
}

export function PaperRecordView({ record }: { record: PaperRecord | null }) {
  if (!record) {
    return (
      <Section id="paper-heading" title="Design M on paper">
        <p className="text-ink-2">
          Not started yet. It begins with the first month-end from {monthLabel(PAPER_START)} that
          has at least 15 ranked stocks, once that month is over and its prices are in. It is worked
          out again each night.
        </p>
      </Section>
    );
  }
  const { designM, plan, benchmark, months, ic } = record;
  const next = addMonths(record.through, 1);
  const firstQuarter = ic.quarters[0];
  return (
    <>
      <Section id="paper-heading" title="Design M on paper">
        <p>
          Not real money. This is design M run by the rules it was tested under, from the end of{' '}
          {monthLabel(record.start)}
          {months === 0
            ? `. It has bought its stocks; the first month counts once ${monthLabel(next)} is over and its prices are in.`
            : `, ${monthsWord(months)} counted, to the end of ${monthLabel(record.through)}.`}
        </p>
        <dl className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3">
          <Fact term="Design M as tested">{grown(designM.growth)}</Fact>
          <Fact term={BENCHMARK}>{grown(benchmark.growth)}</Fact>
          <Fact term={`Design M less ${BENCHMARK}`}>{points(record.stop.gapPoints)}</Fact>
        </dl>
        <p className="text-small text-ink-2">
          After tax at 15%: design M {grown(designM.afterTax)}, {BENCHMARK}{' '}
          {grown(benchmark.afterTax)}. That counts tax on dividends as they are paid, on gains when
          sold, and on selling everything at the end. The portfolio is fifteen stocks bought in
          equal amounts, at most 4 a sector, reviewed each September and otherwise left alone.
          {record.settling &&
            ` ${monthLabel(record.settling)} has ended, and is counted once all its prices are in.`}
        </p>
        <Holdings label="Stocks it holds" holdings={designM.holdings} cashBps={designM.cashBps} />
        <Reviews reviews={designM.reviews} />
        {designM.asCash.length > 0 && (
          <p className="text-small text-ink-2">
            Counted as cash from the month its prices stopped, until the next review:{' '}
            {designM.asCash.map((c) => `${c.ticker} (${monthLabel(c.from)})`).join(', ')}.
          </p>
        )}
      </Section>

      <Section id="paper-plan-heading" title="Your plan on paper">
        <p>
          One dollar at every month-end since {monthLabel(record.start)}, by your buying and yearly
          review rules: {dollars(plan.deposits)} in, worth{' '}
          <span className="tabular font-semibold">{dollars(plan.value)}</span>. The same deposits in{' '}
          {BENCHMARK}: <span className="tabular">{dollars(plan.benchmark)}</span>.
        </p>
        <p className="text-small text-ink-2">
          This buys a stock every month, where you buy in about four months a year, so it fills
          faster than your own. No tax is counted, as in a Roth IRA.
          {plan.soldLast12Bps > 0 &&
            ` Sold over the last 12 months: ${percent(plan.soldLast12Bps, false)} of it.`}
        </p>
        <Holdings label="Stocks the plan holds" holdings={plan.holdings} cashBps={plan.cashBps} />
      </Section>

      <Section id="paper-rules-heading" title="The ranking and the stop rules">
        <p>
          {ic.average !== null
            ? `Across every ranked stock, the score's rank correlation with the next quarter's return averages ${correlation(ic.average)}.`
            : firstQuarter
              ? `The first quarter measured, ${monthLabel(firstQuarter.month)}, had too few stocks for a rank correlation.`
              : 'No quarter has been measured yet. Each quarter-end ranking is set against the next three months of returns, so the first figure comes a quarter after the first quarter-end.'}
        </p>
        {ic.quarters.length > 0 && (
          <details className="rounded-xl bg-surface">
            <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
              Quarter by quarter ({ic.quarters.length})
            </summary>
            <ul aria-label="Rank correlation by quarter" className="divide-y divide-hairline">
              {[...ic.quarters].reverse().map((q) => (
                <li key={q.month} className="flex items-baseline justify-between gap-4 px-4 py-2">
                  <span>{monthLabel(q.month)}</span>
                  <span className="tabular text-small">
                    {q.ic === null ? 'too few stocks' : correlation(q.ic)} ({q.stocks} stocks)
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <StopRules record={record} />
      </Section>
    </>
  );
}
