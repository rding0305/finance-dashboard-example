/**
 * Plans: what's coming, kept next to the numbers (like the health app's appointments).
 * - Goals to save for (house, wedding, trip, emergency fund, a big purchase): a target and a target
 *   month, or just an aim ("spring 2028"). Savings aren't earmarked per goal: each person's savings
 *   accounts, and the joint ones, are a pool that fills its own ranked list of goals and
 *   promotions (see rankForSavings and fundFromSavings); what's left over is spare.
 * - 0% APR promotions: the card (its balance is the promo's), end date, minimum payment; a typed
 *   balance only when part of the card's balance is on the offer, or the card isn't linked.
 * - Expected income: one-off or repeating money not yet seen by the bank (bonus, tax refund).
 * - Expected costs: big bills that don't come every month (a refill every 3 months, insurance
 *   twice a year, holiday gifts), so reports see them coming. They're paid from monthly money,
 *   not the savings pool, so they don't change the savings math.
 * All the math is here and tested; the screen only shows it.
 */
import { z } from 'zod';
import {
  centsSchema,
  isoDateSchema,
  monthSchema,
  notesSchema,
  ownerSchema,
  type Owner,
} from './commonSchemas.js';
import { addMonths, daysInMonth } from './dates.js';
import { categoryKeySchema, recordIdSchema } from './plaidSchemas.js';

export const GOAL_KINDS = {
  house: 'House',
  wedding: 'Wedding',
  trip: 'Trip',
  emergency: 'Emergency fund',
  purchase: 'Big purchase',
  other: 'Other goal',
} as const;
export type GoalKind = keyof typeof GOAL_KINDS;

export const CADENCES = {
  once: 'Once',
  monthly: 'Every month',
  quarterly: 'Every 3 months',
  semiannual: 'Every 6 months',
  yearly: 'Every year',
} as const;
type Cadence = keyof typeof CADENCES;
const cadenceSchema = z.enum(Object.keys(CADENCES) as [Cadence, ...Cadence[]]);
const CADENCE_MONTHS: Record<Cadence, number> = {
  once: 0,
  monthly: 1,
  quarterly: 3,
  semiannual: 6,
  yearly: 12,
};

const positive = centsSchema
  .refine((c) => c > 0, 'Must be more than $0')
  .refine((c) => c <= 100_000_000_00, 'Too large');
const nonNegative = centsSchema.refine((c) => c >= 0 && c <= 100_000_000_00, 'Out of range');

const common = {
  name: z.string().trim().min(1).max(80),
  notes: notesSchema.optional(),
  /** Whose plan it is; unset or joint for shared ones. */
  owner: ownerSchema.optional(),
  status: z.enum(['active', 'done', 'cancelled']),
};

const goalInput = z.object({
  ...common,
  type: z.literal('goal'),
  kind: z.enum(Object.keys(GOAL_KINDS) as [GoalKind, ...GoalKind[]]),
  targetCents: positive,
  targetMonth: monthSchema.optional(),
  /** When there's no date yet: a rough aim in words ("spring 2028"). */
  aim: z.string().trim().max(60).optional(),
});
const promoInput = z.object({
  ...common,
  type: z.literal('promo'),
  /** The card it's on. Its balance is the promotion's, unless balanceCents is set. */
  accountId: recordIdSchema.optional(),
  /** Only the part on the 0% offer, when the card carries other charges too, or no card is linked. */
  balanceCents: positive.optional(),
  /** The last day of the 0% rate. */
  endDate: isoDateSchema,
  minimumCents: nonNegative.optional(),
});
const incomeInput = z.object({
  ...common,
  type: z.literal('income'),
  amountCents: positive,
  /** The (next) date it arrives. */
  date: isoDateSchema,
  cadence: cadenceSchema,
});
const costInput = z.object({
  ...common,
  type: z.literal('cost'),
  amountCents: positive,
  /** The (next) date it's due. */
  date: isoDateSchema,
  cadence: cadenceSchema,
  /** The spending category it lands in, so reports can tie it to a budget line. */
  category: categoryKeySchema.optional(),
});

/** A plan as the browser sends it; the server adds createdAt. A promotion needs a card or a balance. */
export const planInputSchema = z
  .discriminatedUnion('type', [goalInput, promoInput, incomeInput, costInput])
  .refine((p) => p.type !== 'promo' || p.accountId !== undefined || p.balanceCents !== undefined, {
    message: 'Pick the card, or enter the balance on the promotion.',
    path: ['balanceCents'],
  });
export type PlanInput = z.infer<typeof planInputSchema>;

