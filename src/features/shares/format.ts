/** Small formatting helpers for Shares: signed money and percentages, in plain ink. */
import type { Signal } from '../../lib/factorScore';
import { formatCents } from '../../lib/money';

export const exact = (cents: number) => formatCents(cents);
export const money = (cents: number) => formatCents(cents, { wholeDollars: true });
/** "+$19.82" / "−$48.16" / "$0.00". */
export const signed = (cents: number) => formatCents(cents, { sign: 'always' });

/** Hundredths of a percent as "+12.3%" (signed) or "12.3%". */
export function percent(bps: number, withSign = true): string {
  const value = (Math.abs(bps) / 100).toFixed(1);
  if (bps === 0 || !withSign) return `${bps < 0 ? '−' : ''}${value}%`;
  return `${bps < 0 ? '−' : '+'}${value}%`;
}

/** A price-to-earnings figure stored in hundredths: 2450 is "24.5". */
export const ratio = (hundredths: number) => (hundredths / 100).toFixed(1);

const SHORT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
/** "Mar 31, 2026". */
export const shortDate = (date: string) => SHORT.format(new Date(`${date}T12:00:00Z`));

/** A design M figure as it's shown: a percent, or residual momentum as a plain number. */
export function signalText(signal: Signal, value: number | null): string {
  if (value === null) return '—';
  if (signal === 'residualMomentum') return value.toFixed(2).replace('-', '−');
  return `${value < 0 ? '−' : ''}${(Math.abs(value) * 100).toFixed(1)}%`;
}
