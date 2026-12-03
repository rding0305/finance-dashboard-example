/** A stock's published numbers as sentences. */
import { peMissingText, type QuoteSummary, type StockTotals } from '../../lib/shares';
import { percent, ratio, shortDate } from './format';

export function returns(r: QuoteSummary['returnBps']): string {
  const part = (bps: number | null, label: string) =>
    bps === null ? null : `${percent(bps)} over ${label}`;
  const parts = [part(r.y1, '1 year'), part(r.y3, '3 years'), part(r.y5, '5 years')].filter(
    (p): p is string => p !== null,
  );
  return parts.length > 0 ? parts.join(', ') : 'Not enough history yet';
}

export function earnings(pe: QuoteSummary['pe']): string {
  const missing = peMissingText(pe);
  if (missing !== null || pe.now === null) return missing ?? 'Not enough filings yet';
  return pe.avg5y === null
    ? `${ratio(pe.now)} now`
    : `${ratio(pe.now)} now, ${ratio(pe.avg5y)} on average over 5 years`;
}

/** How many of a holding's lots are long-term, and which turns next; Roth IRA lots said apart. */
export function longTermSummary(
  t: Pick<StockTotals, 'lots' | 'longTermLots' | 'untaxedLots' | 'next'>,
): string {
  const taxable = t.lots - t.untaxedLots;
  if (taxable === 0) {
    return `${t.lots === 1 ? 'The lot is' : `All ${String(t.lots)} lots are`} in a Roth IRA: a sale isn't taxed, so there is no one-year wait.`;
  }
  const mixed = t.untaxedLots > 0;
  const kind = mixed ? 'taxable lots' : 'lots';
  const longTerm =
    t.longTermLots === 0
      ? `No ${kind} are long-term yet.`
      : `${String(t.longTermLots)} of ${String(taxable)} ${kind} are long-term.`;
  const next = t.next
    ? ` Next: the ${shortDate(t.next.date)} lot, long-term from ${shortDate(t.next.longTermFrom)}.`
    : '';
  const roth = mixed
    ? ` ${String(t.untaxedLots)} more ${t.untaxedLots === 1 ? 'is' : 'are'} in a Roth IRA.`
    : '';
  return `${longTerm}${next}${roth}`;
}
