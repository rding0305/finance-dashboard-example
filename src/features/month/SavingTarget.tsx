/**
 * Month's "Saving target" section, in Combined (docs/BUDGET_SPEC.md sections 2, 4 and 5): what the
 * household means to keep each month, the sum that leaves the flexible total, and the two checks
 * (the month, and the budget year so far). Every number comes from src/lib/savingPlan.ts.
 *
 * Regular take-home is read from the last 13 months, the same months a report's facts read, so the
 * two agree.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { AlertIcon } from '../../app/icons';
import { Button, GroupedList, Problem, Section } from '../../app/ui';
import { categoryIndex, type BudgetKind } from '../../lib/categories';
import { addMonths, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { monthsBetween } from '../../lib/periods';
import { longMonth } from '../../lib/plans';
import {
  finishedTargetMonths,
  flexiblePlan,
  limitsByKind,
  monthKept,
  regularTakeHome,
  requiredLoanPayments,
  SAVING_TARGET_FROM,
  yearKept,
  type MonthKept,
} from '../../lib/savingPlan';

/** To the cent, so the sum can be checked by hand; whole dollars lose the ".00". */
const amount = (cents: number) => formatCents(cents, { wholeDollars: cents % 100 === 0 });

function TargetEditor({ cents, onDone }: { cents: number | null; onDone: () => void }) {
  const { reload } = useAppData();
  const [text, setText] = useState(cents === null ? '' : String(cents / 100));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function save(value: number | null) {
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/settings', { body: { savingTargetCents: value } });
      reload();
      onDone();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  function submit() {
    const value = parseDollarsInput(text.trim());
    if (value === null || value < 100) {
      setProblem('Use a number like 3000.');
      return;
    }
    void save(value);
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div>
        <label htmlFor={id} className="font-semibold">
          Keep each month
        </label>
        <span className="mt-1 flex items-center gap-1">
          <span aria-hidden="true">$</span>
          <input
            id={id}
            inputMode="decimal"
            className="tabular min-h-11 w-36 rounded-lg border border-ink-2 bg-surface px-3 text-right text-ink"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
          />
        </span>
      </div>
      <p className="text-small text-ink-2">
        One figure for the household: income, less all spending, less required loan payments. Money
        moved to savings, a goal or shares still counts as kept.
      </p>
      {problem && (
        <div role="alert">
          <Problem>{problem}</Problem>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save target'}
        </Button>
        <Button kind="quiet" onClick={onDone}>
          Cancel
        </Button>
        {cents !== null && (
          <Button kind="subtle" disabled={saving} onClick={() => void save(null)}>
            Remove the target
          </Button>
        )}
      </div>
    </form>
  );
}

/** One line of the sum: what it is, where it comes from, and the amount taken off or left. */
function SumRow({
  label,
  note,
  cents,
  total = false,
}: {
  label: string;
  note?: string | undefined;
  /** Signed as it enters the sum: what's taken off is negative. */
  cents: number;
  total?: boolean;
}) {
  return (
    <li className="flex items-baseline justify-between gap-4 p-4">
      <span>
        <span className={total ? 'font-semibold' : undefined}>{label}</span>
        {note && <span className="block text-small text-ink-2">{note}</span>}
      </span>
      <span className={`tabular shrink-0 ${total ? 'font-semibold' : ''}`}>{amount(cents)}</span>
    </li>
  );
}

/** "$120 above" in plain ink, or "$120 short" marked the way an overspent line is. */
function Standing({ aboveCents }: { aboveCents: number }) {
  if (aboveCents >= 0) {
    return (
      <>
        <span className="tabular">{amount(aboveCents)}</span> above
      </>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-mulberry">
      <AlertIcon className="size-4" />
      <span>
        <span className="tabular">{amount(-aboveCents)}</span> short
      </span>
    </span>
  );
}

function MonthCheck({ check, finished }: { check: MonthKept; finished: boolean }) {
  const { spentCents: spent } = check;
  if (!finished) {
    return (
      <p>
        So far in {monthName(check.month)}: {amount(check.incomeCents)} in, {amount(spent.bills)} on
        bills and {amount(spent.flexible)} on flexible spending. The month is checked when it ends.
      </p>
    );
  }
  return (
    <p>
      In {monthName(check.month)}, {amount(check.incomeCents)} came in. Bills ({amount(spent.bills)}
      ), flexible spending ({amount(spent.flexible)}) and loan payments ({amount(check.loanCents)})
      left {amount(check.leftCents)}. The target and set-asides needed {amount(check.neededCents)}:{' '}
      <Standing aboveCents={check.aboveCents} />.
      {spent.setAside !== 0 && (
        <> Set-aside spending of {amount(spent.setAside)} is left out of this check.</>
      )}
    </p>
  );
}

export function SavingTarget({ month }: { month: string }) {
  const { data, ensureMonths } = useAppData();
  const [editing, setEditing] = useState(false);
  const today = todayIn(new Date());
  const target = data?.savingTargetCents ?? null;
  const counts = month >= SAVING_TARGET_FROM;
  const months = useMemo(() => monthsBetween(addMonths(month, -12), month), [month]);
  const wanted = target !== null && counts;

  useEffect(() => {
    if (wanted) ensureMonths(months);
  }, [wanted, months, ensureMonths]);

  if (!data) return null;

  const change = (
    <Button
      kind="quiet"
      className="self-start"
      onClick={() => {
        setEditing(true);
      }}
    >
      {target === null ? 'Set a saving target' : 'Change the target'}
    </Button>
  );
  const section = (children: ReactNode) => (
    <Section id="saving-target-heading" title="Saving target">
      {children}
    </Section>
  );

  if (editing) {
    return section(
      <TargetEditor
        cents={target}
        onDone={() => {
          setEditing(false);
        }}
      />,
    );
  }
  if (target === null) {
    return section(
      <>
        <p className="text-ink-2">
          Set what you mean to keep each month, and this works out what that leaves for flexible
          spending.
        </p>
        {change}
      </>,
    );
  }
  if (!counts) {
    return section(
      <>
        <p>
          You mean to keep <span className="tabular">{amount(target)}</span> a month. It counts from{' '}
          {longMonth(SAVING_TARGET_FROM)}.
        </p>
        {change}
      </>,
    );
  }
  if (!months.every((m) => data.months.includes(m))) {
    return section(<p className="text-ink-2">Loading the last year of pay…</p>);
  }

  const cats = categoryIndex(data.categories);
  const txns = data.transactions.map((t) => t.data);
  const pay = regularTakeHome(txns, month, today, cats);
  const loans = requiredLoanPayments(data.accounts);
  const limits = data.budgets[month] ?? {};
  const plan = flexiblePlan({
    takeHomeCents: pay.cents,
    targetCents: target,
    loanCents: loans.cents,
    limits,
    categories: cats,
  });
  const kept = (m: string) =>
    monthKept({
      month: m,
      txns,
      categories: cats,
      loanCents: loans.cents,
      targetCents: target,
      setAsideCents: limitsByKind(data.budgets[m] ?? {}, cats).setAside,
    });
  const thisMonth = monthOf(today);
  const finished = finishedTargetMonths(month, thisMonth);
  const year = yearKept(finished.map(kept), target);

  /** The categories of one kind that have an amount set this month, by name. */
  const named = (kind: BudgetKind, none: string) => {
    const names = Object.entries(limits)
      .filter(([key, cents]) => cents > 0 && cats.isSpending(key) && cats.budgetKind(key) === kind)
      .map(([key]) => cats.get(key).name)
      .sort((a, b) => a.localeCompare(b));
    return names.length > 0 ? names.join(', ') : none;
  };

  return section(
    <>
      {pay.cents === 0 ? (
        <p>
          No regular pay was found in the last 13 months, so what&apos;s left for flexible spending
          can&apos;t be worked out yet.
        </p>
      ) : (
        <>
          <p>
            {plan.flexibleTotalCents >= 0 ? (
              <>
                Keeping <span className="tabular">{amount(target)}</span> a month leaves{' '}
                <span className="tabular">{amount(plan.flexibleTotalCents)}</span> for flexible
                spending.
              </>
            ) : (
              <>
                Keeping <span className="tabular">{amount(target)}</span> a month doesn&apos;t fit:
                the target, loan payments, bills and set-asides come to{' '}
                <span className="tabular">{amount(-plan.flexibleTotalCents)}</span> more than
                regular take-home.
              </>
            )}{' '}
            {plan.flexibleLimitsCents === 0 ? (
              'No flexible category has a limit yet.'
            ) : plan.unassignedCents === 0 ? (
              'Your flexible limits add up to exactly that.'
            ) : (
              <>
                Your flexible limits add up to{' '}
                <span className="tabular">{amount(plan.flexibleLimitsCents)}</span>:{' '}
                {plan.unassignedCents > 0 ? (
                  <>
                    <span className="tabular">{amount(plan.unassignedCents)}</span> isn&apos;t given
                    to any line.
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1 font-semibold text-mulberry">
                    <AlertIcon className="size-4" />
                    <span>
                      <span className="tabular">{amount(-plan.unassignedCents)}</span> above what
                      the target allows.
                    </span>
                  </span>
                )}
              </>
            )}
          </p>
          <GroupedList label="How the flexible total is worked out">
            <SumRow
              label="Regular take-home"
              note={pay.paychecks
                .map((p) => `${p.payer} (${p.cadence.label.toLowerCase()})`)
                .join(', ')}
              cents={plan.takeHomeCents}
            />
            <SumRow label="Saving target" cents={-plan.targetCents} />
            <SumRow
              label="Required loan payments"
              note={
                loans.loans === 0
                  ? 'No payment is typed on a loan'
                  : `Typed on ${String(loans.loans)} ${loans.loans === 1 ? 'loan' : 'loans'}, on Accounts`
              }
              cents={-plan.loanCents}
            />
            <SumRow
              label="Bills expected"
              note={named('bills', 'No bills category has an amount set')}
              cents={-plan.billsCents}
            />
            <SumRow
              label="Set-asides"
              note={named('setAside', 'No set-aside category has an amount set')}
              cents={-plan.setAsideCents}
            />
            <SumRow label="Flexible total" cents={plan.flexibleTotalCents} total />
          </GroupedList>
        </>
      )}
      <MonthCheck check={kept(month)} finished={month < thisMonth} />
      {year.months.length === 0 ? (
        <p className="text-small text-ink-2">
          The count for the budget year starts once its first month has ended.
        </p>
      ) : (
        <p>
          Budget year so far (
          {year.months.length === 1
            ? monthName(year.months[0] ?? month)
            : `${monthName(year.months[0] ?? month)} to ${monthName(year.months.at(-1) ?? month)}`}
          ): kept <span className="tabular">{amount(year.keptCents)}</span> against{' '}
          <span className="tabular">{amount(year.targetCents)}</span>,{' '}
          <Standing aboveCents={year.aboveCents} />.
        </p>
      )}
      {change}
    </>,
  );
}
