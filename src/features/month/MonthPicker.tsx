/**
 * The month grid on the Month screen: the last 24 months by year, four to a row. The open month
 * is filled Cobalt (and pressed for screen readers). Opening it moves focus to the open month;
 * Escape or picking one closes it and returns focus to the button that opened it.
 */
import { useEffect, useRef } from 'react';
import { monthName } from '../../lib/headline';
import { pickableMonths } from '../../lib/periods';

export function MonthPicker({
  id,
  thisMonth,
  current,
  onPick,
  onClose,
}: {
  id: string;
  thisMonth: string;
  current: string;
  onPick: (month: string) => void;
  onClose: () => void;
}) {
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    currentRef.current?.focus();
  }, []);

  const byYear = new Map<string, string[]>();
  for (const m of pickableMonths(thisMonth)) {
    const year = m.slice(0, 4);
    byYear.set(year, [...(byYear.get(year) ?? []), m]);
  }

  return (
    <div
      id={id}
      role="group"
      aria-label="Pick a month"
      className="flex flex-col gap-4 rounded-xl bg-surface p-4"
    >
      {[...byYear].reverse().map(([year, months]) => (
        <div key={year} className="flex flex-col gap-2">
          <p className="font-semibold">{year}</p>
          <div className="grid grid-cols-4 gap-2">
            {months.map((m) => (
              <button
                key={m}
                ref={m === current ? currentRef : undefined}
                type="button"
                aria-pressed={m === current}
                aria-label={`${monthName(m)} ${year}`}
                className={[
                  'min-h-11 rounded-lg text-small',
                  m === current ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
                ].join(' ')}
                onClick={() => {
                  onPick(m);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    onClose();
                  }
                }}
              >
                {monthName(m).slice(0, 3)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