const createdAt = { createdAt: z.iso.datetime() };
/** A plan as stored. */
export const planRecordSchema = z.discriminatedUnion('type', [
  goalInput.extend(createdAt),
  promoInput.extend(createdAt),
  incomeInput.extend(createdAt),
  costInput.extend(createdAt),
]);
export type PlanRecord = z.infer<typeof planRecordSchema>;
export type Goal = Extract<PlanRecord, { type: 'goal' }>;
export type Promo = Extract<PlanRecord, { type: 'promo' }>;
export type Income = Extract<PlanRecord, { type: 'income' }>;
export type Cost = Extract<PlanRecord, { type: 'cost' }>;

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

/** Monthly payments left from today until a date (or month): at least 1. */
export function monthsLeft(today: string, until: string): number {
  return Math.max(1, monthIndex(until) - monthIndex(today));
}

const dayNumber = (date: string) =>
  Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;

/** Days within which a promo's end gets a warning. */
export const PROMO_WARN_DAYS = 60;

export interface PromoPayoff {
  daysLeft: number;
  monthsLeft: number;
  /** Paying this each month clears the balance by the end date (rounded up to the cent). */
  perMonthCents: number;
  soon: boolean;
  ended: boolean;
}

/** `balanceCents`: what's on the promotion now (see promoBalance). */
export function promoPayoff(balanceCents: number, endDate: string, today: string): PromoPayoff {
  const daysLeft = dayNumber(endDate) - dayNumber(today);
  const months = monthsLeft(today, endDate);
  return {
    daysLeft,
    monthsLeft: months,
    perMonthCents: Math.ceil(balanceCents / months),
    soon: daysLeft >= 0 && daysLeft <= PROMO_WARN_DAYS,
    ended: daysLeft < 0,
  };
}

/** What an account needs for the savings math (an AccountRow or an AccountRecord with its id). */
export interface SavingsAccount {
  id: string;
  plaid: { type: string; subtype: string | null; currentCents: number | null };
  user: { savings?: boolean | undefined; owner?: Owner | undefined };
  closed: boolean;
}

const SAVINGS_SUBTYPES = new Set(['savings', 'money market', 'cd']);

/** Whether an account can be counted as savings at all: open bank or investment accounts. */
export const canHoldSavings = (a: SavingsAccount) =>
  !a.closed && (a.plaid.type === 'depository' || a.plaid.type === 'investment');

/**
 * Whether an account's balance counts toward the savings pool: your choice if you made one, else
 * yes for a bank's savings, money market or CD account and no for everything else.
 */
export function countsAsSavings(a: SavingsAccount): boolean {
  if (!canHoldSavings(a)) return false;
  return (
    a.user.savings ?? (a.plaid.type === 'depository' && SAVINGS_SUBTYPES.has(a.plaid.subtype ?? ''))
  );
}

/**
 * What's on a promotion now: the typed part if there is one, else the linked card's balance (what's
 * owed, never below 0). Null when neither is known (the card was closed or has no balance yet).
 */
export function promoBalance(
  promo: Pick<Promo, 'accountId' | 'balanceCents'>,
  accounts: ReadonlyMap<string, SavingsAccount>,
): number | null {
  if (promo.balanceCents !== undefined) return promo.balanceCents;
  const card = promo.accountId ? accounts.get(promo.accountId) : undefined;
  if (!card || card.closed || card.plaid.currentCents === null) return null;
  return Math.max(0, card.plaid.currentCents);
}

export type Fillable = { id: string; data: Goal } | { id: string; data: Promo };

/** When a goal or promotion needs its money: a promotion's end, a goal's month; null for no date. */
const neededBy = (p: Goal | Promo): string | null =>
  p.type === 'promo' ? p.endDate : p.targetMonth ? `${p.targetMonth}-01` : null;

/**
 * The order with no ranking of the household's: emergency funds first, then the soonest deadline
 * (by name on the same day), then goals without a date, oldest first.
 */
function defaultOrder(a: Fillable, b: Fillable): number {
  const emergency = (p: Fillable) => p.data.type === 'goal' && p.data.kind === 'emergency';
  if (emergency(a) !== emergency(b)) return emergency(a) ? -1 : 1;
  const [ba, bb] = [neededBy(a.data), neededBy(b.data)];
  if (ba && bb) return ba.localeCompare(bb) || a.data.name.localeCompare(b.data.name);
  if (ba || bb) return ba ? -1 : 1;
  return a.data.createdAt.localeCompare(b.data.createdAt) || a.id.localeCompare(b.id);
}

