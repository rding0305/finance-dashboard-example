/**
 * Add or update an account typed in by hand: a lender Plaid can't reach (a student loan servicer),
 * or any balance to count in net worth. Updating it is how its balance stays current. Typed text is
 * kept if saving fails; removing asks twice.
 */
import { useId, useState, type ReactNode } from 'react';
import type { People } from '../../lib/commonSchemas';
import type { AccountRow } from '../../lib/dataSchemas';
import { MANUAL_KINDS, manualSaveSchema, type ManualKind } from '../../lib/editSchemas';
import { kindOf, parseRate } from '../../lib/manual';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { api, ApiError } from '../../app/api';
import { Button, Problem } from '../../app/ui';

const field = 'min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink';
const dollars = (cents: number | undefined) =>
  cents === undefined ? '' : formatCents(cents, { sign: 'never' }).replace(/^\$/, '');

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      {children}
    </div>
  );
}

export function ManualForm({
  existing,
  people,
  onDone,
}: {
  existing: AccountRow | null;
  people: People | null;
  onDone: (saved: boolean) => void;
}) {
  const [v, setV] = useState({
    name: existing?.plaid.name ?? '',
    kind: existing ? kindOf(existing) : 'student',
    balance: dollars(existing?.plaid.currentCents ?? undefined),
    rate: existing?.manual?.aprBps === undefined ? '' : String(existing.manual.aprBps / 100),
    minimum: dollars(existing?.manual?.minimumCents),
    dueDay: existing?.manual?.dueDay === undefined ? '' : String(existing.manual.dueDay),
    owner: existing?.user.owner ?? '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = useId();
  const ids = (k: string) => `${id}-${k}`;
  const set = (patch: Partial<typeof v>) => {
    setV({ ...v, ...patch });
  };
  const owes = MANUAL_KINDS[v.kind].type === 'loan' || MANUAL_KINDS[v.kind].type === 'credit';

  async function save() {
    const balance = parseDollarsInput(v.balance);
    const rate = v.rate.trim() ? parseRate(v.rate) : undefined;
    const minimum = v.minimum.trim() ? parseDollarsInput(v.minimum) : undefined;
    const issue = !v.name.trim()
      ? 'Give it a name, like the lender.'
      : balance === null
        ? 'Enter the balance as a plain amount, like 23456.78.'
        : rate === null
          ? 'Enter the interest rate as a percent, like 5.45.'
          : minimum === null
            ? 'Enter the monthly payment as a plain amount.'
            : null;
    if (issue !== null || balance === null || rate === null || minimum === null) {
      setProblem(issue);
      return;
    }
    const body = manualSaveSchema.safeParse({
      ...(existing ? { id: existing.id } : {}),
      name: v.name.trim(),
      kind: v.kind,
      balanceCents: balance,
      ...(rate === undefined ? {} : { aprBps: rate }),
      ...(minimum === undefined ? {} : { minimumCents: minimum }),
      ...(v.dueDay ? { dueDay: Number(v.dueDay) } : {}),
      owner: v.owner === '' ? null : v.owner,
    });
    if (!body.success) {
      setProblem('Some amounts are out of range. Check them.');
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/manual-save', { body: body.data });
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
      await api('/api/edit/manual-delete', { body: { id: existing.id } });
      onDone(true);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Removing failed. Try again.');
      setSaving(false);
    }
  }

  const heading = existing ? `Update ${existing.plaid.name}` : 'Add an account by hand';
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
      <Labeled id={ids('name')} label="Name">
        <input
          id={ids('name')}
          className={field}
          maxLength={80}
          placeholder="For example: Edfinancial student loans"
          value={v.name}
          onChange={(e) => {
            set({ name: e.target.value });
          }}
        />
      </Labeled>
      <Labeled id={ids('kind')} label="Kind">
        <select
          id={ids('kind')}
          className={field}
          value={v.kind}
          onChange={(e) => {
            set({ kind: e.target.value as ManualKind });
          }}
        >
          {(Object.keys(MANUAL_KINDS) as ManualKind[]).map((k) => (
            <option key={k} value={k}>
              {MANUAL_KINDS[k].label}
            </option>
          ))}
        </select>
      </Labeled>
      <Labeled id={ids('balance')} label={owes ? 'Balance owed today ($)' : 'Balance today ($)'}>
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
      {owes && (
        <>
          <Labeled id={ids('rate')} label="Interest rate (%, optional)">
            <input
              id={ids('rate')}
              inputMode="decimal"
              className={`${field} tabular`}
              value={v.rate}
              onChange={(e) => {
                set({ rate: e.target.value });
              }}
            />
          </Labeled>
          <Labeled id={ids('minimum')} label="Monthly payment ($, optional)">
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
          <Labeled id={ids('due')} label="Due each month on (optional)">
            <select
              id={ids('due')}
              className={field}
              value={v.dueDay}
              onChange={(e) => {
                set({ dueDay: e.target.value });
              }}
            >
              <option value="">Not set</option>
              {Array.from({ length: 31 }, (_, i) => String(i + 1)).map((d) => (
                <option key={d} value={d}>
                  Day {d}
                </option>
              ))}
            </select>
          </Labeled>
        </>
      )}
      {people && (
        <Labeled id={ids('owner')} label="Whose account">
          <select
            id={ids('owner')}
            className={field}
            value={v.owner}
            onChange={(e) => {
              set({ owner: e.target.value });
            }}
          >
            <option value="">Not set yet</option>
            <option value="p1">{people.p1}</option>
            <option value="p2">{people.p2}</option>
            <option value="joint">Joint</option>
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
              Remove for good
            </Button>
          ) : (
            <Button
              kind="subtle"
              className="px-4"
              onClick={() => {
                setConfirmDelete(true);
              }}
            >
              Remove
            </Button>
          ))}
      </div>
    </form>
  );
}
