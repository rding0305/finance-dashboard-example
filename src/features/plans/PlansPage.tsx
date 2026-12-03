/**
 * Plans: goals to save for, 0% APR promotions to clear in time, income on the way and big costs
 * that don't come every month. Savings aren't earmarked per goal: each person's savings fill
 * their own ranked list (their goals and cards, and the joint goals) from the top, and joint
 * accounts fill the joint list; a person's view shows their list, Combined the joint one and a
 * summary of each person's (an emergency fund first, then deadlines, until moved). The page opens
 * with what that leaves to save each month. A 0% promotion's balance is its card's. Warns about
 * any 0% rate ending within 60 days, and about a dated item left short by later ones ranked
 * above it. Paychecks found in the deposits (listed in Insights) give a regular take-home per
 * month, the steady number to plan from (a month with a third paycheck isn't a raise). Plans are the
 * household's: every view shows all of them, each marked with whose it is. Done and cancelled ones
 * fold away.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { categoryIndex, type CategoryIndex } from '../../lib/categories';
import type { People } from '../../lib/commonSchemas';
import type { AccountRow } from '../../lib/dataSchemas';
import { addMonths, monthOf, todayIn } from '../../lib/dates';
import { formatCents } from '../../lib/money';
import { HouseholdNotes } from './HouseholdNotes';
import { findPaychecks, takeHomePerMonth } from '../../lib/paychecks';
import { monthsBetween, periodTotals } from '../../lib/periods';
import {
  CADENCES,
  canHoldSavings,
  countsAsSavings,
  expectedCosts,
  expectedIncome,
  fundFromSavings,
  GOAL_KINDS,
  longDate,
  longMonth,
  promoBalance,
  poolOf,
  promoPayoff,
  type Cost,
  type Funded,
  type Goal,
  type Income,
  type PlanRecord,
  type Pool,
  type PoolPlan,
  type Promo,
} from '../../lib/plans';
import { scopeData } from '../../lib/people';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { AlertIcon } from '../../app/icons';
import { useView } from '../../app/viewContext';
import { Button, GroupedList, Page, Problem, Section } from '../../app/ui';
import { PlanForm, type PlanType } from './PlanForm';

const money = (cents: number) => formatCents(cents, { wholeDollars: true });
const exact = (cents: number) => formatCents(cents);

interface Item<T extends PlanRecord = PlanRecord> {
  id: string;
  data: T;
}

function whose(owner: PlanRecord['owner'], people: People | null): string | null {
  if (owner === 'joint') return 'Joint';
  return owner && people ? people[owner] : null;
}

const accountName = (a: AccountRow) =>
  `${a.plaid.name}${a.plaid.mask ? ` ending ${a.plaid.mask}` : ''}`;

/** "a", "a and b", "a, b and c". */
function listOf(parts: string[]): string {
  return parts.length <= 1
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1] ?? ''}`;
}

function Meta({ parts }: { parts: (string | null | false)[] }) {
  const text = parts.filter(Boolean).join('. ');
  return text ? <p className="text-small text-ink-2">{text}.</p> : null;
}

function CardHeader({ name, rank, onEdit }: { name: string; rank?: number; onEdit: () => void }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <p className="font-semibold">
        {rank !== undefined && <span className="tabular mr-2 text-ink-2">{rank}</span>}
        {name}
      </p>
      <Button kind="subtle" aria-label={`Edit ${name}`} onClick={onEdit}>
        Edit
      </Button>
    </div>
  );
}

/**
 * How much of a need savings cover. With `mine` (a joint goal in a person's view), their part is
 * solid and the rest of what's covered is a lighter tint, so the bar never passes off the other
 * person's savings as theirs.
 */
function CoveredBar({
  covered,
  need,
  mine,
}: {
  covered: number;
  need: number;
  mine?: number | undefined;
}) {
  const pct = (c: number) => (need > 0 ? Math.min(1, c / need) : 1) * 100;
  const share = pct(covered);
  const own = mine === undefined ? share : Math.min(share, pct(mine));
  const label =
    mine === undefined
      ? `${String(Math.round(share))}% covered by savings`
      : `${String(Math.round(share))}% covered by savings, ${String(Math.round(own))}% by yours`;
  return (
    <div
      className="flex h-2 overflow-hidden rounded-full bg-hairline"
      role="img"
      aria-label={label}
    >
      <div className="h-2 bg-cobalt" style={{ width: `${String(own)}%` }} />
      {share > own && (
        <div className="h-2 bg-cobalt/35" style={{ width: `${String(share - own)}%` }} />
      )}
    </div>
  );
}

/** A dated item left short while later (or undated) ones ranked above it take the savings. */
function RankedBelow({ funded, pool }: { funded: Funded | undefined; pool: Pool }) {
  const them = funded?.laterAhead[pool] ?? [];
  if (!funded?.by || them.length === 0) return null;
  const when =
    funded.type === 'promo'
      ? `when its 0% ends on ${longDate(funded.by)}`
      : `by ${longMonth(funded.by.slice(0, 7))}`;
  return (
    <Problem>
      {money(funded.shortCents)} short {when}, because {listOf(them)}{' '}
      {them.length === 1 ? 'is' : 'are'} ranked above it. Move it up to cover it first.
    </Problem>
  );
}

/** Where a joint goal's savings come from, when savings are split by whose they are. */
function Sources({ funded, people }: { funded: Funded | undefined; people: People | null }) {
  if (!funded || !people || funded.owner !== 'joint' || funded.coveredCents === 0) return null;
  const parts = [
    funded.byPool.joint > 0 && `${money(funded.byPool.joint)} from joint savings`,
    funded.byPool.p1 > 0 && `${money(funded.byPool.p1)} from ${people.p1}'s`,
    funded.byPool.p2 > 0 && `${money(funded.byPool.p2)} from ${people.p2}'s`,
  ].filter((x): x is string => Boolean(x));
  return <p className="text-small text-ink-2">{listOf(parts)}.</p>;
}

