/**
 * The edit sheet for one transaction: category, notes and split, plus "Make a rule". Slides up on
 * open (still when reduced motion is on). Keeps what was typed if saving fails.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { categoryIndex, categoryOf } from '../../lib/categories';
import { formatDay } from '../../lib/dates';
import type { DataResponse } from '../../lib/dataSchemas';
import { formatCents, parseDollarsInput } from '../../lib/money';
import { leftToAssign, splitProblem, toStoredSplit, type SplitDraftPart } from '../../lib/split';
import type { TxnRow } from '../../lib/txnFilter';
import { api, ApiError } from '../../app/api';
import { Button, Problem } from '../../app/ui';

interface PartText {
  category: string;
  text: string;
}

const centsOrNull = (text: string) => (text.trim() === '' ? null : parseDollarsInput(text));

export function EditSheet({
  row,
  data,
  onClose,
  onSaved,
}: {
  row: TxnRow;
  data: DataResponse;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { plaid, user } = row.data;
  const cats = categoryIndex(data.categories);
  const plaidName = plaid.category ? cats.get(plaid.category).name : 'Other';
  const [category, setCategory] = useState(user.category ?? '');
  const [notes, setNotes] = useState(user.notes ?? '');
  const [splitting, setSplitting] = useState(user.split !== undefined);
  const [parts, setParts] = useState<PartText[]>(
    user.split?.map((p) => ({
      category: p.category,
      text: formatCents(Math.abs(p.cents), { sign: 'never' }).replace('$', ''),
    })) ?? [
      { category: categoryOf(row.data), text: '' },
      { category: categoryOf(row.data), text: '' },
    ],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const titleId = useId();
  const ids = { category: useId(), notes: useId() };
  const headingRef = useRef<HTMLHeadingElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      // Keep Tab and Shift+Tab cycling through the sheet's own controls while it is open.
      if (e.key !== 'Tab' || !dialogRef.current) return;
      const focusable = [
        ...dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), select, input, textarea, [tabindex="0"]',
        ),
      ];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      const active = document.activeElement;
      const inside = dialogRef.current.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const drafts: SplitDraftPart[] = parts.map((p) => ({
    category: p.category,
    cents: centsOrNull(p.text),
  }));
  const left = leftToAssign(plaid.cents, drafts);
  const title = plaid.merchant ?? plaid.name;

  async function save() {
    setProblem(null);
    if (splitting) {
      const issue = splitProblem(plaid.cents, drafts);
      if (issue) {
        setProblem(issue);
        return;
      }
    }
    setSaving(true);
    try {
      await api('/api/edit/txn', {
        body: {
          id: row.id,
          category: category === '' ? null : category,
          notes: notes.trim() === '' ? null : notes,
          split: splitting ? toStoredSplit(plaid.cents, drafts) : null,
        },
      });
      onSaved();
      onClose();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function makeRule() {
    if (category === '') return;
    setProblem(null);
    try {
      await api('/api/edit/rule-create', {
        body: plaid.merchant
          ? { field: 'merchant', op: 'equals', text: plaid.merchant, category }
          : { field: 'description', op: 'contains', text: plaid.name, category },
      });
      setNotice(`Rule saved. New charges from ${title} will go to ${cats.get(category).name}.`);
      onSaved();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving the rule failed. Try again.');
    }
  }

  const field =
    'mt-1 block min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';
  const spending = data.categories.filter((c) => c.kind === 'spending' || c.key === category);

  return (
    <div className="fixed inset-0 z-20 flex items-end justify-center md:items-center">
      <button
        type="button"
        aria-label="Close"
        className="absolute inset-0 bg-ink/40"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="sheet-in relative max-h-[90dvh] w-full max-w-160 overflow-y-auto rounded-t-xl bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] md:rounded-xl"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-lead font-semibold">
            {title}
          </h2>
          <p className="tabular shrink-0 text-lead font-semibold">
            {formatCents(plaid.cents, { sign: 'always' })}
          </p>
        </div>
        <p className="text-small text-ink-2">
          {formatDay(plaid.date)}
          {plaid.pending && ', pending'}. {plaid.name}
        </p>

        <div className="mt-5 flex flex-col gap-5">
          {!splitting && (
            <div>
              <label htmlFor={ids.category} className="font-semibold">
                Category
              </label>
              <select
                id={ids.category}
                className={field}
                value={category}
                onChange={(e) => {
                  setCategory(e.target.value);
                }}
              >
                <option value="">{plaidName} (from the bank)</option>
                {data.categories.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {splitting ? (
            <fieldset className="flex flex-col gap-3">
              <legend className="font-semibold">Split this charge</legend>
              {parts.map((p, i) => (
                <div key={i} className="flex items-end gap-2">
                  <label className="flex-1">
                    <span className="sr-only">Part {i + 1} category</span>
                    <select
                      className={field}
                      value={p.category}
                      onChange={(e) => {
                        setParts(
                          parts.map((x, j) => (j === i ? { ...x, category: e.target.value } : x)),
                        );
                      }}
                    >
                      {spending.map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="w-32">
                    <span className="sr-only">Part {i + 1} amount</span>
                    <input
                      className={`${field} tabular text-right`}
                      inputMode="decimal"
                      placeholder="0.00"
                      value={p.text}
                      onChange={(e) => {
                        setParts(
                          parts.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)),
                        );
                      }}
                    />
                  </label>
                  {parts.length > 2 && (
                    <Button
                      kind="subtle"
                      aria-label={`Remove part ${String(i + 1)}`}
                      onClick={() => {
                        setParts(parts.filter((_, j) => j !== i));
                      }}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              ))}
              <p
                className={`tabular ${left === 0 ? 'text-pine' : 'text-ink-2'}`}
                aria-live="polite"
              >
                Left to assign: {formatCents(Math.abs(left))}
                {left < 0 && ' too much'}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button
                  kind="quiet"
                  onClick={() => {
                    setParts([...parts, { category: categoryOf(row.data), text: '' }]);
                  }}
                >
                  Add a part
                </Button>
                <Button
                  kind="subtle"
                  onClick={() => {
                    setSplitting(false);
                  }}
                >
                  Don&apos;t split
                </Button>
              </div>
            </fieldset>
          ) : (
            <Button
              kind="quiet"
              className="self-start"
              onClick={() => {
                setSplitting(true);
              }}
            >
              Split this charge
            </Button>
          )}

          <div>
            <label htmlFor={ids.notes} className="font-semibold">
              Notes
            </label>
            <textarea
              id={ids.notes}
              className={`${field} min-h-20 py-2`}
              maxLength={500}
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
              }}
            />
          </div>

          <div role="status" aria-live="polite">
            {notice && <p className="text-pine">{notice}</p>}
          </div>
          {problem && (
            <div role="alert">
              <Problem>{problem}</Problem>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <Button disabled={saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
            <Button kind="quiet" onClick={onClose}>
              Cancel
            </Button>
          </div>
          {!splitting && category !== '' && (
            <Button kind="quiet" className="self-start" onClick={() => void makeRule()}>
              Make a rule for {title}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
