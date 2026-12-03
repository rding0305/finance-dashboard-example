/**
 * What if: tick lots and pick where the money would go, and see the arithmetic at the last close:
 * what they'd bring, the gain realized (long-term and short-term apart) and how your shares would
 * be split before and after. Nothing is saved or sent.
 */
import { useId, useState } from 'react';
import { formatShares, sharesLeft, whatIf, type LotRecord } from '../../lib/shares';
import { GroupedList, Section } from '../../app/ui';
import { exact, percent, shortDate, signed } from './format';

export function WhatIf({
  lots,
  tickers,
  priceOf,
  today,
}: {
  /** Lots in this view with shares left. */
  lots: readonly { id: string; data: LotRecord }[];
  /** Stocks the money could go to: held or watched. */
  tickers: readonly string[];
  priceOf: (ticker: string) => number | null;
  today: string;
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [into, setInto] = useState('');
  const id = useId();
  const held = lots.filter((l) => sharesLeft(l.data) > 0);
  if (held.length === 0) return null;

  const sell = held.filter((l) => picked.has(l.id)).map((l) => ({ lot: l.data }));
  const result = whatIf({
    sell,
    held: held.map((l) => l.data),
    into: into || null,
    priceOf,
    today,
  });
  const afterOf = new Map(result.after.map((a) => [a.ticker, a.bps]));
  const beforeOf = new Map(result.before.map((b) => [b.ticker, b.bps]));
  const names = [...new Set([...beforeOf.keys(), ...afterOf.keys()])];

  return (
    <Section id="whatif-heading" title="What if">
      <p className="text-ink-2">
        Tick lots to see what selling them would bring at the last close, the gain you'd realize,
        and how your shares would be split afterwards. Nothing is saved.
      </p>
      <fieldset className="flex flex-col gap-1 rounded-xl bg-surface p-4">
        <legend className="sr-only">Lots to sell</legend>
        {held.map((l) => (
          <label key={l.id} className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5 accent-cobalt"
              checked={picked.has(l.id)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(l.id);
                else next.delete(l.id);
                setPicked(next);
              }}
            />
            <span>
              {l.data.ticker}, {shortDate(l.data.date)}: {formatShares(sharesLeft(l.data))} shares
            </span>
          </label>
        ))}
      </fieldset>
      <label htmlFor={`${id}-into`} className="flex flex-col gap-1 font-semibold">
        Put the money in
        <select
          id={`${id}-into`}
          className="min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 font-normal text-ink"
          value={into}
          onChange={(e) => {
            setInto(e.target.value);
          }}
        >
          <option value="">Cash (nothing bought)</option>
          {tickers.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
      {sell.length > 0 && (
        <div className="flex flex-col gap-3" aria-live="polite">
          <p>
            Selling {sell.length === 1 ? 'that lot' : `those ${String(sell.length)} lots`} would
            bring <span className="tabular">{exact(result.proceedsCents)}</span>. Gain realized:{' '}
            <span className="tabular">{signed(result.gainLongCents)}</span> long-term and{' '}
            <span className="tabular">{signed(result.gainShortCents)}</span> short-term.
            {result.gainUntaxedCents !== 0 && (
              <>
                {' '}
                Another <span className="tabular">{signed(result.gainUntaxedCents)}</span> is in a
                Roth IRA and isn't taxed.
              </>
            )}
          </p>
          {result.unpriced.length > 0 && (
            <p className="text-small text-ink-2">
              No price yet for {result.unpriced.join(', ')}, so it's left out.
            </p>
          )}
          <GroupedList label="Your shares before and after">
            {names.map((t) => (
              <li key={t} className="flex items-baseline justify-between gap-4 p-4">
                <span>{t}</span>
                <span className="tabular">
                  {percent(beforeOf.get(t) ?? 0, false)} now, {percent(afterOf.get(t) ?? 0, false)}{' '}
                  after
                </span>
              </li>
            ))}
          </GroupedList>
        </div>
      )}
    </Section>
  );
}
