/**
 * A stock's four design M figures and the parts they were worked out from
 * (src/lib/designM.ts, docs/SATELLITE_SPEC.md). Shown on the stock's page: the score ranks by
 * these (src/lib/factorScore.ts).
 */
import { monthName } from '../../lib/headline';
import type { DesignMFigures } from '../../lib/shares';
import { Section } from '../../app/ui';
import { shortDate } from './format';
import { Fact } from './stockParts';

const dash = '—';
const MINUS = '−';
const signOf = (n: number) => (n < 0 ? MINUS : '');

/** A ratio as a percent to one place: 0.264 is "26.4%". */
const pct = (ratio: number) => `${signOf(ratio)}${(Math.abs(ratio) * 100).toFixed(1)}%`;
/** Dollars as filed, in millions or billions: 1,320,000,000 is "$1.32B". */
function big(dollars: number): string {
  const abs = Math.abs(dollars);
  const body =
    abs >= 1e9
      ? `$${(abs / 1e9).toFixed(2)}B`
      : `$${Math.round(abs / 1e6).toLocaleString('en-US')}M`;
  return `${signOf(dollars)}${body}`;
}
/** A change, always signed: "+$60M" / "−$10M". */
const change = (dollars: number) => (dollars < 0 ? big(dollars) : `+${big(dollars)}`);
const price = (dollars: number) => `$${dollars.toFixed(2)}`;
/** A plain number to two places, with a true minus sign. */
const plain = (n: number) => `${signOf(n)}${Math.abs(n).toFixed(2)}`;
const longMonth = (month: string) => `${monthName(month)} ${month.slice(0, 4)}`;

/** What residual momentum's window ran to, and whether its last months were estimated. */
function momentumNote(f: DesignMFigures): string {
  if (f.residualMomentum === null || f.momentumMonth === null) return '';
  const to = `36 months to ${longMonth(f.momentumMonth)}`;
  const n = f.momentumEstimatedMonths;
  if (n === 0) return to;
  return `${to}, the last ${n === 1 ? 'month' : `${String(n)} months`} estimated`;
}

function Line({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-ink-2">{term}</dt>
      <dd className="tabular text-right">{children}</dd>
    </div>
  );
}

/** The sum cash profit comes from, line by line, as the filings give it. */
function ProfitLines({ profit }: { profit: NonNullable<DesignMFigures['workings']['profit']> }) {
  const accruals =
    profit.receivablesChange !== undefined ? (
      <>
        <Line term="Change in receivables over the year">{change(profit.receivablesChange)}</Line>
        <Line term="Change in inventory">{change(profit.inventoryChange ?? 0)}</Line>
        <Line term="Change in payables">{change(profit.payablesChange ?? 0)}</Line>
        <Line term="Change in deferred revenue">{change(profit.deferredRevenueChange ?? 0)}</Line>
      </>
    ) : null;
  return (
    <>
      {profit.source === 'operating income' && (
        <>
          <Line term="Operating income, 12 months">{big(profit.operatingIncome ?? 0)}</Line>
          <Line term="R&D, added back">{big(profit.rnd ?? 0)}</Line>
        </>
      )}
      {profit.source === 'revenue, cost and SG&A' && (
        <>
          <Line term="Revenue, 12 months">{big(profit.revenue ?? 0)}</Line>
          <Line term="Cost of revenue">{big(profit.cost ?? 0)}</Line>
          <Line term="Selling, general and administrative">{big(profit.sga ?? 0)}</Line>
        </>
      )}
      {profit.source === 'gross profit' && (
        <Line term="Gross profit, 12 months">{big(profit.grossProfit ?? 0)}</Line>
      )}
      {accruals}
      <Line term="Cash profit">{big(profit.cashProfit)}</Line>
      <Line term={`Total assets on ${shortDate(profit.balanceDate)}`}>{big(profit.assets)}</Line>
    </>
  );
}

