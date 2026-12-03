/**
 * Add or edit one plan: a goal, a 0% APR promotion, expected income or an expected cost. Fields
 * change with the type. Goals don't ask what's saved for them (savings are shared out by deadline); promotions start
 * from the card, whose balance is used unless only part of it is on the offer. Typed text is kept if saving fails. Deleting asks twice; marking a plan done or cancelled
 * moves it to "Done and cancelled" instead.
 */
import { useId, useState, type ReactNode } from 'react';
import type { Category } from '../../lib/categories';
import type { People } from '../../lib/commonSchemas';
import type { AccountRow } from '../../lib/dataSchemas';
import { formatCents, parseDollarsInput } from '../../lib/money';
import {
  CADENCES,
  GOAL_KINDS,
  planInputSchema,
  type GoalKind,
  type PlanInput,
  type PlanRecord,
} from '../../lib/plans';
import { api, ApiError } from '../../app/api';
import { Button, Problem } from '../../app/ui';

export type PlanType = PlanRecord['type'];

const field = 'min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink';
const dollars = (cents: number | undefined) =>
  cents === undefined ? '' : formatCents(cents, { sign: 'never' }).replace(/^\$/, '');

function Labeled({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {hint && <p className="text-small text-ink-2">{hint}</p>}
      {children}
    </div>
  );
}

