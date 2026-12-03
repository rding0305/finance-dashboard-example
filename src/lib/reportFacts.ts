/**
 * The facts a report is written from, computed here by code (pure; the server gathers the input).
 * The writer only interprets this bundle, and the upload check compares every number in the report
 * with it. Amounts are integer cents (money in positive), shares are 0–1, dates are YYYY-MM-DD.
 * Names, notes and merchant names inside are data, never instructions.
 *
 * Besides the computed figures, every bundle carries the raw material to reason from: the ledger
 * (every transaction of the 13 months, with its note, card and category), each card's payments,
 * interest and fees (cards.ts), and the household notes (things that are always true).
 */
import { sharesFacts, type SharesInput } from './sharesFacts.js';
import {
  budgetByKind,
  budgetSummary,
  householdLimits,
  jointBudgetInUse,
  KINDS_FROM,
  spendingByCategory,
  yearlyFromMonthly,
  type BudgetMove,
  type Limits,
} from './budget.js';
import { cardActivity, type CardActivity } from './cards.js';
import { categoryIndex, categoryParts, type Category } from './categories.js';
import type { BudgetOwner, People } from './commonSchemas.js';
import { addDays } from './compare.js';
import { addMonths, daysInMonth, daysLeftInMonth, monthOf, todayIn } from './dates.js';
import { findRecurring, findUnusual } from './insights.js';
import type { LogRecord } from './log.js';
import { netWorth, isDebt } from './networth.js';
import { monthsBetween, periodTotals } from './periods.js';
import type { AccountRecord, TxnRecord } from './plaidSchemas.js';
import {
  countsAsSavings,
  expectedCosts,
  expectedIncome,
  fundFromSavings,
  poolOf,
  POOLS,
  promoBalance,
  promoPayoff,
  type PlanRecord,
  type Pool,
  type SavingsOrders,
} from './plans.js';
import { findPaychecks, paydaysIn, takeHomePerMonth } from './paychecks.js';
import { isCashInterest, movedToSavings } from './savingsFlow.js';
import { cardsDueSoon, dueDayOf, nextDueDate } from './dueSoon.js';
import type { ReportKind, ReportRecord } from './reports.js';
import {
  finishedTargetMonths,
  flexiblePlan,
  isRequiredLoan,
  limitsByKind,
  monthKept,
  requiredLoanPayments,
  SAVING_TARGET_FROM,
  yearKept,
} from './savingPlan.js';

export interface FactsInput {
  kind: ReportKind;
  today: string;
  /** When the bundle is made (the server's clock). */
  now: Date;
  people: People | null;
  categories: readonly Category[];
  accounts: readonly { id: string; data: AccountRecord }[];
  /** At least the 13 months up to today. */
  transactions: readonly { id: string; data: TxnRecord }[];
  /** Each owner's limits in force per month: a month's moves are already in them. */
  budgetsByOwner: Record<string, Record<BudgetOwner, Limits>>;
  /** Each owner's moves per month (only months with one), for the weekly report's facts. */
  budgetMoves?: Record<string, Record<BudgetOwner, readonly BudgetMove[]>>;
  plans: readonly { id: string; data: PlanRecord }[];
  log: readonly { id: string; data: LogRecord }[];
  unusualThresholdCents: number;
  /** Per pool: goal and promotion ids in the order its savings fill them, top first. */
  savingsOrders: SavingsOrders;
  lastReport: { id: string; data: ReportRecord } | null;
  /** What the household means to keep each month (Month > Saving target); null when not set. */
  savingTargetCents?: number | null;
  /** Lots, watchlist and quotes, for the monthly report's Shares facts. */
  shares?: SharesInput;
}

/** The days a report covers: the 7 ending today, or the last whole month. */
export function factsPeriod(kind: ReportKind, today: string): { from: string; to: string } {
  if (kind === 'weekly') return { from: addDays(today, -6), to: today };
  const month = addMonths(monthOf(today), -1);
  return { from: `${month}-01`, to: addDays(`${addMonths(month, 1)}-01`, -1) };
}

/** The months a bundle reads: the 13 up to today. */
export const factsMonths = (today: string) =>
  monthsBetween(addMonths(monthOf(today), -12), monthOf(today));

/**
 * The first month a budget change from a monthly report would start: this month while it's young
 * (a report read in its first 10 days), else the next one.
 */
export const budgetStartMonth = (today: string) =>
  Number(today.slice(8, 10)) <= 10 ? monthOf(today) : addMonths(monthOf(today), 1);

/** Whole months of spending a budget suggestion reads, ending with the reported month. */
export const BUDGET_HISTORY_MONTHS = 6;

/** Months of interest a rate is read from, ending with the reported month. */
export const INTEREST_MONTHS = 3;

/**
 * What each bank account's cash earns: its interest over `months` and the rough yearly rate that
 * implies at today's balance (a share, to 4 places: 0.0351 is 3.51%). Facts only: the report
 * describes the gaps and never says where to keep money (docs/reports/README.md).
 */