export function DesignMSection({ id, figures }: { id: string; figures: DesignMFigures }) {
  const w = figures.workings;
  const profit = w.profit;
  const note = momentumNote(figures);
  return (
    <Section id={id} title="Design M figures">
      <p className="text-small text-ink-2">
        The four figures the score ranks by, at the {shortDate(figures.asOf)} close.
      </p>
      <dl className="flex flex-col gap-1 text-small">
        <Fact term="Cash profitability">
          {figures.cashProfitability === null ? dash : pct(figures.cashProfitability)}
        </Fact>
        <Fact term="Cash value">{figures.cashValue === null ? dash : pct(figures.cashValue)}</Fact>
        <Fact term="Net payout yield">
          {figures.netPayoutYield === null ? dash : pct(figures.netPayoutYield)}
        </Fact>
        <Fact term="Residual momentum">
          {figures.residualMomentum === null ? dash : plain(figures.residualMomentum)}
        </Fact>
      </dl>
      {note && <p className="text-small text-ink-2">Residual momentum: {note}.</p>}
      <details className="text-small">
        <summary className="min-h-11 cursor-pointer content-center font-semibold text-cobalt">
          How these are worked out
        </summary>
        <p className="mb-2 text-ink-2">
          From filings filed at least two business days before the date, as in the test.
        </p>
        <div className="flex flex-col gap-3">
          <div>
            <p className="font-semibold">Cash profitability and cash value</p>
            {profit ? (
              <dl className="flex flex-col gap-1">
                <ProfitLines profit={profit} />
                <Line term="Cash profitability: cash profit ÷ total assets">
                  {figures.cashProfitability === null ? dash : pct(figures.cashProfitability)}
                </Line>
                {w.marketValue !== undefined && (
                  <Line term="Market value: the close × shares outstanding">
                    {big(w.marketValue)}
                  </Line>
                )}
                <Line term="Cash value: cash profit ÷ market value">
                  {figures.cashValue === null ? dash : pct(figures.cashValue)}
                </Line>
              </dl>
            ) : (
              <p className="text-ink-2">
                No balance sheet filed in the last 200 days, or no profit line that can be used.
              </p>
            )}
            {profit?.source === 'gross profit' && (
              <p className="text-ink-2">
                Only a gross profit line could be read, so there is no cash value.
              </p>
            )}
            {profit && profit.source !== 'gross profit' && w.marketValue === undefined && (
              <p className="text-ink-2">No share count was filed, so there is no cash value.</p>
            )}
          </div>
          <div>
            <p className="font-semibold">Net payout yield</p>
            {w.shareChange !== undefined && w.close !== undefined ? (
              <dl className="flex flex-col gap-1">
                <Line term={`Dividends over 12 months, on a ${price(w.close)} close`}>
                  {price(w.dividends12m ?? 0)} a share,{' '}
                  {pct(w.close > 0 ? (w.dividends12m ?? 0) / w.close : 0)}
                </Line>
                <Line term="Change in the share count over the year">
                  {w.shareChange < 0 ? pct(w.shareChange) : `+${pct(w.shareChange)}`}
                </Line>
                <Line term="Net payout yield: dividends less that change">
                  {figures.netPayoutYield === null ? dash : pct(figures.netPayoutYield)}
                </Line>
              </dl>
            ) : (
              <p className="text-ink-2">
                No share count filed under one label both now and a year ago.
              </p>
            )}
            {w.shareCountsSetAside !== undefined && (
              <p className="text-ink-2">
                {w.shareCountsSetAside === 1
                  ? '1 filed share count was'
                  : `${String(w.shareCountsSetAside)} filed share counts were`}{' '}
                set aside as a filing error: more than 500 times off the usual count.
              </p>
            )}
          </div>
          <div>
            <p className="font-semibold">Residual momentum</p>
            {w.momentum && figures.residualMomentum !== null ? (
              <dl className="flex flex-col gap-1">
                <Line term="Return not explained by market factors, summed over 11 months">
                  {pct(w.momentum.sum)}
                </Line>
                <Line term="Its month-to-month spread">{pct(w.momentum.spread)}</Line>
                <Line term="Residual momentum: the sum ÷ the spread">
                  {plain(figures.residualMomentum)}
                </Line>
              </dl>
            ) : (
              <p className="text-ink-2">
                Needs 36 months of prices and the published market factors.
              </p>
            )}
            {figures.momentumEstimatedMonths > 0 && (
              <p className="text-ink-2">
                The market factors for the last{' '}
                {figures.momentumEstimatedMonths === 1
                  ? 'month'
                  : `${String(figures.momentumEstimatedMonths)} months`}{' '}
                weren&apos;t published yet, so those months are estimated from the market&apos;s own
                return. The test had every month.
              </p>
            )}
          </div>
        </div>
      </details>
    </Section>
  );
}
