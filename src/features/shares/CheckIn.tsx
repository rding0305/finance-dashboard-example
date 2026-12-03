/**
 * Check-in: the month's routine on one screen, in the order you do it, each step with a tick that
 * starts fresh every month (kept in this browser). One sentence at the top says what your own
 * rules flag; the steps below show the working. Nothing here is a recommendation: the targets,
 * the labels and the rules are yours (src/features/shares/checkInSteps.ts).
 */
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { MAX_PURCHASE_BPS, MAX_STOCKS, SECTOR_CAP, type BuyPlan } from '../../lib/buyRule';
import { DEFAULT_TAX_BPS, type ApartStock } from '../../lib/heldApart';
import { monthName } from '../../lib/headline';
import { sectorOf } from '../../lib/sectors';
import { ACCOUNT_NAMES, formatShares, LOT_ACCOUNTS, type LotAccount } from '../../lib/shares';
import { GroupedList } from '../../app/ui';
import { readAllocation } from './allocationSetup';
import { Basis } from './Basis';
import {
  cashFromText,
  checkIn,
  readCashAccount,
  readCashText,
  readTicks,
  SOON_DAYS,
  writeCashAccount,
  writeCashText,
  writeTicks,
  type BuyStep,
  type Step,
} from './checkInSteps';
import { exact, money, percent, shortDate, signed } from './format';
import type { SharesModel } from './sharesModel';
import { stockPath } from './paths';

const link = 'font-semibold text-cobalt underline-offset-4 hover:underline';
const rowLink =
  'flex min-h-11 flex-col justify-center px-4 py-2 focus-visible:outline-2 focus-visible:outline-cobalt';

