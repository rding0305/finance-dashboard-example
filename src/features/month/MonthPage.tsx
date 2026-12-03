/**
 * Month: the headline sentence (the app's one bold element), then each budgeted category with a
 * bar, what's left per day and, this month, a mark and a sentence for where an even pace would be
 * by today; then unbudgeted spending and the total. Every number comes from src/lib/budget.ts and
 * headline.ts. In Combined, the saving target and what it leaves sit under the headline
 * (SavingTarget.tsx).
 *
 * From December 2026 the categories come in three groups by budget kind (docs/BUDGET_SPEC.md):
 * flexible lines as above, bills as expected against paid, and set-asides as a running count
 * over the budget year. The headline and the daily allowance come from the flexible lines only.
 */
import { useId, useState } from 'react';
import { Link } from 'react-router';
import {
  budgetByKind,
  budgetSummary,
  carryInto,
  jointBudgetInUse,
  KINDS_FROM,
  monthlyFromYearly,
  rolloverMonths,
  spendingParts,
  yearlyFromMonthly,
  type BillLine,
  type BudgetLine,
  type SetAsideLine,
  withoutMoves,
  type BudgetMove,
} from '../../lib/budget';
import { budgetKindOf, categoryIndex, type BudgetKind } from '../../lib/categories';
import { countsAsSavings, fundFromSavings } from '../../lib/plans';
import { movedToSavings } from '../../lib/savingsFlow';
import type { BudgetOwner } from '../../lib/commonSchemas';
import { todayIn } from '../../lib/dates';
import { evenPaceWords, headline, monthName } from '../../lib/headline';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { api, ApiError } from '../../app/api';
import { viewName } from '../../lib/people';
import { useAppData } from '../../app/dataContext';
import { useScopedData, useView } from '../../app/viewContext';
import { AlertIcon } from '../../app/icons';
import { Button, GroupedList, Problem, Section } from '../../app/ui';
import type { TxnRow } from '../../lib/txnFilter';
import { useTxnEditor } from '../transactions/useTxnEditor';
import { DueSoon } from './DueSoon';
import { SavingTarget } from './SavingTarget';
import { SavingsMoved } from './SavingsMoved';
import { ExpandableLine, type SpendingPart } from './SpendingList';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });

/** Spent against the limit; this month, a mark where an even pace would be by today. */
function Bar({ line, current }: { line: BudgetLine; current: boolean }) {
  // A limit carried down to nothing: any spending fills the bar.
  const pct = (cents: number) =>
    line.limitCents <= 0
      ? cents > 0
        ? '100%'
        : '0%'
      : `${String(Math.min(100, Math.max(0, (cents / line.limitCents) * 100)))}%`;
  return (
    <span className="relative mt-2 block h-2 rounded-full bg-hairline" aria-hidden="true">
      <span
        className={`bar-fill absolute inset-y-0 left-0 block rounded-full ${line.over ? 'bg-mulberry' : 'bg-cobalt'}`}
        style={{ width: pct(line.spentCents) }}
      />
      {current && !line.over && (
        <span
          className="absolute -inset-y-1 block w-0.5 bg-ink"
          style={{ left: pct(line.paceCents) }}
        />
      )}
    </span>
  );
}