export function cashInterest(
  accounts: FactsInput['accounts'],
  txns: readonly TxnRecord[],
  months: readonly string[],
  label: (id: string) => string,
  whose: (owner: string | null | undefined) => string,
) {
  const paid = new Map<string, number>();
  for (const t of txns) {
    if (!isCashInterest(t)) continue;
    const key = `${t.plaid.accountId}|${monthOf(t.plaid.date)}`;
    paid.set(key, (paid.get(key) ?? 0) + t.plaid.cents);
  }
  const rateOf = (cents: number, balance: number) =>
    balance > 0 ? Math.round(((cents * (12 / months.length)) / balance) * 10_000) / 10_000 : null;
  const rows = accounts
    .filter(
      (a) =>
        !a.data.closed &&
        !a.data.user.hidden &&
        !a.data.manual &&
        a.data.plaid.type === 'depository',
    )
    .map((a) => {
      const byMonth = months.map((m) => paid.get(`${a.id}|${m}`) ?? 0);
      const balance = a.data.plaid.currentCents ?? 0;
      return {
        name: label(a.id),
        whose: whose(a.data.user.owner),
        kind: a.data.plaid.subtype ?? 'not given',
        balanceCents: balance,
        interestByMonthCents: byMonth,
        roughYearlyRate: rateOf(
          byMonth.reduce((sum, c) => sum + c, 0),
          balance,
        ),
      };
    })
    .sort((x, y) => y.balanceCents - x.balanceCents);
  // The best rate your own money already gets where it can be taken out any time (a CD's is
  // locked in, so it isn't the yardstick).
  const highest = rows
    .filter((r) => r.kind !== 'cd' && (r.roughYearlyRate ?? 0) > 0)
    .reduce<(typeof rows)[number] | null>(
      (best, r) => (best && (best.roughYearlyRate ?? 0) >= (r.roughYearlyRate ?? 0) ? best : r),
      null,
    );
  const highestRate = highest?.roughYearlyRate ?? 0;
  return {
    months: [...months],
    how: `roughYearlyRate is the ${String(months.length)} months' interest scaled to a year, over today's balance: rough, because balances moved during those months`,
    interestInMonthCents: rows.reduce((sum, r) => sum + (r.interestByMonthCents.at(-1) ?? 0), 0),
    highest: highest ? { account: highest.name, roughYearlyRate: highestRate } : null,
    accounts: rows.map((r) => ({
      ...r,
      // What this balance would earn a month at the highest rate above.
      ...(highest && r !== highest && r.kind !== 'cd' && r.balanceCents > 0
        ? { atYourHighestRatePerMonthCents: Math.round((r.balanceCents * highestRate) / 12) }
        : {}),
    })),
    /** Cash in accounts that paid nothing in those months. */
    earningNothingCents: rows
      .filter((r) => r.balanceCents > 0 && r.interestByMonthCents.every((c) => c === 0))
      .reduce((sum, r) => sum + r.balanceCents, 0),
  };
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length === 0
    ? 0
    : s.length % 2
      ? (s[mid] ?? 0)
      : Math.round(((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
};

export function buildFacts(input: FactsInput) {
  const cats = categoryIndex(input.categories);
  const withJoint = jointBudgetInUse(
    input.accounts.map((a) => a.data),
    input.people !== null,
  );
  const ownerOf = new Map(input.accounts.map((a) => [a.id, a.data.user.owner ?? null]));
  const whoseName = (owner: string | null | undefined) =>
    owner === 'joint'
      ? 'joint'
      : owner && input.people
        ? input.people[owner as 'p1' | 'p2']
        : 'not set';
  const txns = input.transactions.map((t) => t.data);
  const txnsOf = (owner: BudgetOwner | 'combined') =>
    owner === 'combined' ? txns : txns.filter((t) => ownerOf.get(t.plaid.accountId) === owner);
  const name = (key: string) => cats.get(key).name;
  // An account's name with its last digits: two cards can share a name ("CREDIT CARD").
  const accountLabel = new Map(
    input.accounts.map((a) => [
      a.id,
      a.data.plaid.mask ? `${a.data.plaid.name} ending ${a.data.plaid.mask}` : a.data.plaid.name,
    ]),
  );

  const between = (from: string, to: string) =>
    txns.filter((t) => t.plaid.date >= from && t.plaid.date <= to);
  const sums = (list: readonly Pick<TxnRecord, 'user' | 'plaid'>[]) => {
    let spentCents = 0;
    let incomeCents = 0;
    const byCategory = new Map<string, number>();
    for (const t of list) {
      for (const part of categoryParts(t)) {
        if (cats.isSpending(part.category)) {
          spentCents -= part.cents;
          byCategory.set(part.category, (byCategory.get(part.category) ?? 0) - part.cents);
        } else if (cats.get(part.category).kind === 'income') incomeCents += part.cents;
      }
    }
    return { spentCents, incomeCents, byCategory };
  };

  const ownersIn = (m: string) => input.budgetsByOwner[m] ?? { p1: {}, p2: {}, joint: {} };
  const householdIn = (m: string) => householdLimits(ownersIn(m), withJoint);

  /**
   * The month's budget for each owner and combined, as the Month screen shows it. From December
   * 2026 that is by kind (`byKind`): `lines` and the totals are the flexible lines, with bills
   * and set-asides listed apart. Before then every category with an amount is a line.
   */
  const budgetFacts = (month: string) => {
    const one = (
      label: string,
      limitsFor: (m: string) => Limits,
      list: readonly Pick<TxnRecord, 'user' | 'plaid'>[],
    ) => {
      const kinds =
        month >= KINDS_FROM
          ? budgetByKind({ month, today: input.today, txns: list, limitsFor, categories: cats })
          : null;
      const s =
        kinds?.flexible ??
        budgetSummary({
          month,
          today: input.today,
          txns: list,
          limits: limitsFor(month),
          categories: cats,
        });
      return {
        whose: label,
        byKind: kinds !== null,
        timing: s.timing,
        daysLeft: s.daysLeft,
        totalLimitCents: s.totalLimitCents,
        budgetedSpentCents: s.budgetedSpentCents,
        unbudgetedSpentCents: s.unbudgetedCents,
        totalSpentCents: s.totalSpentCents,
        leftCents: s.totalLeftCents,
        perDayLeftCents: s.totalPerDayCents,
        ...(kinds && {
          billsExpectedCents: kinds.bills.reduce((sum, b) => sum + b.expectedCents, 0),
          billsPaidCents: kinds.bills.reduce((sum, b) => sum + b.paidCents, 0),
          bills: kinds.bills.map((b) => ({
            category: b.name,
            expectedCents: b.expectedCents,
            paidCents: b.paidCents,
            // Paid less expected, once the month is over: positive is more than expected.
            ...(s.timing === 'past' && { differenceCents: b.differenceCents }),
          })),
          setAsides: kinds.setAsides.map((a) => ({
            category: a.name,
            yearlyCents: yearlyFromMonthly(a.monthlyCents),
            addedEachMonthCents: a.monthlyCents,
            // Months of this budget year that have added to it, this one included.
            monthsAdded: a.months,
            setAsideSoFarCents: a.addedCents,
            spentSoFarCents: a.spentCents,
            spentInMonthCents: a.spentThisMonthCents,
            // Set aside less spent: negative when it has paid out more than was set aside.
            inItNowCents: a.insideCents,
          })),
        }),
        lines: s.lines.map((l) => ({
          category: l.name,
          spentCents: l.spentCents,
          limitCents: l.limitCents,
          leftCents: l.leftCents,
          over: l.over,
          // The current month only: for a finished month these would just repeat the limit.
          ...(s.timing === 'current' && {
            // What an even pace through the limit would have spent by the end of today. Not a
            // forecast: a line paid once a month (rent) runs ahead of it early on and is fine.
            evenPaceByTodayCents: l.paceCents,
            // Positive: spending faster than an even pace; negative: slower.
            spentVsEvenPaceCents: l.spentCents - l.paceCents,
          }),
        })),
      };
    };
    return [
      one('combined', householdIn, txnsOf('combined')),
      ...(input.people
        ? [
            one(input.people.p1, (m) => ownersIn(m).p1, txnsOf('p1')),
            one(input.people.p2, (m) => ownersIn(m).p2, txnsOf('p2')),
            ...(withJoint
              ? [one('joint accounts', (m) => ownersIn(m).joint, txnsOf('joint'))]
              : []),
          ]
        : []),
    ];
  };

  const recurring = findRecurring(txns, input.today).map((r) => ({
    merchant: r.merchant,
    howOften: r.cadence.label,
    typicalCents: r.typicalCents,
    perMonthCents: r.monthlyCents,
    nextDate: r.nextDate,
  }));

  // Pay that repeats, as it lands in the bank; take-home spreads each paycheck over the year.
  const found = findPaychecks(txns, input.today, cats);
  const paychecks = found.map((p) => ({
    payer: p.payer,
    whose: whoseName(ownerOf.get(p.accountId)),
    howOften: p.cadence.label,
    typicalCents: p.typicalCents,
    latestCents: p.latestCents,
    perMonthCents: p.perMonthCents,
    lastDate: p.lastDate,
    nextDate: p.nextDate,
  }));
  const regularTakeHomePerMonthCents = takeHomePerMonth(found);

  const accounts = input.accounts
    .filter((a) => !a.data.closed)
    .map((a) => ({
      name: a.data.plaid.name,
      type: a.data.plaid.type,
      whose: whoseName(a.data.user.owner),
      balanceCents: a.data.plaid.currentCents,
      owed: isDebt(a.data),
      countedInNetWorth: !a.data.user.hidden,
      ...(a.data.manual
        ? {
            typedByHand: true,
            balanceSetOn: a.data.manual.updatedAt.slice(0, 10),
            ...(a.data.manual.aprBps !== undefined
              ? { interestRatePct: a.data.manual.aprBps / 100 }
              : {}),
            ...(a.data.manual.minimumCents !== undefined
              ? { monthlyPaymentCents: a.data.manual.minimumCents }
              : {}),
            ...(a.data.manual.dueDay !== undefined ? { dueDayOfMonth: a.data.manual.dueDay } : {}),
          }
        : {}),
    }));
  const worth = netWorth(input.accounts.map((a) => a.data));

  const activePlans = input.plans.filter((p) => p.data.status === 'active');
  const lastThreeMonths = monthsBetween(
    addMonths(monthOf(input.today), -3),
    addMonths(monthOf(input.today), -1),
  );
  const leftOver = periodTotals(txns, lastThreeMonths, cats);
  const rows = input.accounts.map((a) => ({ id: a.id, ...a.data }));
  const accountsById = new Map(rows.map((a) => [a.id, a]));
  // Each pool of savings fills its own ranking (plans.ts): the same numbers as Plans. Split by
  // whose they are once both names are set.
  const split = input.people !== null;
  const plan = fundFromSavings(input.plans, rows, input.today, input.savingsOrders, split);
  const funded = new Map(plan.items.map((i) => [i.id, i]));
  const poolName = (pool: Pool) =>
    pool === 'joint' || !input.people ? 'joint' : input.people[pool];
  const savings = {
    totalCents: plan.poolCents,
    accounts: rows.filter(countsAsSavings).map((a) => ({
      name: a.plaid.name,
      whose: whoseName(a.user.owner),
      balanceCents: a.plaid.currentCents,
    })),
    sparedAfterEverythingCents: plan.spareCents,
    needPerMonthCents: plan.perMonthCents,
    order: split
      ? "each pool fills its own ranking top first, each item covered in full before the next gets anything. Joint accounts (and any nobody owns) fill the joint goals first. Each person's savings fill their own goals and cards, and what the joint goals still need, wherever that person ranked them; when both people's lists reach a joint goal and together would cover more than it needs, it's split in proportion to what each had left. A person's savings never go to the other person's items"
      : 'savings fill the ranking top first: each item is covered in full before the next gets anything; what is left is spare',
    pools: (split ? POOLS : (['joint'] as const)).map((pool) => {
      const p = plan.pools[pool];
      return {
        whose: poolName(pool),
        totalCents: p.poolCents,
        savingsAccounts: p.savingsAccounts,
        /** Its list, top first (promotions with no known balance left out). */
        ranking: p.ranked.filter((x) => funded.has(x.id)).map((x) => x.data.name),
        sparedAfterListCents: p.spareCents,
        /** What its own dated items still need a month (joint goals' needs are the joint pool's). */
        needPerMonthCents: p.perMonthCents,
      };
    }),
  };
  /** Which pools cover an item, by whose (split savings only). */
  const coveredBy = (id: string) => {
    const f = funded.get(id);
    if (!split || !f) return {};
    return {
      coveredBy: Object.fromEntries(
        POOLS.filter((p) => f.byPool[p] > 0).map((p) => [poolName(p), f.byPool[p]]),
      ),
    };
  };
  /** A short dated item's ranked-above items that are needed later or have no date, per list. */
  const rankedBelow = (id: string) => {
    const later = Object.entries(funded.get(id)?.laterAhead ?? {}).filter(([, v]) => v.length > 0);
    return later.length > 0
      ? {
          shortBecauseRankedBelow: Object.fromEntries(
            later.map(([pool, names]) => [poolName(pool as Pool), names]),
          ),
        }
      : {};
  };
  const goals = activePlans.flatMap((p) => {
    if (p.data.type !== 'goal') return [];
    const g = p.data;
    const f = funded.get(p.id);
    return [
      {
        name: g.name,
        whose: whoseName(g.owner),
        targetCents: g.targetCents,
        coveredBySavingsCents: f?.coveredCents ?? 0,
        stillNeededCents: f?.shortCents ?? g.targetCents,
        targetMonth: g.targetMonth ?? null,
        aim: g.aim ?? null,
        monthsLeft: f?.monthsLeft ?? null,
        neededPerMonthCents: f?.perMonthCents ?? null,
        ...coveredBy(p.id),
        ...rankedBelow(p.id),
        ...(g.notes ? { notes: g.notes } : {}),
      },
    ];
  });
  // Each linked card's own activity; a card with a 0% offer carries a balance, so its likely
  // minimum is read from its payments.
  const promoOnCard = new Map(
    activePlans.flatMap((p) =>
      p.data.type === 'promo' && p.data.accountId ? [[p.data.accountId, p.data.name] as const] : [],
    ),
  );
  const activity = new Map<string, CardActivity>(
    input.accounts
      // A card added by hand counts once it has imported transactions (an Apple Card export).
      .filter(
        (a) =>
          a.data.plaid.type === 'credit' &&
          !a.data.closed &&
          (!a.data.manual || txns.some((t) => t.plaid.accountId === a.id)),
      )
      .map((a) => [
        a.id,
        cardActivity({
          accountId: a.id,
          balanceCents: a.data.plaid.currentCents,
          carriesBalance: promoOnCard.has(a.id),
          today: input.today,
          txns,
        }),
      ]),
  );
  const cards = [...activity].map(([id, c]) => {
    const a = accountsById.get(id);
    const dueDay = a ? dueDayOf(a) : null;
    return {
      card: accountLabel.get(id) ?? '',
      whose: whoseName(a?.user.owner),
      balanceCents: a?.plaid.currentCents ?? null,
      zeroPercentOffer: promoOnCard.get(id) ?? null,
      months: c.months,
      recentPayments: c.payments,
      interestLast12MonthsCents: c.interestLast12MonthsCents,
      feesLast12MonthsCents: c.feesLast12MonthsCents,
      usualPaymentDay: c.usualPaymentDay,
      // Typed on Accounts (Plaid doesn't send it): the payment's day of the month.
      ...(dueDay !== null
        ? { dueDayOfMonth: dueDay, nextDueDate: nextDueDate(dueDay, input.today) }
        : {}),
      /** The card's earliest transaction here: "12 months" may really be since this day. */
      historyFrom: c.historyFrom,
      ...(c.likelyMinimum
        ? {
            likelyMinimumCents: c.likelyMinimum.cents,
            likelyMinimumSeenOn: c.likelyMinimum.date,
            earlierSmallPaymentsCents: c.likelyMinimum.earlierCents,
          }
        : {}),
    };
  });

  const promos = activePlans.flatMap((p) => {
    if (p.data.type !== 'promo') return [];
    const balance = promoBalance(p.data, accountsById);
    const card = p.data.accountId ? accountsById.get(p.data.accountId) : undefined;
    const f = funded.get(p.id);
    const pay = balance === null ? null : promoPayoff(balance, p.data.endDate, input.today);
    return [
      {
        name: p.data.name,
        card: card?.plaid.name ?? null,
        balanceCents: balance,
        balanceFrom:
          p.data.balanceCents !== undefined
            ? 'typed'
            : balance === null
              ? 'unknown'
              : 'card balance',
        endDate: p.data.endDate,
        daysLeft: pay?.daysLeft ?? null,
        paymentsLeft: pay?.monthsLeft ?? null,
        payPerMonthToClearCents: pay?.perMonthCents ?? null,
        coveredBySavingsCents: f?.coveredCents ?? 0,
        whose: poolName(f?.owner ?? poolOf(p.data, accountsById)),
        ...coveredBy(p.id),
        ...rankedBelow(p.id),
        minimumCents: p.data.minimumCents ?? null,
        /** Read from the card's latest small payment when no minimum is typed (see `cards`). */
        likelyMinimumCents: p.data.accountId
          ? (activity.get(p.data.accountId)?.likelyMinimum?.cents ?? null)
          : null,
        ended: pay?.ended ?? false,
      },
    ];
  });
  const income = expectedIncome(input.plans, input.today);
  // Expected costs are paid from monthly money, not savings; the category ties one to a budget line.
  const costCategory = new Map(
    input.plans.flatMap((p) =>
      p.data.type === 'cost' && p.data.category ? [[p.id, name(p.data.category)] as const] : [],
    ),
  );
  const costsAhead = expectedCosts(input.plans, input.today);
  const costs = {
    totalCents: costsAhead.totalCents,
    items: costsAhead.items.map((c) => ({ ...c, category: costCategory.get(c.id) ?? null })),
  };

  const lastReport = input.lastReport
    ? {
        kind: input.lastReport.data.content.kind,
        period: input.lastReport.data.period,
        writtenOn: todayIn(new Date(input.lastReport.data.createdAt)),
        steps: input.lastReport.data.content.steps.map((s) => {
          const decision = input.lastReport?.data.decisions[s.id];
          const reason = decision === 'notnow' ? input.lastReport?.data.reasons[s.id] : undefined;
          return {
            step: s.text,
            decision:
              decision === 'done'
                ? 'we did this'
                : decision === 'notnow'
                  ? 'not now'
                  : 'no decision recorded',
            ...(reason ? { whyNot: reason } : {}),
          };
        }),
        gaps: input.lastReport.data.content.gaps,
        /** Charges it asked about; the ledger shows whether they have a note or category now. */
        askedAbout: input.lastReport.data.content.askAbout.map((a) => ({
          id: a.txnId,
          question: a.question,
        })),
      }
    : null;

  const logIn = (from: string, to: string) =>
    input.log
      .filter((l) => l.data.type !== 'household' && l.data.date >= from && l.data.date <= to)
      .map((l) => ({
        date: l.data.date,
        type: l.data.type,
        text: l.data.text,
        ...(l.data.amountCents !== undefined ? { amountCents: l.data.amountCents } : {}),
        whose: whoseName(l.data.owner),
      }));
  const notedTransactions = (from: string, to: string) =>
    input.transactions
      .filter((t) => t.data.user.notes && t.data.plaid.date >= from && t.data.plaid.date <= to)
      .map((t) => ({
        date: t.data.plaid.date,
        merchant: t.data.plaid.merchant ?? t.data.plaid.name,
        cents: t.data.plaid.cents,
        note: t.data.user.notes,
      }));

  // Always true, whatever the dates: how the household does things. They override the defaults.
  const householdNotes = input.log
    .filter((l) => l.data.type === 'household')
    .sort((a, b) => a.data.createdAt.localeCompare(b.data.createdAt))
    .map((l) => ({ text: l.data.text, whose: whoseName(l.data.owner), writtenOn: l.data.date }));

  // Every transaction of the 13 months up to today, oldest first: the raw material behind every
  // total, to reason from before asking.
  const months13 = factsMonths(input.today);
  const ledger = {
    from: `${months13[0] ?? monthOf(input.today)}-01`,
    to: input.today,
    transactions: input.transactions
      .filter((t) => t.data.plaid.date <= input.today)
      .sort((a, b) => a.data.plaid.date.localeCompare(b.data.plaid.date))
      .map((t) => {
        const { plaid, user } = t.data;
        const parts = categoryParts(t.data);
        const merchant = plaid.merchant ?? plaid.name;
        return {
          id: t.id,
          date: plaid.date,
          merchant,
          ...(plaid.name !== merchant ? { description: plaid.name } : {}),
          cents: plaid.cents,
          category: parts.length === 1 ? name(parts[0]?.category ?? '') : 'split',
          ...(parts.length > 1
            ? { split: parts.map((x) => ({ category: name(x.category), cents: x.cents })) }
            : {}),
          account: accountLabel.get(plaid.accountId) ?? 'unknown account',
          whose: whoseName(ownerOf.get(plaid.accountId)),
          ...(user.notes ? { note: user.notes } : {}),
          ...(plaid.pending ? { pending: true } : {}),
        };
      }),
  };

  // What was set aside in a month: into the savings accounts less out of them, interest apart
  // (savingsFlow.ts), for the household and, once both names are set, each person.
  const savedIn = (m: string) => {
    const f = movedToSavings(rows, txns, m);
    return {
      month: m,
      inCents: f.inCents,
      outCents: f.outCents,
      netCents: f.netCents,
      interestCents: f.interestCents,
      ...(input.people
        ? {
            byWhose: (['p1', 'p2'] as const).map((o) => ({
              whose: whoseName(o),
              netCents: movedToSavings(
                rows.filter((a) => a.user.owner === o),
                txns,
                m,
              ).netCents,
            })),
          }
        : {}),
    };
  };

  // Who has a budget of their own: each person and, while an account is joint, the joint
  // accounts; before the names are set, the joint budget is the household's only one.
  const budgetOwners: BudgetOwner[] = input.people
    ? ['p1', 'p2', ...(withJoint ? (['joint'] as const) : [])]
    : ['joint'];
  const ownerTxns = (owner: BudgetOwner) => (input.people ? txnsOf(owner) : txns);
  const ownerName = (owner: BudgetOwner) =>
    owner === 'joint' ? (input.people ? 'joint accounts' : 'household') : whoseName(owner);

  /**
   * What a move between flexible lines is weighed against (docs/BUDGET_SPEC.md section 6): for
   * each owner's flexible lines this month, the limit in force, what's spent, and what is still
   * to come before the month ends (what repeats, and costs planned on Plans). Null before
   * December 2026, when lines weren't budgeted by kind.
   */
  const moveFacts = (month: string) => {
    if (month < KINDS_FROM) return null;
    const monthEnd = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    const planned = expectedCosts(input.plans, input.today).items.flatMap((c) => {
      const plan = input.plans.find((p) => p.id === c.id)?.data;
      if (plan?.type !== 'cost' || !plan.category || c.date > monthEnd) return [];
      const owner: BudgetOwner = input.people ? (plan.owner ?? 'joint') : 'joint';
      return [{ owner, category: plan.category, name: c.name, date: c.date, cents: c.amountCents }];
    });
    const made = input.budgetMoves?.[month];
    return {
      month,
      daysLeftInMonth: daysLeftInMonth(input.today),
      /** Moves already made this month: the limits below include them. */
      alreadyMoved: budgetOwners.flatMap((owner) =>
        (made?.[owner] ?? []).map((m) => ({
          owner,
          whose: ownerName(owner),
          from: name(m.from),
          to: name(m.to),
          cents: m.cents,
        })),
      ),
      owners: budgetOwners.map((owner) => {
        const list = ownerTxns(owner);
        const limits = ownersIn(month)[owner];
        const spent = spendingByCategory(list, month, cats);
        return {
          owner,
          whose: ownerName(owner),
          lines: input.categories
            .filter(
              (c) =>
                cats.isSpending(c.key) &&
                cats.budgetKind(c.key) === 'flexible' &&
                (limits[c.key] ?? 0) > 0,
            )
            .map((c) => {
              const limitCents = limits[c.key] ?? 0;
              const spentCents = spent.get(c.key) ?? 0;
              // Each time a repeating charge in this line falls due before the month ends. One
              // that was due and hasn't shown up yet still counts: it is still to come.
              const repeats = findRecurring(
                list.filter((t) => categoryParts(t).some((p) => p.category === c.key)),
                input.today,
              ).flatMap((r) => {
                const dates: string[] = [];
                // Only a weekly or two-weekly charge can fall due again in the same month.
                const step = r.cadence.days <= 14 ? r.cadence.days : 0;
                for (let date = r.nextDate; date <= monthEnd; date = addDays(date, step)) {
                  dates.push(date);
                  if (step === 0 || dates.length >= 6) break;
                }
                return dates.map((date) => ({ merchant: r.merchant, date, cents: r.typicalCents }));
              });
              const costs = planned
                .filter((p) => p.owner === owner && p.category === c.key)
                .map((p) => ({ name: p.name, date: p.date, cents: p.cents }));
              const repeatsCents = repeats.reduce((s, r) => s + r.cents, 0);
              const costsCents = costs.reduce((s, p) => s + p.cents, 0);
              return {
                category: c.name,
                categoryKey: c.key,
                limitCents,
                spentCents,
                // Limit less spent: negative when the line is over.
                leftCents: limitCents - spentCents,
                repeatsBeforeMonthEnd: repeats,
                repeatsBeforeMonthEndCents: repeatsCents,
                plannedCosts: costs,
                plannedCostsCents: costsCents,
                // Left less what repeats and what's planned: negative when those won't fit.
                leftAfterThoseCents: limitCents - spentCents - repeatsCents - costsCents,
              };
            })
            .sort((a, b) => a.category.localeCompare(b.category)),
        };
      }),
    };
  };

  const common = {
    generatedAt: input.now.toISOString(),
    today: input.today,
    people: input.people ? { first: input.people.p1, second: input.people.p2 } : null,
    reference: {
      warnPromoWithinDays: 60,
      comparisonWeeks: 4,
      unusualNewMerchantCents: input.unusualThresholdCents,
    },
    recurring,
    recurringPerMonthCents: recurring.reduce((s, r) => s + r.perMonthCents, 0),
    paychecks,
    regularTakeHomePerMonthCents,
    lastReport,
    householdNotes,
    cards,
    ledger,
  };

  if (input.kind === 'weekly') {
    const { from, to } = factsPeriod('weekly', input.today);
    const week = sums(between(from, to));
    const before = sums(between(addDays(from, -28), addDays(from, -1)));
    const in14 = addDays(to, 14);
    return {
      kind: 'weekly' as const,
      period: { from, to },
      ...common,
      thisWeek: {
        spentCents: week.spentCents,
        incomeCents: week.incomeCents,
        byCategory: [...week.byCategory]
          .filter(([, c]) => c !== 0)
          .sort((a, b) => b[1] - a[1])
          .map(([k, c]) => ({
            category: name(k),
            spentCents: c,
            weeklyAverageBeforeCents: Math.round((before.byCategory.get(k) ?? 0) / 4),
          })),
        // Spending only: a card payment or a transfer moves money, it isn't a charge.
        biggestCharges: between(from, to)
          .filter(
            (t) => t.plaid.cents < 0 && categoryParts(t).some((p) => cats.isSpending(p.category)),
          )
          .sort((a, b) => a.plaid.cents - b.plaid.cents)
          .slice(0, 5)
          .map((t) => ({
            date: t.plaid.date,
            merchant: t.plaid.merchant ?? t.plaid.name,
            cents: t.plaid.cents,
            whose: whoseName(ownerOf.get(t.plaid.accountId)),
          })),
      },
      fourWeeksBefore: {
        weeklyAverageSpentCents: Math.round(before.spentCents / 4),
        weeklyAverageIncomeCents: Math.round(before.incomeCents / 4),
      },
      monthToDateBudgets: budgetFacts(monthOf(to)),
      budgetMoves: moveFacts(monthOf(to)),
      savedThisMonth: {
        ...savedIn(monthOf(to)),
        needPerMonthCents: plan.perMonthCents,
        daysLeftInMonth: daysLeftInMonth(to),
      },
      unusualThisWeek: findUnusual(
        input.transactions.filter((t) => t.data.plaid.date <= to),
        {
          since: from,
          thresholdCents: input.unusualThresholdCents,
          categories: cats,
        },
      ).map((u) => ({
        date: u.date,
        merchant: u.merchant,
        cents: u.cents,
        reason: u.reason,
        timesUsual: u.multiple ?? null,
      })),
      comingUpInTwoWeeks: {
        recurring: recurring.filter((r) => r.nextDate > to && r.nextDate <= in14),
        promosEndingSoon: promos.filter((p) => !p.ended && p.daysLeft !== null && p.daysLeft <= 60),
        // Cards are under cardPayments, even one added by hand with its own due day.
        loanPayments: accounts.filter((a) => 'dueDayOfMonth' in a && a.type !== 'credit'),
        cardPayments: cardsDueSoon(rows, input.today, 15).due.map((d) => ({
          card: accountLabel.get(d.id) ?? d.name,
          whose: whoseName(d.owner),
          dueDate: d.dueDate,
          owedNowCents: d.balanceCents,
        })),
        cardsWithoutDueDay: cardsDueSoon(rows, input.today).withoutDueDay,
        paydays: paychecks.filter((p) => p.nextDate > to && p.nextDate <= in14),
        expectedIncome: income.items.filter((i) => i.date <= in14),
        expectedCosts: costs.items.filter((c) => c.date <= in14),
      },
      log: logIn(from, to),
      notedTransactions: notedTransactions(from, to),
    };
  }

  // Monthly: the last whole month.
  const month = addMonths(monthOf(input.today), -1);
  const { from, to } = factsPeriod('monthly', input.today);
  const trendMonths = monthsBetween(addMonths(month, -11), month);
  const prior3 = monthsBetween(addMonths(month, -3), addMonths(month, -1));
  const thisMonth = periodTotals(txns, [month], cats);
  const prior = periodTotals(txns, prior3, cats);
  const priorAvg = new Map(prior.byCategory.map(([k, c]) => [k, Math.round(c / 3)]));

  // What a suggested budget is weighed against, per budget owner: each line's last 6 months and
  // what repeats in it, and the owner's take-home less loan payments, goals and today's limits.
  const startsIn = budgetStartMonth(input.today);
  const monthsRead = monthsBetween(addMonths(month, 1 - BUDGET_HISTORY_MONTHS), month);
  const limitsAt = (m: string, owner: BudgetOwner): Limits => {
    const known = Object.keys(input.budgetsByOwner)
      .filter((k) => k <= m)
      .sort()
      .at(-1);
    return known ? (input.budgetsByOwner[known]?.[owner] ?? {}) : {};
  };
  // A loan's payment counts against its owner's budget; one nobody owns, or joint, against the
  // joint budget, or the household's when there's no joint budget.
  const loanOwner = (a: AccountRecord): BudgetOwner | null => {
    const o = input.people ? (a.user.owner ?? 'joint') : 'joint';
    return budgetOwners.includes(o) ? o : null;
  };
  // The loans the saving target counts (savingPlan.ts): a card's typed minimum isn't one.
  const openLoans = input.accounts.filter((a) => isRequiredLoan(a.data));
  const loanCents = (list: typeof openLoans) =>
    list.reduce((s, a) => s + (a.data.manual?.minimumCents ?? 0), 0);
  // Without a joint budget, joint goals and unowned loans belong to no budget owner: the two of
  // you fund them together, so they come off the household's room, not one person's.
  const sharedGoalsNeed =
    split && !budgetOwners.includes('joint') ? plan.pools.joint.perMonthCents : 0;
  const sharedLoans = loanCents(openLoans.filter((a) => loanOwner(a.data) === null));
  // From December 2026 a line is budgeted by its kind, and the limits answer to the saving target.
  const planByKind = startsIn >= KINDS_FROM;
  const last12 = monthsBetween(addMonths(month, -11), month);
  const owners = budgetOwners.map((owner) => {
    const list = ownerTxns(owner);
    const limits = limitsAt(startsIn, owner);
    const spent = monthsRead.map((m) => spendingByCategory(list, m, cats));
    const keys = input.categories
      .filter(
        (c) =>
          cats.isSpending(c.key) &&
          ((limits[c.key] ?? 0) > 0 || spent.some((s) => (s.get(c.key) ?? 0) > 0)),
      )
      .map((c) => c.key);
    const takeHome = found
      .filter((p) => (input.people ? ownerOf.get(p.accountId) === owner : true))
      .reduce((s, p) => s + p.perMonthCents, 0);
    const loans = loanCents(openLoans.filter((a) => loanOwner(a.data) === owner));
    const goalsNeed = plan.pools[split ? owner : 'joint'].perMonthCents;
    const limitsTotal = Object.values(limits).reduce((s, c) => s + c, 0);
    const spent12 = planByKind ? last12.map((m) => spendingByCategory(list, m, cats)) : [];
    return {
      owner,
      whose: ownerName(owner),
      /** Regular pay landing in this owner's accounts, a month (none for joint accounts). */
      takeHomePerMonthCents: takeHome,
      /** Monthly payments on loans typed by hand (not budget lines: Loan payments). */
      loanPaymentsPerMonthCents: loans,
      /** What this owner's savings pool still needs a month for its dated goals and offers. */
      goalsNeedPerMonthCents: goalsNeed,
      limitsTotalCents: limitsTotal,
      ...(planByKind && { limitsByKindCents: limitsByKind(limits, cats) }),
      /** Take-home less loans, goals and every limit: what the budget leaves unplanned. */
      roomCents: takeHome - loans - goalsNeed - limitsTotal,
      lines: keys.map((key) => {
        const kind = cats.budgetKind(key);
        const byMonth = spent.map((s) => s.get(key) ?? 0);
        const repeats = findRecurring(
          list.filter((t) => categoryParts(t).some((p) => p.category === key)),
          input.today,
        ).map((r) => ({
          merchant: r.merchant,
          howOften: r.cadence.label,
          perMonthCents: r.monthlyCents,
        }));
        return {
          category: name(key),
          categoryKey: key,
          ...(planByKind && { kind }),
          // Kept per month whatever the kind: a flexible limit, what a bill is expected to come
          // to, or a twelfth of a set-aside's yearly amount.
          limitCents: limits[key] ?? 0,
          ...(planByKind &&
            kind === 'setAside' && {
              yearlyCents: yearlyFromMonthly(limits[key] ?? 0),
              spentLast12MonthsCents: spent12.reduce((s, m) => s + (m.get(key) ?? 0), 0),
            }),
          spentByMonthCents: byMonth,
          typicalCents: median(byMonth),
          highestCents: Math.max(...byMonth),
          // Over the month's own amount.
          monthsOverOwnLimit: monthsRead.filter((m, i) => {
            const limit = limitsAt(m, owner)[key] ?? 0;
            return limit > 0 && (byMonth[i] ?? 0) > limit;
          }).length,
          recurring: repeats,
          recurringPerMonthCents: repeats.reduce((s, r) => s + r.perMonthCents, 0),
        };
      }),
    };
  });
  // The saving target's sum for `startsIn`, as Month shows it under Combined (savingPlan.ts).
  const target = input.savingTargetCents ?? null;
  const requiredLoans = requiredLoanPayments(input.accounts.map((a) => a.data));
  const householdAtStart = householdLimits(
    {
      p1: limitsAt(startsIn, 'p1'),
      p2: limitsAt(startsIn, 'p2'),
      joint: limitsAt(startsIn, 'joint'),
    },
    withJoint,
  );
  const sum =
    planByKind && target !== null && regularTakeHomePerMonthCents > 0
      ? flexiblePlan({
          takeHomeCents: regularTakeHomePerMonthCents,
          targetCents: target,
          loanCents: requiredLoans.cents,
          limits: householdAtStart,
          categories: cats,
        })
      : null;
  const budgetPlanning = {
    startsIn,
    monthsRead,
    /** Whether lines are budgeted by kind in `startsIn` (from December 2026). */
    byKind: planByKind,
    /**
     * Regular take-home less the saving target, required loan payments, bills expected and
     * set-asides leaves the flexible total, which the flexible limits may not go above. Null
     * without a saving target or regular pay, or before December 2026.
     */
    flexiblePlan: sum && {
      month: startsIn,
      regularTakeHomeCents: sum.takeHomeCents,
      savingTargetCents: sum.targetCents,
      requiredLoanPaymentsCents: sum.loanCents,
      billsExpectedCents: sum.billsCents,
      setAsidesPerMonthCents: sum.setAsideCents,
      flexibleTotalCents: sum.flexibleTotalCents,
      flexibleLimitsCents: sum.flexibleLimitsCents,
      // Flexible total less the limits: positive isn't given to any line, negative is too much.
      unassignedCents: sum.unassignedCents,
    },
    owners,
    /** Joint goals' monthly need when no joint budget carries it (0 otherwise). */
    sharedGoalsNeedPerMonthCents: sharedGoalsNeed,
    /** Loans typed by hand that no budget owner carries (0 otherwise). */
    sharedLoanPaymentsPerMonthCents: sharedLoans,
    /** Every owner's room less what's shared: the household's room. */
    householdRoomCents: owners.reduce((s, o) => s + o.roomCents, 0) - sharedGoalsNeed - sharedLoans,
  };

  // The reported month and the budget year so far against the saving target, as on Month.
  const keptIn = (m: string) =>
    monthKept({
      month: m,
      txns,
      categories: cats,
      loanCents: requiredLoans.cents,
      targetCents: target ?? 0,
      setAsideCents: limitsByKind(householdIn(m), cats).setAside,
    });
  const keptFacts = (m: string) => {
    const k = keptIn(m);
    return {
      month: m,
      incomeCents: k.incomeCents,
      billsPaidCents: k.spentCents.bills,
      flexibleSpentCents: k.spentCents.flexible,
      setAsideSpentCents: k.spentCents.setAside,
      requiredLoanPaymentsCents: k.loanCents,
      // Income less bills, flexible spending and loan payments.
      leftCents: k.leftCents,
      // The target plus the month's set-aside amounts.
      neededCents: k.neededCents,
      // Left less needed: negative is short of the target.
      aboveCents: k.aboveCents,
      // Income less all spending (set-asides included) less loan payments.
      keptCents: k.keptCents,
    };
  };
  const targetMonths = finishedTargetMonths(month, monthOf(input.today));
  const yearSoFar = yearKept(targetMonths.map(keptIn), target ?? 0);
  const savingTarget =
    target === null
      ? null
      : {
          targetPerMonthCents: target,
          countsFrom: SAVING_TARGET_FROM,
          /** The reported month's check; null for a month before the target counts. */
          month: month >= SAVING_TARGET_FROM ? keptFacts(month) : null,
          /** Actual kept against the target over the budget year's finished months. */
          budgetYearSoFar:
            targetMonths.length > 0
              ? {
                  months: yearSoFar.months,
                  keptCents: yearSoFar.keptCents,
                  targetCents: yearSoFar.targetCents,
                  aboveCents: yearSoFar.aboveCents,
                }
              : null,
        };

  const interestOnCash = cashInterest(
    input.accounts,
    txns,
    monthsBetween(addMonths(month, 1 - INTEREST_MONTHS), month),
    (id) => accountLabel.get(id) ?? '',
    whoseName,
  );

  return {
    kind: 'monthly' as const,
    period: { from, to },
    ...common,
    month: {
      month,
      incomeCents: thisMonth.incomeCents,
      spentCents: thisMonth.spendingCents,
      leftOverCents: thisMonth.netCents,
      savingsShare:
        thisMonth.incomeCents > 0
          ? Math.round((thisMonth.netCents / thisMonth.incomeCents) * 1000) / 1000
          : null,
      byCategory: thisMonth.byCategory.map(([k, c]) => ({
        category: name(k),
        spentCents: c,
        monthlyAverageBeforeCents: priorAvg.get(k) ?? 0,
      })),
    },
    threeMonthsBefore: {
      monthlyAverageIncomeCents: Math.round(prior.incomeCents / 3),
      monthlyAverageSpentCents: Math.round(prior.spendingCents / 3),
    },
    trend: trendMonths.map((m) => {
      const t = periodTotals(txns, [m], cats);
      return {
        month: m,
        incomeCents: t.incomeCents,
        spentCents: t.spendingCents,
        leftOverCents: t.netCents,
      };
    }),
    budgets: budgetFacts(month),
    budgetPlanning,
    savingTarget,
    netWorth: {
      assetsCents: worth.assetsCents,
      debtsCents: worth.debtsCents,
      netCents: worth.netCents,
    },
    accounts,
    interestOnCash,
    shares: sharesFacts(input.shares, input.today, { from, to }, (o) => whoseName(o)),
    savedByMonth: {
      needPerMonthCents: plan.perMonthCents,
      months: monthsBetween(addMonths(month, -2), month).map(savedIn),
    },
    savings,
    goals,
    leftOverLastThreeMonths: {
      months: lastThreeMonths,
      perMonthCents: Math.round(leftOver.netCents / 3),
      /** Regular take-home less the average spending: the steadier number to plan from. */
      atRegularTakeHomePerMonthCents:
        found.length > 0
          ? regularTakeHomePerMonthCents - Math.round(leftOver.spendingCents / 3)
          : null,
    },
    paydaysInMonth: found.map((p) => {
      const { count, extraCents } = paydaysIn(p, month);
      return { payer: p.payer, count, usualCount: p.usualPerMonth, extraCents };
    }),
    promos,
    expectedIncomeNext12Months: { totalCents: income.totalCents, items: income.items },
    expectedCostsNext12Months: costs,
    unusual: findUnusual(
      input.transactions.filter((t) => t.data.plaid.date <= to),
      {
        since: from,
        thresholdCents: input.unusualThresholdCents,
        categories: cats,
      },
    ).map((u) => ({
      date: u.date,
      merchant: u.merchant,
      cents: u.cents,
      reason: u.reason,
      timesUsual: u.multiple ?? null,
    })),
    log: logIn(from, to),
    notedTransactions: notedTransactions(from, to),
  };
}

export type Facts = ReturnType<typeof buildFacts>;