/** Move up and Move down for one item of the ranking. */
function MoveButtons({
  id,
  name,
  first,
  last,
  busy,
  onMove,
}: {
  id: string;
  name: string;
  first: boolean;
  last: boolean;
  busy: boolean;
  onMove: (by: -1 | 1) => void;
}) {
  if (first && last) return null;
  return (
    <div className="flex flex-wrap gap-x-2">
      <Button
        kind="quiet"
        data-move={`${id}:up`}
        disabled={busy || first}
        aria-label={`Move up: ${name}`}
        onClick={() => {
          onMove(-1);
        }}
      >
        Move up
      </Button>
      <Button
        kind="quiet"
        data-move={`${id}:down`}
        disabled={busy || last}
        aria-label={`Move down: ${name}`}
        onClick={() => {
          onMove(1);
        }}
      >
        Move down
      </Button>
    </div>
  );
}

function GoalCard({
  item,
  rank,
  pool,
  funded,
  people,
  moves,
  onEdit,
}: {
  item: Item<Goal>;
  rank: number;
  pool: Pool;
  funded: Funded | undefined;
  people: People | null;
  moves: ReactNode;
  onEdit: () => void;
}) {
  const g = item.data;
  const covered = funded?.coveredCents ?? 0;
  const short = funded?.shortCents ?? g.targetCents;
  // A joint goal's monthly need is for both of you, not one list.
  const save = people && funded?.owner === 'joint' ? 'Together, save' : 'Save';
  // In a person's view a joint goal leads with their own part, then who else covers the rest.
  const shared = people && pool !== 'joint' && funded?.owner === 'joint' ? funded : null;
  const mine = shared ? shared.byPool[pool] : 0;
  const other = pool === 'p1' ? 'p2' : 'p1';
  const others =
    shared && people
      ? [
          shared.byPool[other] > 0 && `${people[other]}'s ${money(shared.byPool[other])}`,
          shared.byPool.joint > 0 && `${money(shared.byPool.joint)} of joint savings`,
        ].filter((x): x is string => Boolean(x))
      : [];
  return (
    <li className="flex flex-col gap-2 p-4">
      <CardHeader name={g.name} rank={rank} onEdit={onEdit} />
      <Meta
        parts={[
          // The kind adds nothing when the name already says it ("Wedding").
          GOAL_KINDS[g.kind].toLowerCase() !== g.name.trim().toLowerCase() && GOAL_KINDS[g.kind],
          whose(g.owner, people),
          g.targetMonth
            ? `By ${longMonth(g.targetMonth)}`
            : g.aim
              ? `Aim: ${g.aim}`
              : 'No date yet',
        ]}
      />
      <CoveredBar covered={covered} need={g.targetCents} mine={shared ? mine : undefined} />
      {shared && others.length > 0 ? (
        <p>
          {mine > 0 ? (
            <>
              Your savings put <span className="tabular">{money(mine)}</span> toward it.{' '}
            </>
          ) : (
            'None of your savings go to it yet. '
          )}
          With {listOf(others)},{' '}
          {short === 0 ? (
            <>
              all <span className="tabular">{money(g.targetCents)}</span> is covered.
            </>
          ) : (
            <>
              <span className="tabular">{money(covered)}</span> of{' '}
              <span className="tabular">{money(g.targetCents)}</span> is covered.{' '}
              {shared.perMonthCents !== null && g.targetMonth
                ? `${save} ${money(shared.perMonthCents)} a month to cover the rest by ${longMonth(g.targetMonth)}.`
                : ''}
            </>
          )}
        </p>
      ) : (
        <p>
          {short === 0 ? (
            <>
              Your savings cover all <span className="tabular">{money(g.targetCents)}</span>.
            </>
          ) : (
            <>
              {covered === 0 ? (
                <>
                  None of the <span className="tabular">{money(g.targetCents)}</span> is covered by
                  savings yet.{' '}
                </>
              ) : (
                <>
                  Savings cover <span className="tabular">{money(covered)}</span> of{' '}
                  <span className="tabular">{money(g.targetCents)}</span>.{' '}
                </>
              )}
              {funded?.perMonthCents !== null &&
              funded?.perMonthCents !== undefined &&
              g.targetMonth
                ? `${save} ${money(funded.perMonthCents)} a month to cover the rest by ${longMonth(g.targetMonth)}.`
                : covered > 0 && `${money(short)} to go.`}
            </>
          )}
        </p>
      )}
      {pool === 'joint' && <Sources funded={funded} people={people} />}
      <RankedBelow funded={funded} pool={pool} />
      {g.notes && <p className="text-small text-ink-2">{g.notes}</p>}
      {moves}
    </li>
  );
}