/**
 * The active goals and promotions in the order savings fill them: the household's ranking
 * (`order`, plan ids top first), with anything it doesn't list yet (a new goal, say) slotted in
 * where the default order puts it among its neighbours. Ids of plans that are gone or no longer
 * active are skipped.
 */
export function rankForSavings(
  plans: readonly { id: string; data: PlanRecord }[],
  order: readonly string[],
): Fillable[] {
  const fillable = plans.filter(
    (p): p is Fillable =>
      p.data.status === 'active' && (p.data.type === 'goal' || p.data.type === 'promo'),
  );
  const byId = new Map(fillable.map((p) => [p.id, p]));
  const ranked: Fillable[] = [];
  for (const id of order) {
    const p = byId.get(id);
    if (p && !ranked.includes(p)) ranked.push(p);
  }
  for (const p of fillable.filter((x) => !ranked.includes(x)).sort(defaultOrder)) {
    const at = ranked.findIndex((q) => defaultOrder(p, q) < 0);
    ranked.splice(at === -1 ? ranked.length : at, 0, p);
  }
  return ranked;
}

/**
 * Whose savings a goal or promotion draws on: one person's, or joint. A plan's owner when it has
 * one, else a 0% card's owner (Alex's card is Alex's to clear), else joint.
 */
export type Pool = Owner;
export const POOLS: readonly Pool[] = ['joint', 'p1', 'p2'];
/** Each pool's ranking: plan ids, top first (see rankForSavings). */
export type SavingsOrders = Record<Pool, readonly string[]>;

export function poolOf(p: Goal | Promo, accounts: ReadonlyMap<string, SavingsAccount>): Pool {
  if (p.owner) return p.owner;
  if (p.type === 'promo' && p.accountId) return accounts.get(p.accountId)?.user.owner ?? 'joint';
  return 'joint';
}

/** One goal or promotion, and how much of it the savings cover. */
export interface Funded {
  id: string;
  type: 'goal' | 'promo';
  name: string;
  /** Whose it is: the pool it belongs to (see poolOf). */
  owner: Pool;
  /** When the money is needed: a promotion's end date, a goal's target month; null for no date. */
  by: string | null;
  needCents: number;
  /** From every pool together. */
  coveredCents: number;
  /** What each pool's savings cover of it (a person's own item only ever draws on theirs). */
  byPool: Record<Pool, number>;
  shortCents: number;
  /** Monthly payments or savings left until `by`; null without a date. */
  monthsLeft: number | null;
  /** Save this each month to cover the rest in time; null without a date. */
  perMonthCents: number | null;
  /**
   * When it's short, per list it's in: the items ranked above it there that are needed later (or
   * have no date) and take some of that list's savings. Empty when it's covered, has no date, or is
   * short only because of earlier deadlines or an emergency fund (which goes first on purpose).
   */
  laterAhead: Partial<Record<Pool, string[]>>;
}

/** One pool: whose savings, and the list it fills. */
export interface PoolPlan {
  pool: Pool;
  /** What its savings accounts hold. */
  poolCents: number;
  savingsAccounts: number;
  /** The items it fills, top first: its own and, for a person, the joint ones too. */
  ranked: Fillable[];
  /** Its savings left after its list. */
  spareCents: number;
  /** What its own dated items still need each month (joint items' needs are joint). */
  perMonthCents: number;
}

export interface SavingsPlan {
  /** Whether savings are split by whose they are (both names set); else one joint pool. */
  split: boolean;
  pools: Record<Pool, PoolPlan>;
  /** The joint list, then each person's own items in their order; no unknown balances. */
  items: Funded[];
  poolCents: number;
  savingsAccounts: number;
  spareCents: number;
  /** What everything dated still needs each month to be covered in time. */
  perMonthCents: number;
  /** Promotions whose balance isn't known (no card balance and none typed). */
  unknown: string[];
}

/**
 * Savings aren't earmarked: each pool's savings accounts fill its ranked list from the top (see
 * rankForSavings): the first is covered in full before the next gets anything. Pools are one per
 * person and one for joint accounts (accounts nobody owns count as joint) when `split`, else one
 * pool for everything.
 *
 * Joint goals are filled by joint savings first, in the joint ranking. What they still need sits
 * in both people's lists, wherever each ranked it. When both reach one and together would cover
 * more than it needs, it's split in proportion to what each had left at that point, so neither
 * claims it first: settled by refilling with those shares until nothing changes. What isn't
 * covered becomes a monthly amount to save by each deadline; what's left is each pool's spare.
 */
