/**
 * Shares > Record: your own stock picks against the same dollars in VOO, lot by lot
 * (docs/SATELLITE_SPEC.md, step 4c), and where each stock you still hold ranks now (amendment
 * A6). Under it, the record on paper (PaperRecord.tsx, step 4b). The arithmetic is src/lib/record.ts; this says what it counts, in words, so every figure
 * can be checked against your brokerage. Signed numbers in plain ink: no colours that mean good
 * or bad.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import {
  BENCHMARK,
  inSatellite,
  satelliteRecord,
  type RecordRow,
  type SatelliteRecord,
} from '../../lib/record';
import { GroupedList, Section } from '../../app/ui';
import { readAllocation } from './allocationSetup';
import { exact, percent, shortDate, signed } from './format';
import { stockPath } from './paths';
import { PaperRecordView } from './PaperRecord';
import { noScoreReason, type SharesModel } from './sharesModel';
import { Fact } from './stockParts';

const list = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${String(items.at(-1))}`;

const lotsWord = (n: number) => (n === 1 ? '1 lot' : `${String(n)} lots`);

/** "3 months", "1 month", "less than a month". */
const monthsText = (n: number) =>
  n === 0 ? 'less than a month' : n === 1 ? '1 month' : `${String(n)} months`;

function waitingText(row: RecordRow): string {
  if (row.waiting === 'too-old') {
    return 'Bought before the price history starts (five years back), so it has no comparison.';
  }
  if (row.waiting === 'benchmark') {
    return `${BENCHMARK}'s close for one of its days isn't in yet. It follows the next price refresh.`;
  }
  return `${row.ticker}'s close for one of its days isn't in yet. It follows the next price refresh.`;
}

function Headline({ record }: { record: SatelliteRecord }) {
  const { aheadCents: ahead, from } = record;
  const since = from ? `Since ${shortDate(from)}, your` : 'Your';
  return (
    <p>
      {ahead === 0 ? (
        <>
          {since} stocks are level with the same dollars in {BENCHMARK}.
        </>
      ) : (
        <>
          {since} stocks are <span className="tabular font-semibold">{exact(Math.abs(ahead))}</span>{' '}
          {ahead > 0 ? 'ahead of' : 'behind'} the same dollars in {BENCHMARK}.
        </>
      )}
    </p>
  );
}

function LotLine({ row }: { row: RecordRow }) {
  const soldAll = row.sharesLeftE4 === 0;
  const soldSome = row.soldCents > 0 && !soldAll;
  return (
    <li className="flex flex-col gap-1 p-4">
      <span className="flex items-baseline justify-between gap-4">
        <span className="font-semibold">
          <Link
            to={stockPath(row.ticker)}
            className="text-cobalt underline-offset-4 hover:underline"
          >
            {row.ticker}
          </Link>
          , bought {shortDate(row.bought)}
        </span>
        <span className="tabular shrink-0">
          {row.aheadCents === null ? 'Waiting' : signed(row.aheadCents)}
        </span>
      </span>
      <span className="text-small text-ink-2">
        Paid <span className="tabular">{exact(row.costCents)}</span>.{' '}
        {row.worthCents === null ? (
          'No price for it yet.'
        ) : soldAll ? (
          <>
            Sold for <span className="tabular">{exact(row.worthCents)}</span>.
          </>
        ) : (
          <>
            Worth <span className="tabular">{exact(row.worthCents)}</span> at the last close
            {soldSome && (
              <>
                , counting <span className="tabular">{exact(row.soldCents)}</span> already sold
              </>
            )}
            .
          </>
        )}
      </span>
      {row.withDividendsCents !== null && row.benchmarkCents !== null ? (
        <span className="text-small">
          With dividends reinvested:{' '}
          <span className="tabular">{exact(row.withDividendsCents)}</span>. The same dollars in{' '}
          {BENCHMARK}: <span className="tabular">{exact(row.benchmarkCents)}</span>.
        </span>
      ) : (
        <span className="text-small">{waitingText(row)}</span>
      )}
      {row.dividendsMissed && (
        <span className="text-small text-ink-2">
          It was sold in full and is no longer watched, so the dividends it paid aren't counted.
        </span>
      )}
    </li>
  );
}