/** A budget line's closed view: spent of limit, the bar, and what's left (or over). */
function LineSummary({
  line,
  timing,
  split,
}: {
  line: BudgetLine;
  timing: 'past' | 'current' | 'future';
  /** In Combined: whose limits add up to this one, e.g. "Alex $1,500 and Sam $2,500". */
  split?: string | undefined;
}) {
  const pace = evenPaceWords(line, timing);
  return (
    <>
      <span className="flex items-baseline justify-between gap-4">
        <span className="font-semibold">{line.name}</span>
        <span className="tabular shrink-0">
          {money(line.spentCents)} <span className="text-ink-2">of {money(line.limitCents)}</span>
        </span>
      </span>
      <Bar line={line} current={timing === 'current'} />
      <span
        className={`mt-2 block text-small ${line.over ? 'font-semibold text-mulberry' : 'text-ink-2'}`}
      >
        {line.over ? (
          <span className="inline-flex items-center gap-1">
            <AlertIcon className="size-4" />
            <span className="tabular">{money(-line.leftCents)}</span> over
          </span>
        ) : timing === 'current' && line.perDayCents !== null ? (
          <>
            <span className="tabular">{money(line.perDayCents)}</span> a day left
            {pace && <>, {pace}</>}
          </>
        ) : (
          <>
            <span className="tabular">{money(line.leftCents)}</span> left
            {pace && <>, {pace}</>}
          </>
        )}
      </span>
      {split && <span className="mt-1 block text-small text-ink-2">Limit: {split}</span>}
      {line.carriedCents > 0 && (
        <span className="mt-1 block text-small text-ink-2">
          Includes <span className="tabular">{money(line.carriedCents)}</span> left from earlier
          months
        </span>
      )}
      {line.carriedCents < 0 && (
        <span className="mt-1 block text-small text-ink-2">
          Less <span className="tabular">{money(-line.carriedCents)}</span> overspent in earlier
          months
        </span>
      )}
    </>
  );
}

/** A bills line's closed view: paid against expected, and the difference once the month is over. */
function BillSummary({
  line,
  timing,
  split,
}: {
  line: BillLine;
  timing: 'past' | 'current' | 'future';
  split?: string | undefined;
}) {
  const diff = line.differenceCents;
  return (
    <>
      <span className="flex items-baseline justify-between gap-4">
        <span className="font-semibold">{line.name}</span>
        <span className="tabular shrink-0">
          {timing === 'future' ? (
            <>{money(line.expectedCents)} expected</>
          ) : (
            <>
              {money(line.paidCents)}{' '}
              <span className="text-ink-2">of {money(line.expectedCents)} expected</span>
            </>
          )}
        </span>
      </span>
      {timing !== 'future' && (
        <span className="mt-2 block text-small text-ink-2">
          {timing === 'current' ? (
            'Paid so far. The difference is worked out when the month ends.'
          ) : Math.abs(diff) < 100 ? (
            'As expected'
          ) : (
            <>
              <span className="tabular">{money(Math.abs(diff))}</span> {diff > 0 ? 'more' : 'less'}{' '}
              than expected
            </>
          )}
        </span>
      )}
      {split && <span className="mt-1 block text-small text-ink-2">Expected: {split}</span>}
    </>
  );
}

/** A set-aside's closed view: what's in it now, and the count over the budget year behind that. */
function SetAsideSummary({ line, split }: { line: SetAsideLine; split?: string | undefined }) {
  const behind = line.insideCents < 0;
  return (
    <>
      <span className="flex items-baseline justify-between gap-4">
        <span className="font-semibold">{line.name}</span>
        <span className="tabular shrink-0">
          {behind ? 'Nothing in it now' : <>{money(line.insideCents)} in it now</>}
        </span>
      </span>
      <span className="mt-2 block text-small text-ink-2">
        <span className="tabular">{money(line.addedCents)}</span> set aside so far this budget year,{' '}
        <span className="tabular">{money(line.spentCents)}</span> spent
        {line.months > 1 && line.spentThisMonthCents !== line.spentCents && (
          <>
            {' '}
            (<span className="tabular">{money(line.spentThisMonthCents)}</span> of it this month)
          </>
        )}
      </span>
      {behind && (
        <span className="mt-1 block text-small text-ink">
          <span className="tabular">{money(-line.insideCents)}</span> more than set aside so far
          this year
        </span>
      )}
      <span className="mt-1 block text-small text-ink-2">
        <span className="tabular">{money(line.yearlyCents)}</span> a year,{' '}
        <span className="tabular">{formatCents(line.monthlyCents)}</span> added each month
      </span>
      {split && <span className="mt-1 block text-small text-ink-2">A year: {split}</span>}
    </>
  );
}