function PromoCard({
  item,
  rank,
  pool,
  card,
  balance,
  funded,
  today,
  people,
  moves,
  onEdit,
}: {
  item: Item<Promo>;
  rank: number;
  pool: Pool;
  card: AccountRow | undefined;
  balance: number | null;
  funded: Funded | undefined;
  today: string;
  people: People | null;
  moves: ReactNode;
  onEdit: () => void;
}) {
  const pr = item.data;
  const pay = balance === null ? null : promoPayoff(balance, pr.endDate, today);
  return (
    <li className="flex flex-col gap-2 p-4">
      <CardHeader name={pr.name} rank={rank} onEdit={onEdit} />
      <Meta parts={[card ? accountName(card) : null, whose(pr.owner, people)]} />
      {balance === null ? (
        <Problem>
          The card&apos;s balance isn&apos;t known. Edit this promotion to pick the card again, or
          enter the balance on it.
        </Problem>
      ) : (
        <>
          {balance > 0 && funded && <CoveredBar covered={funded.coveredCents} need={balance} />}
          <p>
            <span className="tabular">{exact(balance)}</span>{' '}
            {pr.balanceCents !== undefined && card
              ? "of the card's balance is"
              : card
                ? 'on the card'
                : 'on it'}{' '}
            at 0% until {longDate(pr.endDate)}.
          </p>
        </>
      )}
      {pay?.ended ? (
        <Problem>
          The 0% rate ended on {longDate(pr.endDate)}. Update or close this promotion.
        </Problem>
      ) : pay && balance === 0 ? (
        <p>Paid off.</p>
      ) : (
        pay && (
          <>
            <p>
              {pay.monthsLeft === 1 ? (
                <>
                  Pay <span className="tabular font-semibold">{exact(pay.perMonthCents)}</span> by{' '}
                  {longDate(pr.endDate)} to clear it
                </>
              ) : (
                <>
                  Pay <span className="tabular font-semibold">{exact(pay.perMonthCents)}</span> a
                  month to clear it in time ({pay.monthsLeft} payments)
                </>
              )}
              {pr.minimumCents !== undefined && (
                <>
                  ; the minimum is <span className="tabular">{exact(pr.minimumCents)}</span>
                </>
              )}
              .
            </p>
            {funded &&
              ((funded.laterAhead[pool]?.length ?? 0) > 0 ? (
                <RankedBelow funded={funded} pool={pool} />
              ) : (
                <p className="text-ink-2">
                  {funded.shortCents === 0
                    ? 'Your savings could pay it off in one go.'
                    : funded.coveredCents > 0
                      ? `Your savings cover ${money(funded.coveredCents)} of it.`
                      : "Your savings go to the items above it first, so they don't cover it yet."}
                </p>
              ))}
          </>
        )
      )}
      {pr.notes && <p className="text-small text-ink-2">{pr.notes}</p>}
      {moves}
    </li>
  );
}

