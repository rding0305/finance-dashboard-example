/**
 * Add or edit one Log entry: what kind of thing happened, when, an optional amount, what it was in
 * your own words, and whose it is. Typed text is kept if saving fails; deleting asks twice.
 */
import { useId, useState } from 'react';
import type { People } from '../../lib/commonSchemas';
import { LOG_TYPES, logInputSchema, TIMELINE_LOG_TYPES, type LogRecord } from '../../lib/log';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { api, ApiError } from '../../app/api';
import { Button, Problem } from '../../app/ui';

const field = 'min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

export function LogForm({
  existing,
  defaultDate,
  people,
  onDone,
}: {
  existing: { id: string; data: LogRecord } | null;
  defaultDate: string;
  people: People | null;
  onDone: (saved: boolean) => void;
}) {
  const e = existing?.data;
  const [v, setV] = useState({
    type: e?.type ?? 'note',
    date: e?.date ?? defaultDate,
    amount:
      e?.amountCents === undefined
        ? ''
        : formatCents(e.amountCents, { sign: 'never' }).replace(/^\$/, ''),
    text: e?.text ?? '',
    owner: e?.owner ?? '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const id = useId();
  const ids = {
    kind: `${id}-kind`,
    date: `${id}-date`,
    amount: `${id}-amount`,
    text: `${id}-text`,
    owner: `${id}-owner`,
  };
  const set = (patch: Partial<typeof v>) => {
    setV({ ...v, ...patch });
  };
  const withAmount = v.type === 'income' || v.type === 'purchase';

  async function save() {
    const amount = withAmount && v.amount.trim() ? parseDollarsInput(v.amount) : undefined;
    if (amount === null) {
      setProblem('Enter the amount as a plain number, like 6000 or 1,250.50.');
      return;
    }
    const parsed = logInputSchema.safeParse({
      type: v.type,
      date: v.date,
      text: v.text.trim(),
      ...(amount === undefined ? {} : { amountCents: amount }),
      ...(v.owner ? { owner: v.owner } : {}),
    });
    if (!parsed.success) {
      setProblem(
        !v.text.trim() ? 'Write what happened.' : !v.date ? 'Pick the date.' : 'Check the fields.',
      );
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      await api('/api/edit/log-save', {
        body: existing ? { id: existing.id, entry: parsed.data } : { entry: parsed.data },
      });
      onDone(true);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Saving failed. Try again.');
      setSaving(false);
    }
  }

  async function remove() {
    if (!existing) return;
    setSaving(true);
    try {
      await api('/api/edit/log-delete', { body: { id: existing.id } });
      onDone(true);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'Deleting failed. Try again.');
      setSaving(false);
    }
  }

  const heading = existing ? 'Edit log entry' : 'Add to the log';
  return (
    <form
      aria-label={heading}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        void save();
      }}
    >
      <p className="text-lead font-semibold">{heading}</p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">What kind</legend>
        <div className="flex flex-wrap gap-2">
          {TIMELINE_LOG_TYPES.map((t) => (
            <label
              key={t}
              className={[
                'flex min-h-11 cursor-pointer items-center rounded-full px-4 text-small',
                'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cobalt',
                v.type === t ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
              ].join(' ')}
            >
              <input
                type="radio"
                name={ids.kind}
                value={t}
                className="sr-only"
                checked={v.type === t}
                onChange={() => {
                  set({ type: t });
                }}
              />
              {LOG_TYPES[t]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <label htmlFor={ids.date} className="flex flex-col gap-1 font-semibold">
          Date
          <input
            id={ids.date}
            type="date"
            className={field}
            value={v.date}
            onChange={(ev) => {
              set({ date: ev.target.value });
            }}
          />
        </label>
        {withAmount && (
          <label htmlFor={ids.amount} className="flex flex-col gap-1 font-semibold">
            {v.type === 'income' ? 'Amount ($ a year, optional)' : 'Amount ($, optional)'}
            <input
              id={ids.amount}
              inputMode="decimal"
              className={`${field} tabular`}
              value={v.amount}
              onChange={(ev) => {
                set({ amount: ev.target.value });
              }}
            />
          </label>
        )}
      </div>
      <label htmlFor={ids.text} className="flex flex-col gap-1 font-semibold">
        In your words
        <textarea
          id={ids.text}
          className={`${field} min-h-24 py-2 font-normal`}
          maxLength={500}
          placeholder="What happened, and why it matters for your money"
          value={v.text}
          onChange={(ev) => {
            set({ text: ev.target.value });
          }}
        />
      </label>
      {people && (
        <label htmlFor={ids.owner} className="flex flex-col gap-1 font-semibold">
          Whose
          <select
            id={ids.owner}
            className={field}
            value={v.owner}
            onChange={(ev) => {
              set({ owner: ev.target.value });
            }}
          >
            <option value="">Both of us</option>
            <option value="p1">{people.p1}</option>
            <option value="p2">{people.p2}</option>
          </select>
        </label>
      )}
      {problem && <Problem>{problem}</Problem>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className="px-4" disabled={saving}>
          {existing ? 'Save' : 'Add to log'}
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