export function fundFromSavings(
  plans: readonly { id: string; data: PlanRecord }[],
  accounts: readonly SavingsAccount[],
  today: string,
  orders: Partial<SavingsOrders> = {},
  split = false,
): SavingsPlan {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const all = rankForSavings(plans, []);
  const owner = new Map<string, Pool>(
    all.map((p) => [p.id, split ? poolOf(p.data, byId) : 'joint']),
  );
  const listFor = (pool: Pool): Fillable[] => {
    if (!split && pool !== 'joint') return [];
    // A person's list holds their own items and the joint ones; the joint list, joint ones only.
    return rankForSavings(
      all.filter((p) => {
        const o = owner.get(p.id);
        return o === pool || o === 'joint';
      }),
      orders[pool] ?? [],
    );
  };
  const lists: Record<Pool, Fillable[]> = {
    joint: listFor('joint'),
    p1: listFor('p1'),
    p2: listFor('p2'),
  };

  const need = new Map<string, number>();
  const unknown: string[] = [];
  const emergency = new Set<string>();
  for (const { id, data } of all) {
    if (data.type === 'goal' && data.kind === 'emergency') emergency.add(id);
    const n = data.type === 'goal' ? data.targetCents : promoBalance(data, byId);
    if (n === null) unknown.push(data.name);
    else need.set(id, n);
  }

  const held: Record<Pool, number> = { joint: 0, p1: 0, p2: 0 };
  const counted: Record<Pool, number> = { joint: 0, p1: 0, p2: 0 };
  for (const a of accounts.filter(countsAsSavings)) {
    const pool: Pool = split ? (a.user.owner ?? 'joint') : 'joint';
    held[pool] += Math.max(0, a.plaid.currentCents ?? 0);
    counted[pool] += 1;
  }

  /** Fill a pool's list from the top; `room` is what an item can still take from it. */
  const fill = (pool: Pool, room: (id: string) => number) => {
    let left = held[pool];
    const given = new Map<string, number>();
    const before = new Map<string, number>();
    for (const { id } of lists[pool]) {
      if (!need.has(id)) continue;
      before.set(id, left);
      const c = Math.max(0, Math.min(left, room(id)));
      left -= c;
      given.set(id, c);
    }
    return { given, before };
  };
  const given: Record<Pool, Map<string, number>> = {
    joint: fill('joint', (id) => need.get(id) ?? 0).given,
    p1: new Map(),
    p2: new Map(),
  };
  /** What a joint item still needs after joint savings. */
  const rest = (id: string) => (need.get(id) ?? 0) - (given.joint.get(id) ?? 0);

  if (split) {
    const caps = { p1: new Map<string, number>(), p2: new Map<string, number>() };
    const room = (pool: 'p1' | 'p2') => (id: string) =>
      Math.min(
        owner.get(id) === 'joint' ? rest(id) : (need.get(id) ?? 0),
        caps[pool].get(id) ?? Number.POSITIVE_INFINITY,
      );
    for (let round = 0; round < 50; round++) {
      const one = fill('p1', room('p1'));
      const two = fill('p2', room('p2'));
      given.p1 = one.given;
      given.p2 = two.given;
      let changed = false;
      for (const { id } of lists.joint) {
        const r = rest(id);
        const x = one.before.get(id) ?? 0;
        const y = two.before.get(id) ?? 0;
        const shared = Math.min(x, r) + Math.min(y, r) > r;
        const capOne = shared ? Math.floor((r * x) / (x + y)) : undefined;
        const capTwo = shared && capOne !== undefined ? r - capOne : undefined;
        if (caps.p1.get(id) !== capOne || caps.p2.get(id) !== capTwo) {
          changed = true;
          if (capOne === undefined || capTwo === undefined) {
            caps.p1.delete(id);
            caps.p2.delete(id);
          } else {
            caps.p1.set(id, capOne);
            caps.p2.set(id, capTwo);
          }
        }
      }
      if (!changed) break;
    }
  }

  const byDate = new Map(all.map((p) => [p.id, neededBy(p.data)]));
  const names = new Map(all.map((p) => [p.id, p.data.name]));
  const ordered = [
    ...lists.joint,
    ...lists.p1.filter((p) => owner.get(p.id) === 'p1'),
    ...lists.p2.filter((p) => owner.get(p.id) === 'p2'),
  ];
  const items: Funded[] = [];
  for (const { id, data } of ordered) {
    const needCents = need.get(id);
    if (needCents === undefined) continue;
    const byPool = {
      joint: given.joint.get(id) ?? 0,
      p1: given.p1.get(id) ?? 0,
      p2: given.p2.get(id) ?? 0,
    };
    const coveredCents = Math.min(needCents, byPool.joint + byPool.p1 + byPool.p2);
    const shortCents = needCents - coveredCents;
    const by = neededBy(data);
    const months = by ? monthsLeft(today, by) : null;
    const laterAhead: Partial<Record<Pool, string[]>> = {};
    if (by !== null && shortCents > 0) {
      for (const pool of POOLS) {
        const at = lists[pool].findIndex((p) => p.id === id);
        if (at === -1) continue;
        const later = lists[pool]
          .slice(0, at)
          .filter((p) => {
            const when = byDate.get(p.id) ?? null;
            return (
              (given[pool].get(p.id) ?? 0) > 0 &&
              !emergency.has(p.id) &&
              (when === null || when > by)
            );
          })
          .map((p) => names.get(p.id) ?? '');
        if (later.length > 0) laterAhead[pool] = later;
      }
    }
    items.push({
      id,
      type: data.type,
      name: data.name,
      owner: owner.get(id) ?? 'joint',
      by,
      needCents,
      coveredCents,
      byPool,
      shortCents,
      monthsLeft: months,
      perMonthCents: months === null ? null : shortCents === 0 ? 0 : Math.ceil(shortCents / months),
      laterAhead,
    });
  }

  const sum = (m: ReadonlyMap<string, number>) => [...m.values()].reduce((s, c) => s + c, 0);
  const poolPlan = (pool: Pool): PoolPlan => ({
    pool,
    poolCents: held[pool],
    savingsAccounts: counted[pool],
    ranked: lists[pool],
    spareCents: held[pool] - sum(given[pool]),
    perMonthCents: items
      .filter((i) => i.owner === pool)
      .reduce((s, i) => s + (i.perMonthCents ?? 0), 0),
  });
  const pools = { joint: poolPlan('joint'), p1: poolPlan('p1'), p2: poolPlan('p2') };
  return {
    split,
    pools,
    items,
    poolCents: held.joint + held.p1 + held.p2,
    savingsAccounts: counted.joint + counted.p1 + counted.p2,
    spareCents: pools.joint.spareCents + pools.p1.spareCents + pools.p2.spareCents,
    perMonthCents: items.reduce((s, i) => s + (i.perMonthCents ?? 0), 0),
    unknown,
  };
}