function StepSection({
  step,
  title,
  done,
  onDone,
  children,
}: {
  step: Step;
  title: string;
  done: boolean;
  onDone: (step: Step, on: boolean) => void;
  children: ReactNode;
}) {
  const id = `check-in-${step}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-4">
        <h2 id={id} className="text-lead font-semibold">
          {title}
        </h2>
        <label className="flex min-h-11 shrink-0 items-center gap-2 text-small text-ink-2">
          <input
            type="checkbox"
            className="size-5 accent-cobalt"
            aria-label={`${title}: done this month`}
            checked={done}
            onChange={(e) => {
              onDone(step, e.target.checked);
            }}
          />
          Done
        </label>
      </div>
      {children}
    </section>
  );
}

/** "A, B and C". */
const listed = (items: readonly string[]) =>
  items.length <= 1
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;

/** The stocks the buy rule gives, with each one's part of the cash and what it passed over. */
function StockPlan({ plan, amountCents }: { plan: BuyPlan; amountCents: number | null }) {
  if (plan.kind === 'none') {
    return (
      <p className="text-ink-2">
        {plan.why === 'no-ranks'
          ? 'No watched stock has a score yet, so the buy rule has nothing to pick from.'
          : plan.why === 'none-in-top-half'
            ? `You hold ${String(MAX_STOCKS)} stocks and none of them is in the top half, so the rule has no holding to add to.`
            : `Every ranked stock is one you hold or in a sector that already has ${String(SECTOR_CAP)}.`}
      </p>
    );
  }
  const { picks, passed, capCents, wanted } = plan;
  const sectorsFull = [...new Set(passed.map((p) => p.sector))];
  return (
    <>
      <p>
        {plan.mode === 'new'
          ? `The buy rule takes the highest-ranked stock you don't hold, with at most ${String(SECTOR_CAP)} in one sector.`
          : `You hold ${String(MAX_STOCKS)} stocks, so the cash adds to the smallest holding still in the top half.`}
      </p>
      <ol
        aria-label="What the buy rule gives"
        className="divide-y divide-hairline rounded-xl bg-surface"
      >
        {picks.map((p) => (
          <li key={p.ticker}>
            <Link to={stockPath(p.ticker)} className={`${rowLink} gap-0.5`}>
              <span className="flex items-baseline justify-between gap-4">
                <span>
                  <span className="font-semibold">{p.ticker}</span>{' '}
                  <span className="tabular text-small text-ink-2">#{p.rank}</span>
                </span>
                {p.amountCents !== null && <span className="tabular">{exact(p.amountCents)}</span>}
              </span>
              <span className="text-small text-ink-2">
                {p.sector}, score <span className="tabular">{Math.round(p.score)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
      {amountCents !== null && capCents !== null && wanted > 1 && (
        <p className="text-small text-ink-2">
          {exact(amountCents)} in one stock would be more than {percent(MAX_PURCHASE_BPS, false)} of
          your holdings ({exact(capCents)}), so it is split in equal parts
          {picks.length < wanted
            ? `. That would take ${String(wanted)} stocks, and ${String(picks.length)} ${picks.length === 1 ? 'is all that fits' : 'are all that fit'}.`
            : '.'}
        </p>
      )}
      {passed.length > 0 && (
        <p className="text-small text-ink-2">
          Passed over: {listed(passed.map((p) => `${p.ticker} (#${String(p.rank)})`))}.{' '}
          {listed(sectorsFull)} already {sectorsFull.length === 1 ? 'has' : 'have'}{' '}
          {String(SECTOR_CAP)}.
        </p>
      )}
    </>
  );
}

/** "3 lots stay: 2 not long-term yet (the first on Apr 1, 2027), 3 below their cost." */
function waitingText(w: ApartStock['waiting']): string {
  const parts = [
    w.notLongTerm > 0 && w.nextLongTerm
      ? `${String(w.notLongTerm)} not long-term yet (the first on ${shortDate(w.nextLongTerm)})`
      : '',
    w.belowCost > 0
      ? `${String(w.belowCost)} below ${w.belowCost === 1 ? 'its' : 'their'} cost`
      : '',
    w.unpriced > 0 ? `${String(w.unpriced)} without a price` : '',
  ].filter(Boolean);
  return `${String(w.lots)} ${w.lots === 1 ? 'lot stays' : 'lots stay'} under your rule: ${parts.join(', ')}.`;
}

/** One stock held apart: its new plan lots, the lots that meet your sell rule, and the rest. */
function ApartStockView({ stock }: { stock: ApartStock }) {
  const { ticker, newPlanLots, toSell, waiting } = stock;
  const row = 'flex flex-col gap-0.5 px-4 py-2';
  return (
    <div className="flex flex-col gap-2">
      <p>
        <Link to={stockPath(ticker)} className={link}>
          {ticker}
        </Link>
        {stock.worthCents !== null && (
          <>
            : <span className="tabular">{exact(stock.worthCents)}</span> held apart from the
            buckets.
          </>
        )}
      </p>
      {newPlanLots.length > 0 && (
        <GroupedList label={`New ${ticker} plan lots to sell`}>
          {newPlanLots.map((l) => (
            <li key={l.id} className={row}>
              <span className="font-semibold">The {shortDate(l.date)} lot: sell it</span>
              <span className="text-small text-ink-2">
                Your rule sells a new stock purchase plan lot at once. {formatShares(l.sharesE4)}{' '}
                shares
                {l.worthCents !== null && (
                  <>
                    , worth <span className="tabular">{exact(l.worthCents)}</span>
                  </>
                )}
                {l.gainCents !== null && (
                  <>
                    ; gain if sold today <span className="tabular">{signed(l.gainCents)}</span>
                  </>
                )}
                .
              </span>
            </li>
          ))}
        </GroupedList>
      )}
      {toSell.length > 0 && (
        <GroupedList label={`${ticker} lots that meet your sell rule`}>
          {toSell.map((l) => (
            <li key={l.id} className={row}>
              <span className="font-semibold">
                The {shortDate(l.date)} lot: {l.taxed ? 'long-term and ' : ''}
                at or above its cost
              </span>
              <span className="text-small text-ink-2">
                Gain <span className="tabular">{signed(l.gainCents)}</span>
                {l.taxCents > 0 && (
                  <>
                    , tax at {percent(DEFAULT_TAX_BPS, false)}{' '}
                    <span className="tabular">{exact(l.taxCents)}</span>
                  </>
                )}
                . You'd keep <span className="tabular">{exact(l.keepCents)}</span> of{' '}
                <span className="tabular">{exact(l.worthCents)}</span>.
              </span>
            </li>
          ))}
        </GroupedList>
      )}
      {newPlanLots.length === 0 && toSell.length === 0 && (
        <p>No lot meets your sell rule: long-term, and worth at least what it cost.</p>
      )}
      {waiting.lots > 0 && <p className="text-small text-ink-2">{waitingText(waiting)}</p>}
    </div>
  );
}

/** What this month's cash buys under your buckets and the buy rule. */
function BuyAnswer({ buy, amountCents }: { buy: BuyStep; amountCents: number | null }) {
  if (buy.kind === 'none') return null;
  const cash = amountCents === null ? "This month's cash" : exact(amountCents);
  if (buy.kind === 'fund') {
    return buy.tickers.length === 0 ? (
      <p>
        {cash} goes to <span className="font-semibold">{buy.bucket}</span>, which names no tickers.
        Add its fund under Holdings to see it here.
      </p>
    ) : buy.tickers.length === 1 ? (
      <p>
        {cash} goes to <span className="font-semibold">{buy.bucket}</span>: buy{' '}
        <span className="font-semibold">{buy.tickers[0]}</span>.
      </p>
    ) : (
      <p>
        {cash} goes to <span className="font-semibold">{buy.bucket}</span>. Its tickers are{' '}
        {listed(buy.tickers)}; which of them is yours to choose.
      </p>
    );
  }
  return (
    <>
      <p>
        {cash} goes to <span className="font-semibold">{buy.bucket}</span>, your bucket for
        individual stocks. You hold {buy.heldStocks} of {MAX_STOCKS}.
      </p>
      <StockPlan plan={buy.plan} amountCents={amountCents} />
    </>
  );
}

export function CheckIn({ model }: { model: SharesModel }) {
  const cashId = useId();
  const [{ buckets, apart: heldApart }] = useState(() => readAllocation());
  const [cashText, setCashText] = useState(() => readCashText());
  const [cashIn, setCashIn] = useState<LotAccount>(() => readCashAccount());
  const amountCents = cashFromText(cashText);
  const [ticks, setTicks] = useState<Step[]>(() => readTicks(model.currentMonth));
  const result = checkIn({
    buckets,
    apart: heldApart,
    amountCents,
    cashIn,
    sectorOf: (ticker) => sectorOf(model.quotes.get(ticker)?.sic),
    scored: model.scored,
    totals: model.totals,
    lots: model.lots,
    today: model.today,
    currentMonth: model.currentMonth,
    priceOf: model.priceOf,
    held: model.held,
    scores: model.scores,
    reviewOf: model.reviewOf,
    holds: model.holds,
  });
  const onDone = (step: Step, on: boolean) => {
    const next = on ? [...ticks.filter((s) => s !== step), step] : ticks.filter((s) => s !== step);
    setTicks(next);
    writeTicks(model.currentMonth, next);
  };
  const stepProps = (step: Step) => ({ step, done: ticks.includes(step), onDone });
  const { cash, buy, apart, flagged, soon, top } = result;
  const apartList = result.apartStocks;
  const unflagged = result.heldCount - flagged.length;

  return (
    <>
      <section aria-labelledby="check-in-heading" className="flex flex-col gap-2">
        <h2 id="check-in-heading" className="text-lead font-semibold">
          {monthName(model.currentMonth)} check-in
        </h2>
        <p className="text-lead">{result.headline}</p>
        <Basis model={model} />
      </section>

      <StepSection {...stepProps('apart')} title="1. Stock held apart">
        {apartList.length === 0 ? (
          <p className="text-ink-2">You hold no stock apart from the buckets.</p>
        ) : (
          apartList.map((s) => <ApartStockView key={s.ticker} stock={s} />)
        )}
      </StepSection>

      <StepSection {...stepProps('held')} title="2. Stocks you hold">
        {result.heldCount === 0 ? (
          <p className="text-ink-2">You hold no shares yet.</p>
        ) : flagged.length === 0 ? (
          <p>
            None of the {result.heldCount} {result.heldCount === 1 ? 'stock' : 'stocks'} you hold is
            flagged by their yearly review.
          </p>
        ) : (
          <>
            <GroupedList label="Held stocks flagged by their yearly review">
              {flagged.map((f) => (
                <li key={f.ticker}>
                  <Link to={stockPath(f.ticker)} className={rowLink}>
                    <span className="font-semibold">
                      {f.ticker}
                      {f.hold && (
                        <span className="font-normal text-ink-2">: your Hold flag keeps it</span>
                      )}
                    </span>
                    <span className="text-small text-ink-2">{f.review.text}</span>
                  </Link>
                </li>
              ))}
            </GroupedList>
            {unflagged > 0 && (
              <p className="text-small text-ink-2">
                The other {unflagged} you hold {unflagged === 1 ? "isn't" : "aren't"} flagged.
              </p>
            )}
          </>
        )}
      </StepSection>

      <StepSection {...stepProps('soon')} title="3. Lots turning long-term">
        {soon.length === 0 ? (
          <p className="text-ink-2">No lot turns long-term in the next {SOON_DAYS} days.</p>
        ) : (
          <GroupedList label={`Lots turning long-term within ${String(SOON_DAYS)} days`}>
            {soon.map((l) => (
              <li key={l.id}>
                <Link to={stockPath(l.ticker)} className={rowLink}>
                  <span className="font-semibold">
                    {l.ticker}, {shortDate(l.date)}
                  </span>
                  <span className="text-small text-ink-2">
                    Long-term from {shortDate(l.longTermFrom)}, in {l.days}{' '}
                    {l.days === 1 ? 'day' : 'days'}.
                    {l.gainCents !== null && (
                      <>
                        {' '}
                        Gain if sold today: <span className="tabular">{signed(l.gainCents)}</span>.
                      </>
                    )}
                  </span>
                </Link>
              </li>
            ))}
          </GroupedList>
        )}
      </StepSection>

      <StepSection {...stepProps('cash')} title="4. Where new cash goes">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={cashId} className="text-small">
                Cash to invest this month $
              </label>
              <input
                id={cashId}
                inputMode="decimal"
                className="tabular min-h-11 w-36 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
                aria-describedby={`${cashId}-help`}
                value={cashText}
                onChange={(e) => {
                  setCashText(e.target.value);
                  writeCashText(e.target.value);
                }}
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${cashId}-account`} className="text-small">
                The cash is in
              </label>
              <select
                id={`${cashId}-account`}
                className="min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
                value={cashIn}
                onChange={(e) => {
                  const next = LOT_ACCOUNTS.find((a) => a === e.target.value) ?? 'taxable';
                  setCashIn(next);
                  writeCashAccount(next);
                }}
              >
                {LOT_ACCOUNTS.map((a) => (
                  <option key={a} value={a}>
                    {ACCOUNT_NAMES[a]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p id={`${cashId}-help`} className="text-small text-ink-2">
            {amountCents === null
              ? 'Type an amount above $0 to see amounts in step 5.'
              : 'Sets the amounts in step 5. Kept in this browser; no lot is added or changed.'}
          </p>
        </div>
        {cash.kind === 'bucket' && cash.rule === 'stocks-first' ? (
          <p>
            Money in the Roth IRA buys stocks while{' '}
            <span className="font-semibold">{cash.name}</span> is below its target: it's{' '}
            <span className="tabular">{percent(cash.currentBps, false)}</span> of your buckets
            against a target of <span className="tabular">{percent(cash.targetBps, false)}</span>.
          </p>
        ) : cash.kind === 'bucket' && cash.empty && cash.rule === 'furthest' ? (
          <p>
            Nothing is in a bucket yet, so new cash goes to the one with the largest target:{' '}
            <span className="font-semibold">{cash.name}</span>, at{' '}
            <span className="tabular">{percent(cash.targetBps, false)}</span>.
          </p>
        ) : cash.kind === 'bucket' ? (
          <p>
            {cash.rule === 'funds-only'
              ? 'Money in the taxable account buys funds; the stocks are bought in the Roth IRA. '
              : cash.rule === 'roth-funds'
                ? 'Your stock bucket is at its target, so the Roth IRA’s cash goes to a fund. '
                : ''}
            <span className="font-semibold">{cash.name}</span> is{' '}
            {cash.rule === 'furthest' ? '' : 'the fund bucket '}furthest below its target: it's{' '}
            <span className="tabular">{percent(cash.currentBps, false)}</span> of your buckets
            against a target of <span className="tabular">{percent(cash.targetBps, false)}</span>.
          </p>
        ) : cash.kind === 'on-target' ? (
          <p>No bucket is below its target.</p>
        ) : cash.kind === 'funds-on-target' ? (
          <p>
            No fund bucket is below its target.{' '}
            <span className="font-semibold">{cash.stockBucket}</span> is, and its stocks are bought
            in the Roth IRA: choose Roth IRA above when the cash is there.
          </p>
        ) : (
          <p className="text-ink-2">
            Set up target buckets to see which one is furthest below its target.
          </p>
        )}
        {apart && (
          <p className="text-small text-ink-2">
            {listed(apart.tickers)} ({money(apart.valueCents)}){' '}
            {apart.tickers.length === 1 ? 'is' : 'are'} held apart from the buckets and not counted
            in these shares.
          </p>
        )}
        <Link
          to="/shares/holdings"
          className={`${link} inline-flex min-h-11 items-center self-start`}
        >
          {cash.kind === 'no-buckets'
            ? 'Set up buckets under Holdings'
            : 'See every bucket under Holdings'}
        </Link>
      </StepSection>

      <StepSection {...stepProps('top')} title="5. What to buy">
        <BuyAnswer buy={buy} amountCents={amountCents} />
        {top.length === 0 ? (
          <p className="text-ink-2">
            No stock you don't hold carries one of your top labels right now.
          </p>
        ) : (
          <details className="rounded-xl bg-surface" open={result.topOpen || undefined}>
            <summary className="flex min-h-11 cursor-pointer items-center px-4 font-semibold">
              {top.length} with your top {top.length === 1 ? 'label' : 'labels'}
            </summary>
            <ol aria-label="Top-ranked stocks you don't hold" className="divide-y divide-hairline">
              {top.map((t) => (
                <li key={t.ticker}>
                  <Link to={stockPath(t.ticker)} className={rowLink}>
                    <span>
                      <span className="tabular text-small text-ink-2">#{t.rank}</span>{' '}
                      <span className="font-semibold">{t.ticker}</span>{' '}
                      <span className="text-small text-ink-2">
                        {t.label}, score <span className="tabular">{Math.round(t.score)}</span>
                      </span>
                    </span>
                  </Link>
                </li>
              ))}
            </ol>
          </details>
        )}
        {top.length > 0 && result.topWhy && buy.kind === 'none' && (
          <p className="text-small text-ink-2">{result.topWhy}</p>
        )}
      </StepSection>
    </>
  );
}