export function RecordView({ model }: { model: SharesModel }) {
  const [setup] = useState(() => readAllocation());
  const funds = new Set(setup.buckets.filter((b) => !b.catchAll).flatMap((b) => b.tickers));
  const apart = new Set(setup.apart);
  const record = satelliteRecord({
    lots: model.lots,
    quotes: model.quotes,
    counts: (lot) => inSatellite(lot, funds, apart),
    today: model.today,
  });
  const leftOut = [...new Set([BENCHMARK, ...funds])].sort(
    (a, b) => Number(b === BENCHMARK) - Number(a === BENCHMARK) || a.localeCompare(b),
  );
  const heldNow = [
    ...new Set(record.rows.filter((r) => r.sharesLeftE4 > 0).map((r) => r.ticker)),
  ].sort();
  const worthHeld = record.rows.reduce(
    (n, r) => n + (r.sharesLeftE4 > 0 && r.worthCents !== null ? r.worthCents - r.soldCents : 0),
    0,
  );
  const watchOf = (ticker: string) => model.watchlist.find((w) => w.data.ticker === ticker);

  return (
    <>
      <Section id="record-heading" title={`Your stocks against ${BENCHMARK}`}>
        {record.rows.length === 0 ? (
          <p className="text-ink-2">
            No stock lots in a Roth IRA yet. Add one on Holdings with "Held in" set to Roth IRA, and
            it shows here beside what the same dollars would be worth in {BENCHMARK}.
          </p>
        ) : record.compared === 0 ? (
          <p className="text-ink-2">
            {lotsWord(record.waiting)} recorded, waiting for a price refresh before{' '}
            {record.waiting === 1 ? 'it' : 'they'} can be compared.
          </p>
        ) : (
          <>
            <Headline record={record} />
            <dl className="flex flex-col gap-1 rounded-xl bg-surface px-4 py-3">
              <Fact term="Paid for the lots">{exact(record.costCents)}</Fact>
              <Fact term="Worth now, with what was sold">{exact(record.worthCents)}</Fact>
              <Fact term="With dividends reinvested">{exact(record.withDividendsCents)}</Fact>
              <Fact term={`The same dollars in ${BENCHMARK}`}>{exact(record.benchmarkCents)}</Fact>
              <Fact term={record.aheadCents < 0 ? `Behind ${BENCHMARK}` : `Ahead of ${BENCHMARK}`}>
                {signed(record.aheadCents)}
                {record.aheadBps !== null && ` (${percent(record.aheadBps)})`}
              </Fact>
            </dl>
            <p className="text-small text-ink-2">
              {record.months !== null && record.asOf !== null
                ? `It stands on ${monthsText(record.months)}, to the ${shortDate(record.asOf)} close. `
                : ''}
              A real edge of ordinary size still trails about one time in four over five years, so
              read this as a record, not a verdict.
              {record.waiting > 0 &&
                ` ${lotsWord(record.waiting)} ${record.waiting === 1 ? 'waits' : 'wait'} for a price refresh and ${record.waiting === 1 ? "isn't" : "aren't"} in these figures.`}
            </p>
          </>
        )}
        <p className="text-small text-ink-2">
          What counts: lots held in a Roth IRA, leaving out {list(leftOut)}
          {apart.size > 0 ? `, and ${list([...apart].sort())} held apart` : ''}. Each lot's cost
          buys {BENCHMARK} at that day's close, and sells it on the days you sold. Both sides count
          dividends as reinvested, so the figures run a little above what your brokerage shows as
          the shares' worth.
        </p>
      </Section>

      {record.rows.length > 0 && (
        <Section id="record-lots-heading" title="Lot by lot">
          <GroupedList label={`Lots against ${BENCHMARK}`}>
            {record.rows.map((r) => (
              <LotLine key={r.id} row={r} />
            ))}
          </GroupedList>
        </Section>
      )}

      {record.rows.length > 0 && (
        <Section id="record-ranks-heading" title="Where your stocks rank now">
          {heldNow.length === 0 ? (
            <p className="text-ink-2">None of these lots is still held.</p>
          ) : (
            <GroupedList label="Ranks of the stocks you hold">
              {heldNow.map((ticker) => {
                const score = model.scores.get(ticker);
                const rank = score?.rank ?? null;
                const watch = watchOf(ticker);
                return (
                  <li key={ticker} className="flex items-baseline justify-between gap-4 p-4">
                    <Link
                      to={stockPath(ticker)}
                      className="font-semibold text-cobalt underline-offset-4 hover:underline"
                    >
                      {ticker}
                    </Link>
                    <span className="text-right text-small">
                      {rank !== null
                        ? `#${String(rank)} of ${String(model.scored)}`
                        : !watch
                          ? "Not on your watchlist, so it isn't ranked"
                          : `Not ranked: ${noScoreReason(score, model.quotes.get(ticker), watch.data.notFound === true)}`}
                    </span>
                  </li>
                );
              })}
            </GroupedList>
          )}
          <p className="text-small text-ink-2">
            {record.soldLast12MonthsCents > 0 ? (
              <>
                Sold in the last 12 months:{' '}
                <span className="tabular">{exact(record.soldLast12MonthsCents)}</span>
                {worthHeld > 0 &&
                  `, ${percent(Math.round((record.soldLast12MonthsCents / worthHeld) * 10_000), false)} of what the stocks you hold are worth now`}
                .
              </>
            ) : (
              'Nothing sold in the last 12 months.'
            )}{' '}
            A sale inside a Roth IRA isn't taxed.
          </p>
        </Section>
      )}

      <PaperRecordView record={model.data.paperRecord} />
    </>
  );
}