const KIND_GROUPS: readonly { kind: BudgetKind; title: string; says: string; label: string }[] = [
  {
    kind: 'flexible',
    title: 'Flexible',
    says: 'A limit for the month.',
    label: 'Monthly limits',
  },
  {
    kind: 'bills',
    title: 'Bills',
    says: 'What you expect them to come to in a month.',
    label: 'Bills expected a month',
  },
  {
    kind: 'setAside',
    title: 'Set-asides',
    says: 'An amount for the year. A twelfth is added each month.',
    label: 'Set-asides a year',
  },
];

/**
 * The month's moves between flexible lines, under the flexible list: what moved, whose it was,
 * and Undo on the ones this view edits, while the month is still running.
 */
function MovedThisMonth({
  month,
  current,
  rows,
}: {
  month: string;
  current: boolean;
  rows: readonly {
    owner: BudgetOwner;
    /** Whose it is, to say so in Combined. */
    who: string;
    move: BudgetMove;
    from: string;
    to: string;
    canUndo: boolean;
  }[];
}) {
  const { reload } = useAppData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function undo(owner: BudgetOwner, key: string) {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/budget-move', {
        body: { month, ...(owner === 'joint' ? {} : { owner }), remove: key },
      });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-semibold">Moved for {monthName(month)}</h4>
      <p className="text-small text-ink-2">
        The limits above include {rows.length === 1 ? 'this move' : 'these moves'}.{' '}
        {current
          ? `${rows.length === 1 ? 'It ends' : 'They end'} with ${monthName(month)}: next month starts from the limits you set.`
          : `${rows.length === 1 ? 'It' : 'They'} ended with ${monthName(month)}.`}
      </p>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => {
          const said = `${money(r.move.cents)} from ${r.from} to ${r.to}`;
          return (
            <li
              key={`${r.owner}-${r.move.key}`}
              className="flex flex-wrap items-center justify-between gap-x-4 rounded-xl bg-surface px-4 py-2"
            >
              <span>
                {r.who && <span className="text-ink-2">{r.who}: </span>}
                {said}
              </span>
              {current && r.canUndo && (
                <Button
                  kind="quiet"
                  className="px-3"
                  aria-label={`Undo the move of ${said}`}
                  disabled={busy}
                  onClick={() => void undo(r.owner, r.move.key)}
                >
                  Undo
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div role="status" aria-live="polite">
        {problem && <Problem>{problem}</Problem>}
      </div>
    </div>
  );
}

function LimitsEditor({
  month,
  owner,
  title,
  limits,
  moved,
  onDone,
}: {
  month: string;
  /** Whose budget this edits. */
  owner: BudgetOwner;
  title: string;
  /** The limits as set, without the month's moves. */
  limits: Readonly<Record<string, number>>;
  /** Whether this owner has moves this month, which stay on top of what's typed here. */
  moved: boolean;
  onDone: () => void;
}) {
  const { data, reload } = useAppData();
  const spending = (data?.categories ?? []).filter((c) => c.kind === 'spending');
  // From December 2026 a set-aside is typed as a yearly amount and kept as a twelfth a month.
  const byKind = month >= KINDS_FROM;
  const yearly = (c: (typeof spending)[number]) => byKind && budgetKindOf(c) === 'setAside';
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      spending.map((c) => {
        const cents = limits[c.key];
        return [c.key, cents ? String((yearly(c) ? yearlyFromMonthly(cents) : cents) / 100) : ''];
      }),
    ),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formId = useId();

  async function save() {
    const out: Record<string, number> = {};
    for (const c of spending) {
      const text = texts[c.key]?.trim() ?? '';
      if (text === '') continue;
      const cents = parseDollarsInput(text);
      if (cents === null) {
        setProblem(`Check the amount for ${c.name}: use a number like 400 or 400.50.`);
        return;
      }
      const kept = yearly(c) ? monthlyFromYearly(cents) : cents;
      if (kept > 0) out[c.key] = kept;
    }
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/budget', {
        body: owner === 'joint' ? { month, limits: out } : { month, owner, limits: out },
      });
      reload();
      onDone();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Section id={`${formId}-h`} title={title}>
      <p className="text-ink-2">
        These apply to {monthName(month)} and later months until you change them. Leave a category
        blank for {byKind ? 'none' : 'no limit'}.
      </p>
      {moved && (
        <p className="text-small text-ink-2">
          These are the limits as you set them. What was moved between lines for {monthName(month)}{' '}
          stays on top of them, and isn&apos;t shown here.
        </p>
      )}
      {(byKind ? KIND_GROUPS : KIND_GROUPS.slice(0, 1)).map((group) => {
        const rows = byKind ? spending.filter((c) => budgetKindOf(c) === group.kind) : spending;
        if (rows.length === 0) return null;
        return (
          <div key={group.kind} className="flex flex-col gap-2">
            {byKind && (
              <>
                <h3 className="font-semibold">{group.title}</h3>
                <p className="text-small text-ink-2">{group.says}</p>
              </>
            )}
            <GroupedList label={group.label}>
              {rows.map((c) => {
                const typed = parseDollarsInput(texts[c.key]?.trim() ?? '');
                return (
                  <li key={c.key} className="flex items-center justify-between gap-4 p-3">
                    <span className="flex min-w-0 flex-col">
                      <label htmlFor={`${formId}-${c.key}`}>
                        {c.name}
                        {yearly(c) && <span className="text-ink-2">, a year</span>}
                      </label>
                      {yearly(c) && typed !== null && typed > 0 && (
                        <span className="tabular text-small text-ink-2">
                          {formatCents(monthlyFromYearly(typed))} a month
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-1">
                      <span aria-hidden="true">$</span>
                      <input
                        id={`${formId}-${c.key}`}
                        inputMode="decimal"
                        className="tabular min-h-11 w-28 rounded-lg border border-ink-2 bg-surface px-3 text-right text-ink"
                        value={texts[c.key] ?? ''}
                        onChange={(e) => {
                          setTexts({ ...texts, [c.key]: e.target.value });
                        }}
                      />
                    </span>
                  </li>
                );
              })}
            </GroupedList>
          </div>
        );
      })}
      {problem && (
        <div role="alert">
          <Problem>{problem}</Problem>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <Button disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save limits'}
        </Button>
        <Button kind="quiet" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </Section>
  );
}

/** The month's spending parts grouped by category, each part pointing at its transaction. */
function partsByCategory(
  rows: readonly TxnRow[],
  month: string,
  categories: ReturnType<typeof categoryIndex>,
): Map<string, SpendingPart[]> {
  const out = new Map<string, SpendingPart[]>();
  const records = rows.map((row) => ({ ...row.data, row }));
  for (const part of spendingParts(records, month, categories)) {
    const list = out.get(part.category) ?? [];
    list.push({
      row: part.txn.row,
      spentCents: part.spentCents,
      split: part.txn.user.split !== undefined,
    });
    out.set(part.category, list);
  }
  return out;
}

/**
 * The Month tab's Budget subtab: the headline sentence, then each category against its limit;
 * every line (and "Unbudgeted spending") opens into the transactions that make it up.
 *
 * One person's view: their own limits against spending on their own accounts. Combined: the
 * three budgets (each person's and the joint one, for shared accounts) added up, against all
 * spending; the joint limits are changed here, each person's in their own view.
 */
export function BudgetView({ month }: { month: string }) {
  const app = useAppData();
  const scoped = useScopedData();
  const { view, people } = useView();
  const editor = useTxnEditor(app.data, app.reload);
  const today = todayIn(new Date());
  const [editing, setEditing] = useState<string | null>(null);

  const person = view !== 'combined';
  const data = person ? scoped.data : app.data;
  const needed = [...rolloverMonths(month), month];
  if (!data || !needed.every((m) => data.months.includes(m))) {
    return <p className="text-ink-2">Loading {monthName(month)}…</p>;
  }
  const owner: BudgetOwner = person ? view : 'joint';
  const byOwner = data.budgetsByOwner[month];
  // Joint limits only count while an account is joint (or before names are set).
  const withJoint = jointBudgetInUse(app.data?.accounts ?? [], people !== null);
  // In Combined with two people: each line says whose amounts make it up (a set-aside's by year).
  const splitOf = (category: string, aYear = false): string | undefined => {
    if (person || !people || !byOwner) return undefined;
    const pieces = [
      [people.p1, byOwner.p1[category]],
      [people.p2, byOwner.p2[category]],
      ...(withJoint ? [['joint', byOwner.joint[category]] as const] : []),
    ].filter((p): p is [string, number] => typeof p[1] === 'number' && p[1] > 0);
    if (pieces.length < 2) return undefined;
    const said = pieces.map(
      ([who, cents]) => `${who} ${money(aYear ? yearlyFromMonthly(cents) : cents)}`,
    );
    return `${said.slice(0, -1).join(', ')} and ${said.at(-1) ?? ''}`;
  };
  const limits = person ? (byOwner?.[view] ?? {}) : (data.budgets[month] ?? {});
  // The joint limits, for the editor in Combined (before names are set, they're all there is).
  const ownLimits = person ? limits : (byOwner?.joint ?? (people ? {} : limits));
  // The month's moves between flexible lines: the limits include them, the editor leaves them out.
  const movesMade = app.data?.budgetMoves[month];
  const ownMoves = movesMade?.[owner] ?? [];
  const name = viewName(view, people);
  const whose = person ? `${name}'s limits` : people ? 'joint limits' : 'limits';

  const cats = categoryIndex(data.categories);
  const txns = data.transactions.map((t) => t.data);
  const limitsFor = (m: string) =>
    person ? (data.budgetsByOwner[m]?.[view] ?? {}) : (data.budgets[m] ?? {});
  // From December 2026: flexible lines, bills and set-asides. Before: every line alike.
  const kinds =
    month >= KINDS_FROM ? budgetByKind({ month, today, txns, limitsFor, categories: cats }) : null;
  const summary =
    kinds?.flexible ??
    budgetSummary({
      month,
      today,
      txns,
      limits,
      categories: cats,
      carry: carryInto(month, txns, limitsFor, cats),
    });
  const parts = partsByCategory(data.transactions, month, cats);
  // This view's moves: one person's own, or in Combined everyone's (the joint ones are undone here).
  const movedRows = (person ? [owner] : (['p1', 'p2', 'joint'] as const)).flatMap((o) =>
    (movesMade?.[o] ?? []).map((move) => ({
      owner: o,
      who: person || !people ? '' : o === 'joint' ? 'Joint' : people[o],
      move,
      from: cats.get(move.from).name,
      to: cats.get(move.to).name,
      canUndo: o === owner,
    })),
  );
  const limited = new Set([
    ...summary.lines.map((l) => l.category),
    ...(kinds?.bills ?? []).map((l) => l.category),
    ...(kinds?.setAsides ?? []).map((l) => l.category),
  ]);
  const nothingSet = limited.size === 0;
  const unbudgeted = [...parts].filter(([key]) => !limited.has(key)).flatMap(([, list]) => list);

  // Savings: this view's savings accounts, and in one person's view the two of you together,
  // against what Plans says everything dated needs a month.
  const all = app.data;
  // In one person's view, shown for the Together line even when their own savings are all joint.
  const savingsShown =
    summary.timing !== 'future' &&
    (data.accounts.some(countsAsSavings) || (person && !!all?.accounts.some(countsAsSavings)));
  const flow = movedToSavings(data.accounts, txns, month);
  const together =
    person && all
      ? movedToSavings(
          all.accounts,
          all.transactions.map((t) => t.data),
          month,
        )
      : null;
  const needCents = all
    ? fundFromSavings(all.plans, all.accounts, today, all.savingsOrders, people !== null)
        .perMonthCents
    : 0;

  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-hero font-semibold text-balance">{headline(summary)}</p>
        <p className="text-lead text-ink-2">
          {summary.totalLimitCents > 0 ? (
            <>
              <span className="tabular">{money(summary.budgetedSpentCents)}</span> spent of{' '}
              <span className="tabular">{money(summary.totalLimitCents)}</span>{' '}
              {kinds ? 'in flexible limits' : 'budgeted'}
            </>
          ) : (
            <>
              <span className="tabular">{money(summary.totalSpentCents)}</span> spent
            </>
          )}
          {person && ` on ${name}'s accounts`}
        </p>
        {!person && people && (
          <p className="text-small text-ink-2">
            {withJoint ? (
              <>
                Combined adds up {people.p1}&apos;s, {people.p2}&apos;s and the joint limits (for
                shared accounts). Each of you changes your own in your own view.
              </>
            ) : (
              <>
                Combined adds up {people.p1}&apos;s and {people.p2}&apos;s limits. Each of you
                changes your own in your own view.
              </>
            )}
          </p>
        )}
      </div>

      {!person && <SavingTarget month={month} />}

      {editing === month ? (
        <LimitsEditor
          month={month}
          owner={owner}
          title={`${person ? `${name}'s limits` : people ? 'Joint limits' : 'Limits'} for ${monthName(month)}`}
          limits={withoutMoves(ownLimits, ownMoves)}
          moved={ownMoves.length > 0}
          onDone={() => {
            setEditing(null);
          }}
        />
      ) : (
        <Section id="budget-heading" title="Budget">
          {nothingSet ? (
            <p>No limits set yet.</p>
          ) : kinds ? (
            <>
              <p className="text-small text-ink-2">
                Tap a category to see the transactions that add up to it.
              </p>
              {summary.lines.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="font-semibold">Flexible</h3>
                  <p className="text-small text-ink-2">
                    A limit for the month. Nothing carries over: what isn&apos;t spent is extra
                    kept.
                    {summary.timing === 'current' &&
                      summary.lines.some((l) => !l.over) &&
                      ' The mark on each bar is where spending would be by today at an even pace.'}
                  </p>
                  <GroupedList label="Flexible spending">
                    {summary.lines.map((line) => (
                      <ExpandableLine
                        key={line.category}
                        name={line.name}
                        parts={parts.get(line.category) ?? []}
                        totalCents={line.spentCents}
                        onOpen={editor.open}
                        summary={
                          <LineSummary
                            line={line}
                            timing={summary.timing}
                            split={splitOf(line.category)}
                          />
                        }
                      />
                    ))}
                    <li className="flex items-baseline justify-between gap-4 p-4">
                      <p className="font-semibold">All flexible lines</p>
                      <p className="tabular">
                        {money(summary.budgetedSpentCents)}{' '}
                        <span className="text-ink-2">of {money(summary.totalLimitCents)}</span>
                      </p>
                    </li>
                  </GroupedList>
                  {movedRows.length > 0 && (
                    <MovedThisMonth
                      month={month}
                      current={summary.timing === 'current'}
                      rows={movedRows}
                    />
                  )}
                </div>
              )}
              {kinds.bills.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="font-semibold">Bills</h3>
                  <p className="text-small text-ink-2">
                    Much the same each month, so there&apos;s no limit to stay under.
                  </p>
                  <GroupedList label="Bills">
                    {kinds.bills.map((line) => (
                      <ExpandableLine
                        key={line.category}
                        name={line.name}
                        parts={parts.get(line.category) ?? []}
                        totalCents={line.paidCents}
                        onOpen={editor.open}
                        summary={
                          <BillSummary
                            line={line}
                            timing={summary.timing}
                            split={splitOf(line.category)}
                          />
                        }
                      />
                    ))}
                  </GroupedList>
                </div>
              )}
              {kinds.setAsides.length > 0 && (
                <div className="flex flex-col gap-2">
                  <h3 className="font-semibold">Set-asides</h3>
                  <p className="text-small text-ink-2">
                    Costs that come in lumps. A twelfth of the yearly amount is added each month and
                    what isn&apos;t spent stays in, until the budget year starts again in November.
                    It&apos;s a running count: the app moves no money.
                  </p>
                  <GroupedList label="Set-asides">
                    {kinds.setAsides.map((line) => (
                      <ExpandableLine
                        key={line.category}
                        name={line.name}
                        parts={parts.get(line.category) ?? []}
                        totalCents={line.spentThisMonthCents}
                        onOpen={editor.open}
                        summary={
                          <SetAsideSummary line={line} split={splitOf(line.category, true)} />
                        }
                      />
                    ))}
                  </GroupedList>
                </div>
              )}
              <GroupedList label="All spending">
                {summary.unbudgetedCents !== 0 && (
                  <ExpandableLine
                    name="Unbudgeted spending"
                    parts={unbudgeted}
                    totalCents={summary.unbudgetedCents}
                    onOpen={editor.open}
                    summary={
                      <span className="flex items-baseline justify-between gap-4">
                        <span className="font-semibold">Unbudgeted spending</span>
                        <span className="tabular">{money(summary.unbudgetedCents)}</span>
                      </span>
                    }
                  />
                )}
                <li className="flex items-baseline justify-between gap-4 p-4">
                  <p className="font-semibold">Total spent</p>
                  <p className="tabular">{money(summary.totalSpentCents)}</p>
                </li>
              </GroupedList>
            </>
          ) : (
            <>
              <p className="text-small text-ink-2">
                {summary.timing === 'current' &&
                  summary.lines.some((l) => !l.over) &&
                  'The mark on each bar is where spending would be by today at an even pace. '}
                Tap a category to see the transactions that add up to it.
              </p>
              <GroupedList label="Spending by category">
                {summary.lines.map((line) => (
                  <ExpandableLine
                    key={line.category}
                    name={line.name}
                    parts={parts.get(line.category) ?? []}
                    totalCents={line.spentCents}
                    onOpen={editor.open}
                    summary={
                      <LineSummary
                        line={line}
                        timing={summary.timing}
                        split={splitOf(line.category)}
                      />
                    }
                  />
                ))}
                {summary.unbudgetedCents !== 0 && (
                  <ExpandableLine
                    name="Unbudgeted spending"
                    parts={unbudgeted}
                    totalCents={summary.unbudgetedCents}
                    onOpen={editor.open}
                    summary={
                      <span className="flex items-baseline justify-between gap-4">
                        <span className="font-semibold">Unbudgeted spending</span>
                        <span className="tabular">{money(summary.unbudgetedCents)}</span>
                      </span>
                    }
                  />
                )}
                <li className="flex items-baseline justify-between gap-4 p-4">
                  <p className="font-semibold">Total</p>
                  <p className="tabular">
                    {money(summary.totalSpentCents)}{' '}
                    <span className="text-ink-2">of {money(summary.totalLimitCents)}</span>
                  </p>
                </li>
              </GroupedList>
            </>
          )}
          {(person || !people || withJoint) && (
            <Button
              kind="quiet"
              className="self-start"
              onClick={() => {
                setEditing(month);
              }}
            >
              {Object.keys(ownLimits).length === 0 ? `Set ${whose}` : `Change ${whose}`}
            </Button>
          )}
          <Link
            to={`/summary/${month}`}
            className="min-h-11 self-start content-center font-semibold text-cobalt"
          >
            Monthly summary to print
          </Link>
        </Section>
      )}
      {summary.timing === 'current' && (
        <DueSoon accounts={data.accounts} today={today} people={person ? null : people} />
      )}
      {savingsShown && (
        <SavingsMoved
          month={month}
          current={summary.timing === 'current'}
          flow={flow}
          together={together}
          needCents={needCents}
          name={person ? name : null}
        />
      )}
      {editor.sheet}
    </>
  );
}