/** Expected income or an expected cost: an amount on a date, once or repeating. */
function DatedCard({
  item,
  next,
  people,
  cats,
  onEdit,
}: {
  item: Item<Income | Cost>;
  next: string | null;
  people: People | null;
  cats: CategoryIndex;
  onEdit: () => void;
}) {
  const d = item.data;
  return (
    <li className="flex flex-col gap-1 p-4">
      <CardHeader name={d.name} onEdit={onEdit} />
      <p>
        <span className="tabular">{money(d.amountCents)}</span>,{' '}
        {d.cadence === 'once'
          ? `on ${longDate(d.date)}`
          : `${CADENCES[d.cadence].toLowerCase()}${next ? `, next on ${longDate(next)}` : ''}`}
        .
      </p>
      <Meta
        parts={[
          d.type === 'cost' && d.category ? cats.get(d.category).name : null,
          whose(d.owner, people),
        ]}
      />
      {d.notes && <p className="text-small text-ink-2">{d.notes}</p>}
    </li>
  );
}

/** One person's list, read-only, as Combined shows it: what their savings cover, in their order. */
function PersonList({
  name,
  plan,
  funded,
  onOpen,
}: {
  name: string;
  plan: PoolPlan;
  funded: ReadonlyMap<string, Funded>;
  onOpen: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">{name}&apos;s list</h3>
      <p className="text-ink-2">
        <span className="tabular">{money(plan.poolCents)}</span> in savings
        {plan.spareCents > 0 && (
          <>
            , <span className="tabular">{money(plan.spareCents)}</span> left after the list
          </>
        )}
        .
      </p>
      {plan.ranked.length > 0 && (
        <GroupedList label={`${name}'s list`} ordered>
          {plan.ranked.map((p, i) => {
            const f = funded.get(p.id);
            const given = f?.byPool[plan.pool] ?? 0;
            return (
              <li key={p.id} className="flex items-baseline justify-between gap-4 p-4">
                <span>
                  <span className="tabular mr-2 text-ink-2">{i + 1}</span>
                  {p.data.name}
                </span>
                <span className="tabular text-small text-ink-2">
                  {!f
                    ? 'Balance unknown'
                    : f.owner === 'joint'
                      ? `${money(given)} toward it`
                      : f.shortCents === 0
                        ? 'Covered'
                        : `${money(f.coveredCents)} of ${money(f.needCents)}`}
                </span>
              </li>
            );
          })}
        </GroupedList>
      )}
      <Button kind="quiet" className="self-start" onClick={onOpen}>
        Change {name}&apos;s list
      </Button>
    </div>
  );
}

/** Which accounts count as savings: a checkbox each, saved as you tick. */
function SavingsAccounts({ accounts }: { accounts: readonly AccountRow[] }) {
  const { reload } = useAppData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const eligible = accounts.filter(canHoldSavings);

  async function toggle(a: AccountRow, savings: boolean) {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/account', { body: { id: a.id, savings } });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (eligible.length === 0) {
    return <p className="text-ink-2">No bank or investment accounts yet. Link one under More.</p>;
  }
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="sr-only">Accounts that count as savings</legend>
      {eligible.map((a) => (
        <label key={a.id} className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            className="size-5 accent-cobalt"
            checked={countsAsSavings(a)}
            disabled={busy}
            onChange={(e) => void toggle(a, e.target.checked)}
          />
          <span>
            {accountName(a)}{' '}
            {a.plaid.currentCents !== null && (
              <span className="tabular text-ink-2">({money(a.plaid.currentCents)})</span>
            )}
          </span>
        </label>
      ))}
      {problem && <Problem>{problem}</Problem>}
    </fieldset>
  );
}