/** `from`'s day of the month in `month`, clamped to its last day (the 31st becomes Feb 28). */
function sameDayIn(month: string, from: string): string {
  const day = Math.min(Number(from.slice(8, 10)), daysInMonth(month));
  return `${month}-${String(day).padStart(2, '0')}`;
}

export interface Arrival {
  id: string;
  name: string;
  date: string;
  amountCents: number;
}

/** Each date of an active expected income or cost in the next 12 months, soonest first, and the total. */
function arrivals(
  plans: readonly { id: string; data: PlanRecord }[],
  today: string,
  type: 'income' | 'cost',
): { items: Arrival[]; totalCents: number } {
  const end = `${addMonths(today.slice(0, 7), 12)}${today.slice(7)}`;
  const items: Arrival[] = [];
  for (const { id, data } of plans) {
    if (data.type !== 'income' && data.type !== 'cost') continue;
    if (data.type !== type || data.status !== 'active') continue;
    const step = CADENCE_MONTHS[data.cadence];
    for (let i = 0, date = data.date; date < end; i++) {
      if (date >= today) items.push({ id, name: data.name, date, amountCents: data.amountCents });
      if (step === 0 || i > 400) break;
      date = sameDayIn(addMonths(data.date.slice(0, 7), step * (i + 1)), data.date);
    }
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  return { items, totalCents: items.reduce((s, x) => s + x.amountCents, 0) };
}

/** Each arrival of active expected income in the next 12 months, soonest first, and the total. */
export const expectedIncome = (plans: readonly { id: string; data: PlanRecord }[], today: string) =>
  arrivals(plans, today, 'income');

/** Each due date of active expected costs in the next 12 months, soonest first, and the total. */
export const expectedCosts = (plans: readonly { id: string; data: PlanRecord }[], today: string) =>
  arrivals(plans, today, 'cost');

const LONG_DATE = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const LONG_MONTH = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "2027-06-15" → "June 15, 2027". */
export const longDate = (date: string) => LONG_DATE.format(new Date(`${date}T12:00:00Z`));
/** "2028-06" → "June 2028". */
export const longMonth = (month: string) => LONG_MONTH.format(new Date(`${month}-15T12:00:00Z`));