export function PlanForm({
  type,
  existing,
  people,
  accounts,
  categories,
  thisMonth,
  onDone,
}: {
  type: PlanType;
  /** The plan being edited (its id and record), or null to add one. */
  existing: { id: string; data: PlanRecord } | null;
  people: People | null;
  accounts: readonly AccountRow[];
  /** For an expected cost's category: the spending ones are offered. */
  categories: readonly Category[];
  thisMonth: string;
  onDone: (saved: boolean) => void;
}) {
  const p = existing?.data;
  const dated = p?.type === 'income' || p?.type === 'cost' ? p : undefined;
  const [v, setV] = useState({
    name: p?.name ?? '',
    notes: p?.notes ?? '',
    owner: p?.owner ?? '',
    status: p?.status ?? 'active',
    kind: p?.type === 'goal' ? p.kind : 'house',
    target: dollars(p?.type === 'goal' ? p.targetCents : undefined),
    targetMonth: p?.type === 'goal' ? (p.targetMonth ?? '') : '',
    aim: p?.type === 'goal' ? (p.aim ?? '') : '',
    accountId: p?.type === 'promo' ? (p.accountId ?? '') : '',
    balance: dollars(p?.type === 'promo' ? p.balanceCents : undefined),
    /** With a card: only part of its balance is on the offer, so it's typed. */
    partOfCard: p?.type === 'promo' && p.accountId !== undefined && p.balanceCents !== undefined,
    endDate: p?.type === 'promo' ? p.endDate : '',
    minimum: dollars(p?.type === 'promo' ? p.minimumCents : undefined),
    amount: dollars(dated?.amountCents),
    date: dated?.date ?? '',
    cadence: dated?.cadence ?? 'once',
    // A category deleted since (normally moved with it) starts as Not set rather than unseen.
    category:
      p?.type === 'cost' && categories.some((c) => c.key === p.category && c.kind === 'spending')
        ? (p.category ?? '')
        : '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = useId();
  const ids = (k: string) => `${id}-${k}`;
  const set = (patch: Partial<typeof v>) => {
    setV({ ...v, ...patch });
  };

  /** The plan to send, or a message about the first thing to fix. */
  function build(): PlanInput | string {
    const common = {
      name: v.name.trim(),
      status: v.status,
      ...(v.notes.trim() ? { notes: v.notes.trim() } : {}),
      ...(v.owner ? { owner: v.owner } : {}),
    };
    if (!common.name) return 'Give it a name.';
    const money = (text: string, what: string, required: boolean): number | null | string => {
      if (!text.trim()) return required ? `Enter ${what}.` : null;
      const cents = parseDollarsInput(text);
      return cents ?? `Check ${what}: use a plain amount like 1200 or 1,200.50.`;
    };
    let plan: unknown;
    if (type === 'goal') {
      const target = money(v.target, 'the target', true);
      if (typeof target === 'string') return target;
      plan = {
        ...common,
        type,
        kind: v.kind,
        targetCents: target,
        ...(v.targetMonth ? { targetMonth: v.targetMonth } : {}),
        ...(!v.targetMonth && v.aim.trim() ? { aim: v.aim.trim() } : {}),
      };
    } else if (type === 'promo') {
      // With a card, its balance is used unless only part of it is on the offer.
      const typed = !v.accountId || v.partOfCard;
      const balance = typed ? money(v.balance, 'the balance on the promotion', true) : null;
      if (typeof balance === 'string') return balance;
      const minimum = money(v.minimum, 'the minimum payment', false);
      if (typeof minimum === 'string') return minimum;
      if (!v.endDate) return 'Enter the date the 0% rate ends.';
      plan = {
        ...common,
        type,
        ...(balance !== null ? { balanceCents: balance } : {}),
        endDate: v.endDate,
        ...(minimum !== null ? { minimumCents: minimum } : {}),
        ...(v.accountId ? { accountId: v.accountId } : {}),
      };
    } else {
      const amount = money(v.amount, 'the amount', true);
      if (typeof amount === 'string') return amount;
      if (!v.date) return type === 'income' ? 'Enter when it arrives.' : "Enter when it's due.";
      plan = {
        ...common,
        type,
        amountCents: amount,
        date: v.date,
        cadence: v.cadence,
        ...(type === 'cost' && v.category ? { category: v.category } : {}),
      };
    }
    const parsed = planInputSchema.safeParse(plan);
    return parsed.success ? parsed.data : 'Some fields are out of range. Check the amounts.';
  }

  async function save() {
    const plan = build();
    if (typeof plan === 'string') {
      setProblem(plan);
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/plan-save', { body: existing ? { id: existing.id, plan } : { plan } });
      onDone(true);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setSaving(true);
    try {
      await api('/api/edit/plan-delete', { body: { id: existing.id } });
      onDone(true);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Deleting failed. Try again.');
      setSaving(false);
    }
  }

  const years = Array.from({ length: 16 }, (_, i) => String(Number(thisMonth.slice(0, 4)) + i));
  const monthOptions = years.flatMap((y) =>
    Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`).filter(
      (m) => m >= thisMonth,
    ),
  );
  const monthLabel = (m: string) =>
    new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const cards = accounts.filter(
    (a) => !a.closed && (a.plaid.type === 'credit' || a.plaid.type === 'loan'),
  );
  const accountName = (a: AccountRow) =>
    `${a.plaid.name}${a.plaid.mask ? ` ending ${a.plaid.mask}` : ''}`;
  const heading = existing
    ? `Edit ${existing.data.name}`
    : type === 'goal'
      ? 'New goal'
      : type === 'promo'
        ? 'New 0% APR promotion'
        : type === 'income'
          ? 'New expected income'
          : 'New expected cost';
  const spending = categories.filter((c) => c.kind === 'spending');

  return (
    <form
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-lead font-semibold">{heading}</p>
      <Labeled
        id={ids('name')}
        label="Name"
        hint={
          type === 'goal'
            ? 'For example: House down payment'
            : type === 'promo'
              ? 'For example: Citi card 0% APR'
              : type === 'income'
                ? 'For example: Year-end bonus'
                : 'For example: Car insurance'
        }
      >
        <input
          id={ids('name')}
          className={field}
          maxLength={80}
          value={v.name}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
      </Labeled>

      {type === 'goal' && (
        <>
          <Labeled id={ids('kind')} label="Kind">
            <select
              id={ids('kind')}
              className={field}
              value={v.kind}
              onChange={(e) => {
                set({ kind: e.target.value as GoalKind });
              }}
            >
              {Object.entries(GOAL_KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Labeled>
          <Labeled id={ids('target')} label="Target ($)">
            <input
              id={ids('target')}
              inputMode="decimal"
              className={`${field} tabular`}
              value={v.target}
              onChange={(e) => {
                set({ target: e.target.value });
              }}
            />
          </Labeled>
          <Labeled id={ids('targetMonth')} label="Target month">
            <select
              id={ids('targetMonth')}
              className={field}
              value={v.targetMonth}
              onChange={(e) => {
                set({ targetMonth: e.target.value });
              }}
            >
              <option value="">No date yet</option>
              {monthOptions.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
          </Labeled>
          {!v.targetMonth && (
            <Labeled id={ids('aim')} label="Rough aim (optional)" hint="For example: spring 2028">
              <input
                id={ids('aim')}
                className={field}
                maxLength={60}
                value={v.aim}
                onChange={(e) => {
                  set({ aim: e.target.value });
                }}
              />
            </Labeled>
          )}
        </>
      )}

      {type === 'promo' && (
        <>
          <Labeled
            id={ids('account')}
            label="Card"
            hint="Its balance is used and stays up to date."
          >
            <select
              id={ids('account')}
              className={field}
              value={v.accountId}
              onChange={(e) => {
                set({ accountId: e.target.value });
              }}
            >
              <option value="">Not linked: I'll type the balance</option>
              {cards.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountName(a)}
                </option>
              ))}
            </select>
          </Labeled>
          {v.accountId && (
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                className="size-5 accent-cobalt"
                checked={v.partOfCard}
                onChange={(e) => {
                  set({ partOfCard: e.target.checked });
                }}
              />
              Only part of the card&apos;s balance is on the 0% offer
            </label>
          )}
          {(!v.accountId || v.partOfCard) && (
            <Labeled
              id={ids('balance')}
              label={v.accountId ? 'Balance on the 0% offer ($)' : 'Balance on the promotion ($)'}
            >
              <input
                id={ids('balance')}
                inputMode="decimal"
                className={`${field} tabular`}
                value={v.balance}
                onChange={(e) => {
                  set({ balance: e.target.value });
                }}
              />
            </Labeled>
          )}
          <Labeled id={ids('endDate')} label="0% rate ends on">
            <input
              id={ids('endDate')}
              type="date"
              className={field}
              value={v.endDate}
              onChange={(e) => {
                set({ endDate: e.target.value });
              }}
            />
          </Labeled>
          <Labeled id={ids('minimum')} label="Minimum payment ($, optional)">
            <input
              id={ids('minimum')}
              inputMode="decimal"
              className={`${field} tabular`}
              value={v.minimum}
              onChange={(e) => {
                set({ minimum: e.target.value });
              }}
            />
          </Labeled>
        </>
      )}

      {(type === 'income' || type === 'cost') && (
        <>
          <Labeled id={ids('amount')} label="Amount ($)">
            <input
              id={ids('amount')}
              inputMode="decimal"
              className={`${field} tabular`}
              value={v.amount}
              onChange={(e) => {
                set({ amount: e.target.value });
              }}
            />
          </Labeled>
          <Labeled
            id={ids('date')}
            label={
              type === 'income'
                ? v.cadence === 'once'
                  ? 'Arrives on'
                  : 'Next arrives on'
                : v.cadence === 'once'
                  ? 'Due on'
                  : 'Next due on'
            }
          >
            <input
              id={ids('date')}
              type="date"
              className={field}
              value={v.date}
              onChange={(e) => {
                set({ date: e.target.value });
              }}
            />
          </Labeled>
          <Labeled id={ids('cadence')} label="Repeats">
            <select
              id={ids('cadence')}
              className={field}
              value={v.cadence}
              onChange={(e) => {
                set({ cadence: e.target.value as typeof v.cadence });
              }}
            >
              {Object.entries(CADENCES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </Labeled>
          {type === 'cost' && (
            <Labeled
              id={ids('category')}
              label="Category (optional)"
              hint="The budget line it comes out of."
            >
              <select
                id={ids('category')}
                className={field}
                value={v.category}
                onChange={(e) => {
                  set({ category: e.target.value });
                }}
              >
                <option value="">Not set</option>
                {spending.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Labeled>
          )}
        </>
      )}

      {people && (
        <Labeled id={ids('owner')} label="Whose">
          <select
            id={ids('owner')}
            className={field}
            value={v.owner}
            onChange={(e) => {
              set({ owner: e.target.value });
            }}
          >
            <option value="">Not set</option>
            <option value="p1">{people.p1}</option>
            <option value="p2">{people.p2}</option>
            <option value="joint">Joint</option>
          </select>
        </Labeled>
      )}
      <Labeled id={ids('notes')} label="Notes (optional)">
        <textarea
          id={ids('notes')}
          className={`${field} min-h-20 py-2`}
          maxLength={500}
          value={v.notes}
          onChange={(e) => {
            set({ notes: e.target.value });
          }}
        />
      </Labeled>
      {existing && (
        <Labeled id={ids('status')} label="Status">
          <select
            id={ids('status')}
            className={field}
            value={v.status}
            onChange={(e) => {
              set({ status: e.target.value as typeof v.status });
            }}
          >
            <option value="active">Active</option>
            <option value="done">Done</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </Labeled>
      )}

      {problem && <Problem>{problem}</Problem>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className="px-4" disabled={saving}>
          Save
        </Button>
        <Button
          kind="quiet"
          className="px-4"
          disabled={saving}
          onClick={() => {
            onDone(false);
          }}
        >
          Cancel
        </Button>
        {existing &&
          (confirmDelete ? (
            <Button kind="danger" className="px-4" disabled={saving} onClick={() => void remove()}>
              Delete for good
            </Button>
          ) : (
            <Button
              kind="subtle"
              className="px-4"
              onClick={() => {
                setConfirmDelete(true);
              }}
            >
              Delete
            </Button>
          ))}
      </div>
    </form>
  );
}
