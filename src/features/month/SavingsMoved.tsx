/**
 * Month's Savings section: what was set aside in the month (money into the savings accounts less
 * money out, interest apart: savingsFlow.ts) against what Plans says the dated goals and 0% offers
 * need a month. In one person's view, their own savings accounts, then the two of you together.
 */
import { AlertIcon } from '../../app/icons';
import { GroupedList, Section } from '../../app/ui';
import { monthName } from '../../lib/headline';
import { formatCents } from '../../lib/money';
import type { SavingsFlow } from '../../lib/savingsFlow';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });

function Bar({ cents, of }: { cents: number; of: number }) {
  const pct = of <= 0 ? 0 : Math.min(100, Math.max(0, (cents / of) * 100));
  return (
    <span className="relative mt-2 block h-2 rounded-full bg-hairline" aria-hidden="true">
      <span
        className="bar-fill absolute inset-y-0 left-0 block rounded-full bg-pine"
        style={{ width: `${String(pct)}%` }}
      />
    </span>
  );
}

/** Where the month stands against the need: still to go, covered, or short. */
function Standing({
  netCents,
  needCents,
  current,
}: {
  netCents: number;
  needCents: number;
  current: boolean;
}) {
  const gap = needCents - netCents;
  if (gap <= 0) {
    return (
      <span className="mt-2 block text-small text-pine">
        {current
          ? 'That covers what your plans need this month.'
          : 'That covered what your plans needed.'}
      </span>
    );
  }
  return current ? (
    <span className="mt-2 block text-small text-ink-2">
      <span className="tabular">{money(gap)}</span> to go this month.
    </span>
  ) : (
    <span className="mt-2 inline-flex items-center gap-1 text-small font-semibold text-mulberry">
      <AlertIcon className="size-4" />
      <span>
        <span className="tabular">{money(gap)}</span> short of what your plans need a month now.
      </span>
    </span>
  );
}

export function SavingsMoved({
  month,
  current,
  flow,
  together,
  needCents,
  name,
}: {
  month: string;
  current: boolean;
  /** This view's savings accounts. */
  flow: SavingsFlow;
  /** In one person's view: both of you, against the household's need. */
  together: SavingsFlow | null;
  /** What Plans says everything dated needs a month (0: nothing dated). */
  needCents: number;
  /** One person's name in their view; null in Combined. */
  name: string | null;
}) {
  const label = name ? `Moved to ${name}'s savings` : 'Moved to savings';
  const against = name ? 0 : needCents;
  const moves =
    flow.inCents === 0 && flow.outCents === 0
      ? `Nothing went in or out${current ? ' yet' : ''}.`
      : `${money(flow.inCents)} went in and ${money(flow.outCents)} came out.`;
  return (
    <Section id="savings-heading" title="Savings">
      <p className="text-small text-ink-2">
        Money moved into the accounts Plans counts as savings, less what came out, in{' '}
        {monthName(month)}. Moves between two savings accounts cancel out.
      </p>
      <GroupedList label="Savings this month">
        <li className="p-4">
          <span className="flex items-baseline justify-between gap-4">
            <span className="font-semibold">{label}</span>
            <span className="tabular shrink-0">
              {money(flow.netCents)}
              {against > 0 && <span className="text-ink-2"> of {money(against)}</span>}
            </span>
          </span>
          {against > 0 && <Bar cents={flow.netCents} of={against} />}
          <span className="mt-2 block text-small text-ink-2">
            {moves}
            {flow.interestCents > 0 && ` Interest added ${money(flow.interestCents)} on top.`}
          </span>
          {against > 0 && (
            <Standing netCents={flow.netCents} needCents={against} current={current} />
          )}
        </li>
        {together && (
          <li className="p-4">
            <span className="flex items-baseline justify-between gap-4">
              <span className="font-semibold">Together</span>
              <span className="tabular shrink-0">
                {money(together.netCents)}
                {needCents > 0 && <span className="text-ink-2"> of {money(needCents)}</span>}
              </span>
            </span>
            {needCents > 0 && (
              <>
                <Bar cents={together.netCents} of={needCents} />
                <Standing netCents={together.netCents} needCents={needCents} current={current} />
              </>
            )}
          </li>
        )}
      </GroupedList>
    </Section>
  );
}