export function PlansPage() {
  const { data, error, reload, ensureMonths } = useAppData();
  const { people, view, setView } = useView();
  const today = todayIn(new Date());
  const thisMonth = monthOf(today);
  const [editing, setEditing] = useState<{ type: PlanType; id: string | null } | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveProblem, setMoveProblem] = useState<string | null>(null);
  /**
   * The move button to focus once the reloaded data has the saved order (React moves the item's
   * node when the list reorders, which drops focus), and that order as a key.
   */
  const refocus = useRef<{ button: string; pool: Pool; order: string } | null>(null);
  useEffect(() => {
    const want = refocus.current;
    if (!want || moving || data?.savingsOrders[want.pool].join(',') !== want.order) return;
    refocus.current = null;
    document.querySelector<HTMLButtonElement>(`[data-move="${want.button}"]`)?.focus();
  }, [data, moving]);

  // "Left over lately": the last 3 whole months.
  const lately = monthsBetween(addMonths(thisMonth, -3), addMonths(thisMonth, -1));
  const latelyKey = lately.join(',');
  useEffect(() => {
    ensureMonths(latelyKey.split(','));
  }, [ensureMonths, latelyKey]);

  if (!data) {
    return (
      <Page title="Plans">
        {error ? <Problem>{error}</Problem> : <p className="text-ink-2">Loading your plans…</p>}
      </Page>
    );
  }

  const accounts = new Map<string, AccountRow>(data.accounts.map((a) => [a.id, a]));
  const plans = data.plans;
  // Savings are split by whose they are once both names are set; a person's view is their list.
  const split = people !== null;
  const pool: Pool = split && view !== 'combined' ? view : 'joint';
  const person = pool === 'joint' ? null : pool;
  /** A person's view: their own plans and the joint ones (and any nobody owns). */
  const forView = (owner: PlanRecord['owner']) =>
    person === null || owner === undefined || owner === 'joint' || owner === person;
  const active = plans.filter((p) => p.data.status === 'active');
  const promos = active
    .filter((p): p is Item<Promo> => p.data.type === 'promo')
    .filter((p) => person === null || poolOf(p.data, accounts) === person)
    .sort((a, b) => a.data.endDate.localeCompare(b.data.endDate));
  const incomes = active.filter(
    (p): p is Item<Income> => p.data.type === 'income' && forView(p.data.owner),
  );
  const costs = active.filter(
    (p): p is Item<Cost> => p.data.type === 'cost' && forView(p.data.owner),
  );
  const cats = categoryIndex(data.categories);
  const past = plans.filter((p) => p.data.status !== 'active');

  const savings = fundFromSavings(plans, data.accounts, today, data.savingsOrders, split);
  const mine = savings.pools[pool];
  const ranked = mine.ranked;
  const funded = new Map(savings.items.map((i) => [i.id, i]));
  /** What this view's list holds, with what this pool gives each. */
  const listed = ranked.flatMap((p) => {
    const f = funded.get(p.id);
    return f ? [{ f, given: f.byPool[pool] }] : [];
  });
  // A person's money: their own accounts and transactions (Combined: everyone's).
  const own = person ? scopeData(data, person) : data;
  const latelyReady = lately.every((m) => data.months.includes(m));
  const txns = own.transactions.map((t) => t.data);
  const lateTotals = latelyReady ? periodTotals(txns, lately, cats) : null;
  const leftover = lateTotals ? lateTotals.netCents / lately.length : null;
  const paychecks = findPaychecks(txns, today, cats);
  const takeHome = takeHomePerMonth(paychecks);
  // Against regular take-home, not whatever income landed (a third paycheck, a refund).
  const steadyLeft =
    lateTotals && paychecks.length > 0
      ? {
          spent: lateTotals.spendingCents / lately.length,
          left: takeHome - lateTotals.spendingCents / lately.length,
        }
      : null;
  const income = expectedIncome(
    plans.filter((p) => forView(p.data.owner)),
    today,
  );
  const costsAhead = expectedCosts(
    plans.filter((p) => forView(p.data.owner)),
    today,
  );
  const nextFor = (id: string) =>
    [...income.items, ...costsAhead.items].find((x) => x.id === id)?.date ?? null;
  const soon = promos.flatMap((p) => {
    const balance = promoBalance(p.data, accounts);
    if (!balance) return [];
    const pay = promoPayoff(balance, p.data.endDate, today);
    return pay.soon ? [{ p, balance, pay }] : [];
  });

  const combinedSplit = split && person === null;
  const covers = listed.filter((x) => x.given > 0);
  const undatedShort = listed.map((x) => x.f).filter((i) => i.by === null && i.shortCents > 0);
  /** This view's monthly need: a person's own items; Combined, everything. */
  const perMonth = combinedSplit || !split ? savings.perMonthCents : mine.perMonthCents;
  const jointPerMonth = person ? savings.pools.joint.perMonthCents : 0;
  const coverage =
    listed.length === 0
      ? null
      : combinedSplit && mine.savingsAccounts === 0
        ? `No joint accounts count as savings, so joint goals are covered from each of your lists.`
        : mine.poolCents === 0
          ? mine.savingsAccounts === 0
            ? 'No accounts count as savings yet: pick them under Savings below.'
            : `${combinedSplit ? 'The joint savings accounts are' : 'Your savings accounts are'} empty right now.`
          : `${combinedSplit ? `Joint savings of ${money(mine.poolCents)}` : `Your ${money(mine.poolCents)} in savings`} ${
              covers.length === 0
                ? "doesn't cover anything yet"
                : `${combinedSplit ? 'cover' : 'covers'} ${listOf(
                    covers.map(({ f, given }) =>
                      given === f.needCents ? f.name : `${money(given)} of ${f.name}`,
                    ),
                  )}`
            }${mine.spareCents > 0 ? `, with ${money(mine.spareCents)} to spare` : ''}.`;

  async function move(index: number, by: -1 | 1) {
    const ids = ranked.map((p) => p.id);
    const to = index + by;
    const id = ids[index];
    const other = ids[to];
    if (id === undefined || other === undefined) return;
    ids[to] = id;
    ids[index] = other;
    // At an end the button just used is disabled: focus the other one.
    refocus.current = {
      button: `${id}:${to === 0 ? 'down' : to === ids.length - 1 ? 'up' : by === -1 ? 'up' : 'down'}`,
      pool,
      order: ids.join(','),
    };
    setMoving(true);
    setMoveProblem(null);
    try {
      await api('/api/edit/settings', { body: { savingsOrder: { pool, ids } } });
      reload();
    } catch (e) {
      refocus.current = null;
      setMoveProblem(e instanceof ApiError ? e.message : 'Moving failed. Try again.');
    } finally {
      setMoving(false);
    }
  }

  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) reload();
  };
  const form = (type: PlanType, existing: Item | null) => (
    <PlanForm
      key={existing?.id ?? `new-${type}`}
      type={type}
      existing={existing}
      people={people}
      accounts={data.accounts}
      categories={data.categories}
      thisMonth={thisMonth}
      onDone={done}
    />
  );
  const isEditing = (type: PlanType, id: string | null) =>
    editing?.type === type && editing.id === id;
  const addButton = (type: PlanType, label: string) =>
    isEditing(type, null) ? (
      form(type, null)
    ) : (
      <Button
        kind="quiet"
        className="self-start"
        onClick={() => {
          setEditing({ type, id: null });
        }}
      >
        {label}
      </Button>
    );

  return (
    <Page title="Plans">
      {error && <Problem>{error}</Problem>}

      <div className="flex flex-col gap-2">
        {plans.length === 0 ? (
          <>
            <p className="text-display font-semibold text-balance">Plan what&apos;s coming.</p>
            <p className="text-ink-2">
              Goals to save for, like a house or a wedding; 0% APR deadlines to beat; income
              you&apos;re expecting; and big costs that don&apos;t come every month.
            </p>
          </>
        ) : listed.length === 0 && savings.items.length === 0 ? (
          <p className="text-display font-semibold text-balance">
            {money(income.totalCents)} of income expected in the next 12 months.
          </p>
        ) : perMonth > 0 ? (
          <p className="text-display font-semibold text-balance">
            {person
              ? `Save about ${money(perMonth)} a month to cover your own items in time.`
              : `Save about ${money(perMonth)} a month to cover everything in time.`}
          </p>
        ) : person && jointPerMonth > 0 ? (
          <p className="text-display font-semibold text-balance">
            Your own items are covered in time.
          </p>
        ) : undatedShort.length === 0 ? (
          <p className="text-display font-semibold text-balance">
            Your savings cover every goal and promotion.
          </p>
        ) : (
          <p className="text-display font-semibold text-balance">
            Your savings cover everything with a date.
          </p>
        )}
        {coverage && <p className="text-lead">{coverage}</p>}
        {jointPerMonth > 0 && (
          <p>
            Joint goals need about <span className="tabular">{money(jointPerMonth)}</span> a month
            more, from the two of you together.
          </p>
        )}
        {listed.length > 0 && (
          <p className="text-small text-ink-2">
            Savings fill {combinedSplit ? 'the joint list' : 'your list'} below from the top.
            {undatedShort.length > 0 &&
              ` ${listOf(undatedShort.map((i) => i.name))} still ${
                undatedShort.length === 1 ? 'needs' : 'need'
              } ${money(undatedShort.reduce((s, i) => s + i.shortCents, 0))}, with no date to plan by.`}
          </p>
        )}
        {plans.length > 0 &&
          (steadyLeft ? (
            <p className="text-ink-2">
              {`Your regular take-home is about ${money(takeHome)} a month. Over the last 3 months you spent about ${money(steadyLeft.spent)} a month, `}
              {steadyLeft.left >= 0
                ? `which leaves about ${money(steadyLeft.left)} a month.`
                : `about ${money(-steadyLeft.left)} more than that.`}
            </p>
          ) : (
            leftover !== null && (
              <p className="text-ink-2">
                {leftover >= 0
                  ? `Over the last 3 months you had about ${money(leftover)} a month left over.`
                  : `Over the last 3 months you spent about ${money(-leftover)} a month more than came in.`}
              </p>
            )
          ))}
        {soon.map(({ p, balance, pay }) => (
          <p key={p.id} className="flex items-start gap-2 font-semibold">
            <AlertIcon className="mt-1 size-4 shrink-0 text-mulberry" />
            <span>
              {p.data.name}: the 0% rate ends in {pay.daysLeft}{' '}
              {pay.daysLeft === 1 ? 'day' : 'days'}, on {longDate(p.data.endDate)}.{' '}
              {pay.monthsLeft === 1
                ? `Pay the ${exact(balance)} before then.`
                : `Pay ${exact(pay.perMonthCents)} a month to clear it.`}
            </span>
          </p>
        ))}
      </div>

      <Section
        id="ranking-heading"
        title={combinedSplit ? 'What joint savings are for' : 'What your savings are for'}
      >
        <p className="text-ink-2">
          {combinedSplit
            ? "Joint goals in one list. Joint accounts fill it from the top; what's left of each goal is covered from each of your lists, wherever each of you ranked it, in proportion to what each of you has left there."
            : person && people
              ? `Your goals and 0% APR promotions, and the joint goals, in one list. Your savings fill it from the top: each one is covered in full before the next gets anything. Joint goals get joint savings first and share what's left with ${people[person === 'p1' ? 'p2' : 'p1']}'s list. Move anything up or down; an emergency fund starts at the top.`
              : 'Goals and 0% APR promotions in one list. Your savings fill it from the top: each one is covered in full before the next gets anything. Move anything up or down; an emergency fund starts at the top.'}
        </p>
        {ranked.length > 0 && (
          <GroupedList
            label={combinedSplit ? 'What joint savings are for' : 'What your savings are for'}
            ordered
          >
            {ranked.map((p, i) => {
              const moves = (
                <MoveButtons
                  id={p.id}
                  name={p.data.name}
                  first={i === 0}
                  last={i === ranked.length - 1}
                  busy={moving}
                  onMove={(by) => void move(i, by)}
                />
              );
              const onEdit = () => {
                setEditing({ type: p.data.type, id: p.id });
              };
              return isEditing(p.data.type, p.id) ? (
                <li key={p.id} className="p-2">
                  {form(p.data.type, p)}
                </li>
              ) : p.data.type === 'goal' ? (
                <GoalCard
                  key={p.id}
                  item={{ id: p.id, data: p.data }}
                  rank={i + 1}
                  pool={pool}
                  funded={funded.get(p.id)}
                  people={people}
                  moves={moves}
                  onEdit={onEdit}
                />
              ) : (
                <PromoCard
                  key={p.id}
                  item={{ id: p.id, data: p.data }}
                  rank={i + 1}
                  pool={pool}
                  card={p.data.accountId ? accounts.get(p.data.accountId) : undefined}
                  balance={promoBalance(p.data, accounts)}
                  funded={funded.get(p.id)}
                  today={today}
                  people={people}
                  moves={moves}
                  onEdit={onEdit}
                />
              );
            })}
            <li className="flex flex-col gap-1 p-4">
              <p className="font-semibold">Everything else</p>
              <p>
                {mine.spareCents > 0 ? (
                  <>
                    <span className="tabular">{money(mine.spareCents)}</span> of{' '}
                    {combinedSplit ? 'joint' : 'your'} savings is left after everything above.
                  </>
                ) : (
                  'Nothing is left after everything above.'
                )}
              </p>
            </li>
          </GroupedList>
        )}
        {moveProblem && <Problem>{moveProblem}</Problem>}
        {isEditing('goal', null) ? (
          form('goal', null)
        ) : isEditing('promo', null) ? (
          form('promo', null)
        ) : (
          <div className="flex flex-wrap gap-x-4">
            {addButton('goal', 'Add a goal')}
            {addButton('promo', 'Add a 0% APR promotion')}
          </div>
        )}
        {combinedSplit &&
          (['p1', 'p2'] as const).map((who) => (
            <PersonList
              key={who}
              name={people[who]}
              plan={savings.pools[who]}
              funded={funded}
              onOpen={() => {
                setView(who);
              }}
            />
          ))}
      </Section>

      <Section id="savings-heading" title="Savings">
        <p className="text-ink-2">
          {split
            ? person
              ? 'Your accounts whose balances fill your list. Savings, money market and CD accounts count unless you untick them.'
              : "The accounts that count as savings. Each fills its owner's list; joint accounts, and any nobody owns yet, fill the joint list. Savings, money market and CD accounts count unless you untick them."
            : 'The accounts whose balances fill the list above. Savings, money market and CD accounts count unless you untick them.'}
        </p>
        <SavingsAccounts accounts={own.accounts} />
      </Section>

      <Section id="income-heading" title="Expected income">
        {incomes.length > 0 && (
          <>
            <p>
              <span className="tabular font-semibold">{money(income.totalCents)}</span> expected in
              the next 12 months.
            </p>
            <GroupedList label="Expected income">
              {incomes.map((i) =>
                isEditing('income', i.id) ? (
                  <li key={i.id} className="p-2">
                    {form('income', i)}
                  </li>
                ) : (
                  <DatedCard
                    key={i.id}
                    item={i}
                    next={nextFor(i.id)}
                    people={people}
                    cats={cats}
                    onEdit={() => {
                      setEditing({ type: 'income', id: i.id });
                    }}
                  />
                ),
              )}
            </GroupedList>
          </>
        )}
        {addButton('income', 'Add expected income')}
      </Section>

      <Section id="costs-heading" title="Expected costs">
        <p className="text-ink-2">
          Big bills that don&apos;t come every month, like a refill every 3 months or insurance
          twice a year, so the reports see them coming. They&apos;re paid from monthly money, not
          your savings.
        </p>
        {costs.length > 0 && (
          <>
            <p>
              <span className="tabular font-semibold">{money(costsAhead.totalCents)}</span> expected
              in the next 12 months.
            </p>
            <GroupedList label="Expected costs">
              {costs.map((c) =>
                isEditing('cost', c.id) ? (
                  <li key={c.id} className="p-2">
                    {form('cost', c)}
                  </li>
                ) : (
                  <DatedCard
                    key={c.id}
                    item={c}
                    next={nextFor(c.id)}
                    people={people}
                    cats={cats}
                    onEdit={() => {
                      setEditing({ type: 'cost', id: c.id });
                    }}
                  />
                ),
              )}
            </GroupedList>
          </>
        )}
        {addButton('cost', 'Add an expected cost')}
      </Section>

      <HouseholdNotes people={people} />

      {past.length > 0 && (
        <details className="flex flex-col gap-2">
          <summary className="min-h-11 cursor-pointer content-center font-semibold">
            Done and cancelled ({past.length})
          </summary>
          <GroupedList label="Done and cancelled">
            {past.map((p) =>
              isEditing(p.data.type, p.id) ? (
                <li key={p.id} className="p-2">
                  {form(p.data.type, p)}
                </li>
              ) : (
                <li key={p.id} className="flex items-baseline justify-between gap-4 p-4">
                  <span>
                    {p.data.name}{' '}
                    <span className="text-small text-ink-2">
                      ({p.data.status === 'done' ? 'done' : 'cancelled'})
                    </span>
                  </span>
                  <Button
                    kind="subtle"
                    aria-label={`Edit ${p.data.name}`}
                    onClick={() => {
                      setEditing({ type: p.data.type, id: p.id });
                    }}
                  >
                    Edit
                  </Button>
                </li>
              ),
            )}
          </GroupedList>
        </details>
      )}
    </Page>
  );
}
