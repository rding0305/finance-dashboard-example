/**
 * Target allocation: buckets you set up (a name, a target share, the tickers in it, and at most
 * one bucket taking everything else), kept in this browser on this device. Shows each bucket's
 * share of what the lots are worth now against its target, as two stacked bars and a table, and
 * what a next contribution would do if it all went to the bucket furthest below target. A stock
 * you name as held apart is in no bucket and is left out of every share. Your own targets and
 * plain arithmetic: nothing is suggested, saved to the server or changed in any lot.
 */
import { useId, useState } from 'react';
import {
  allocate,
  DEFAULT_CONTRIBUTION_CENTS,
  MAX_APART,
  MAX_BUCKET_NAME,
  MAX_BUCKETS,
  setupProblems,
  UNASSIGNED_ID,
  withContribution,
  type Allocation as AllocationResult,
  type Bucket,
  type BucketRow,
  type Holding,
} from '../../lib/allocation';
import { tickerSchema } from '../../lib/shares';
import { Button, Problem, Section } from '../../app/ui';
import { readAllocation, writeSetup } from './allocationSetup';
import { money, percent, signed } from './format';

/** Fills by place in the setup, so a bucket keeps its colour; gray for stocks in no bucket. */
const FILLS = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
] as const;
const fillFor = (buckets: readonly Bucket[], id: string) =>
  id === UNASSIGNED_ID ? 'bg-ink-2' : (FILLS[buckets.findIndex((b) => b.id === id)] ?? 'bg-ink-2');

const field = 'min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink';

/** A share as "30.0%"; drift signed, as "−12.4%". */
const share = (bps: number) => percent(bps, false);

/** One bar of segments, each as wide as its share; a 2px gap between them. */
function StackedBar({
  label,
  segments,
}: {
  label: string;
  segments: { id: string; name: string; bps: number; fill: string }[];
}) {
  const shown = segments.filter((s) => s.bps > 0);
  const description = shown.map((s) => `${s.name} ${share(s.bps)}`).join(', ');
  return (
    <div className="grid grid-cols-[4.5rem_1fr] items-center gap-3">
      <span className="text-small text-ink-2">{label}</span>
      <div
        role="img"
        aria-label={`${label}: ${description || 'nothing yet'}`}
        className="flex h-4 gap-0.5 overflow-hidden rounded bg-mist"
      >
        {shown.map((s) => (
          <span
            key={s.id}
            title={`${s.name}: ${share(s.bps)}`}
            className={`${s.fill} h-full`}
            style={{ width: `${String(s.bps / 100)}%` }}
          />
        ))}
      </div>
    </div>
  );
}

/** Each bucket's current share against its target, as two bars with a legend. */
function Bars({ buckets, result }: { buckets: readonly Bucket[]; result: AllocationResult }) {
  const rows = [...result.rows, ...(result.unassigned ? [result.unassigned] : [])];
  return (
    <figure className="flex flex-col gap-2">
      <ul aria-label="Buckets" className="flex flex-wrap gap-x-4 gap-y-1 text-small">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`${fillFor(buckets, r.id)} size-3 rounded-sm`} />
            {r.name}
          </li>
        ))}
      </ul>
      <StackedBar
        label="Current"
        segments={rows.map((r) => ({
          id: r.id,
          name: r.name,
          bps: r.currentBps,
          fill: fillFor(buckets, r.id),
        }))}
      />
      <StackedBar
        label="Target"
        segments={rows.map((r) => ({
          id: r.id,
          name: r.name,
          bps: r.targetBps,
          fill: fillFor(buckets, r.id),
        }))}
      />
    </figure>
  );
}

/** The bucket furthest below its target: a quiet outlined label, not a colour that judges. */
function FurthestBelow() {
  return (
    <span className="ml-2 inline-block rounded-full border border-ink-2 px-2 text-small whitespace-nowrap text-ink-2">
      Furthest below target
    </span>
  );
}

function SummaryTable({ result, caption }: { result: AllocationResult; caption: string }) {
  const rows = [...result.rows, ...(result.unassigned ? [result.unassigned] : [])];
  const row = (r: BucketRow) => (
    <tr key={r.id}>
      <th scope="row" className="px-4 py-2 text-left font-normal">
        <span className="break-words">{r.name}</span>
        {result.underweight === r.id && <FurthestBelow />}
        {r.tickers.length > 0 && (
          <span className="block text-small text-ink-2">{r.tickers.join(', ')}</span>
        )}
      </th>
      <td className="tabular px-2 py-2 text-right">{money(r.valueCents)}</td>
      <td className="tabular px-2 py-2 text-right">{share(r.currentBps)}</td>
      <td className="tabular px-2 py-2 text-right">{share(r.targetBps)}</td>
      <td className="tabular px-2 py-2 text-right">{percent(r.driftBps)}</td>
      <td className="tabular py-2 pr-4 pl-2 text-right">{signed(r.toTargetCents)}</td>
    </tr>
  );
  return (
    <div className="overflow-x-auto rounded-xl bg-surface">
      <table className="w-full text-small">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-ink-2">
          <tr className="border-b border-hairline">
            <th scope="col" className="px-4 py-2 text-left font-normal">
              Bucket
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Value
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Current
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Target
            </th>
            <th scope="col" className="px-2 py-2 text-right font-normal">
              Drift
            </th>
            <th scope="col" className="py-2 pr-4 pl-2 text-right font-normal">
              To target
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">{rows.map(row)}</tbody>
      </table>
    </div>
  );
}

interface Draft {
  id: string;
  name: string;
  target: string;
  tickers: string;
}

let nextId = 0;
const newBucketId = () => `b-${Date.now().toString(36)}-${String(nextId++)}`;

/** The setup as typed into buckets, and what's wrong with it. */
function fromDrafts(
  drafts: readonly Draft[],
  rest: string | null,
  apartText: string,
): { buckets: Bucket[]; apart: string[]; problems: string[] } {
  const problems: string[] = [];
  const tickersIn = (text: string): string[] => {
    const tickers: string[] = [];
    for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
      const t = tickerSchema.safeParse(raw);
      if (t.success) {
        if (!tickers.includes(t.data)) tickers.push(t.data);
      } else problems.push(`"${raw}" isn't a ticker (like VOO or BRK.B).`);
    }
    return tickers;
  };
  const buckets = drafts.map((d): Bucket => {
    const pct = Number(d.target.trim().replace(/%$/, ''));
    if (d.target.trim() === '' || !Number.isFinite(pct) || pct < 0 || pct > 100) {
      problems.push(`Type a target from 0 to 100 for ${d.name.trim() || 'every bucket'}.`);
    }
    const tickers = tickersIn(d.tickers);
    return {
      id: d.id,
      name: d.name.trim().slice(0, MAX_BUCKET_NAME),
      targetBps: Number.isFinite(pct) ? Math.round(pct * 100) : 0,
      tickers,
      catchAll: rest === d.id,
    };
  });
  const apart = tickersIn(apartText);
  return { buckets, apart, problems: [...problems, ...setupProblems(buckets, apart)] };
}

/** Set up or change the buckets. Nothing is kept until Save. */
function Editor({
  initial,
  initialApart,
  onSave,
  onCancel,
}: {
  initial: readonly Bucket[];
  initialApart: readonly string[];
  onSave: (buckets: Bucket[], apart: string[]) => string | null;
  onCancel: () => void;
}) {
  const id = useId();
  const [apartText, setApartText] = useState(initialApart.join(', '));
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    initial.length > 0
      ? initial.map((b) => ({
          id: b.id,
          name: b.name,
          target: String(b.targetBps / 100),
          tickers: b.tickers.join(', '),
        }))
      : [{ id: newBucketId(), name: '', target: '', tickers: '' }],
  );
  const [rest, setRest] = useState<string | null>(initial.find((b) => b.catchAll)?.id ?? null);
  const [problems, setProblems] = useState<string[]>([]);
  const update = (i: number, patch: Partial<Draft>) => {
    setDrafts(drafts.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  };
  const sum = drafts.reduce((n, d) => {
    const v = Number(d.target.trim().replace(/%$/, ''));
    return n + (Number.isFinite(v) ? v : 0);
  }, 0);

  return (
    <form
      className="flex flex-col gap-4"
      aria-label="Set up buckets"
      onSubmit={(e) => {
        e.preventDefault();
        const made = fromDrafts(drafts, rest, apartText);
        if (made.problems.length > 0) {
          setProblems(made.problems);
          return;
        }
        const problem = onSave(made.buckets, made.apart);
        setProblems(problem ? [problem] : []);
      }}
    >
      {drafts.map((d, i) => (
        <fieldset key={d.id} className="flex flex-col gap-2 rounded-xl bg-surface p-4">
          <legend className="sr-only">Bucket {i + 1}</legend>
          <div className="flex flex-wrap gap-3">
            <label className="flex min-w-40 flex-[2] flex-col gap-1 text-small">
              Bucket name
              <input
                className={`${field} text-body`}
                maxLength={MAX_BUCKET_NAME}
                value={d.name}
                onChange={(e) => {
                  update(i, { name: e.target.value });
                }}
              />
            </label>
            <label className="flex w-28 flex-col gap-1 text-small">
              Target (%)
              <input
                inputMode="decimal"
                className={`${field} tabular text-body`}
                value={d.target}
                onChange={(e) => {
                  update(i, { target: e.target.value });
                }}
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-small">
            Tickers in it
            <input
              className={`${field} text-body`}
              placeholder="VOO, VTI"
              value={d.tickers}
              onChange={(e) => {
                update(i, { tickers: e.target.value });
              }}
            />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex min-h-11 items-center gap-3">
              <input
                type="radio"
                name={`${id}-rest`}
                className="size-5 accent-cobalt"
                checked={rest === d.id}
                onChange={() => {
                  setRest(d.id);
                }}
              />
              Everything else goes here
            </label>
            {drafts.length > 1 && (
              <Button
                kind="subtle"
                aria-label={`Remove bucket ${d.name.trim() || String(i + 1)}`}
                onClick={() => {
                  setDrafts(drafts.filter((_, k) => k !== i));
                  if (rest === d.id) setRest(null);
                }}
              >
                Remove
              </Button>
            )}
          </div>
        </fieldset>
      ))}
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="radio"
          name={`${id}-rest`}
          className="size-5 accent-cobalt"
          checked={rest === null}
          onChange={() => {
            setRest(null);
          }}
        />
        No bucket takes everything else (stocks not named show as Not in a bucket)
      </label>
      <label className="flex flex-col gap-1 text-small">
        Held apart from the buckets
        <input
          className={`${field} text-body`}
          placeholder="BNKA"
          aria-describedby={`${id}-apart-help`}
          value={apartText}
          onChange={(e) => {
            setApartText(e.target.value);
          }}
        />
        <span id={`${id}-apart-help`} className="text-ink-2">
          Stocks you hold that are in no bucket and are left out of every share, such as company
          stock you are holding or selling down. Up to {MAX_APART}.
        </span>
      </label>
      <p className="tabular text-small text-ink-2">
        Targets add up to {Number(sum.toFixed(2))}% of 100%.
      </p>
      <div role="status" aria-live="polite">
        {problems.length > 0 && (
          <Problem>
            {problems.map((p) => (
              <span key={p} className="block">
                {p}
              </span>
            ))}
          </Problem>
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="submit">Save buckets</Button>
        {drafts.length < MAX_BUCKETS && (
          <Button
            kind="quiet"
            onClick={() => {
              setDrafts([...drafts, { id: newBucketId(), name: '', target: '', tickers: '' }]);
            }}
          >
            Add a bucket
          </Button>
        )}
        <Button kind="subtle" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** "Next contribution": what the shares would be if it all went to the bucket furthest below. */
function ContributionPreview({
  buckets,
  result,
}: {
  buckets: readonly Bucket[];
  result: AllocationResult;
}) {
  const id = useId();
  const [text, setText] = useState(String(DEFAULT_CONTRIBUTION_CENTS / 100));
  const dollars = Number(text.replace(/[$,\s]/g, ''));
  const cents = Number.isFinite(dollars) ? Math.round(dollars * 100) : Number.NaN;
  const preview = withContribution(buckets, result, cents);
  const toName = preview ? result.rows.find((r) => r.id === preview.to)?.name : null;
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        Next contribution $
      </label>
      <input
        id={id}
        inputMode="decimal"
        className={`${field} tabular w-36`}
        aria-describedby={`${id}-help`}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <p id={`${id}-help`} className="text-small text-ink-2">
        A preview only: no lot is added or changed.
      </p>
      {!Number.isFinite(cents) || cents <= 0 ? (
        <p className="text-small text-ink-2">Type an amount above $0 to see the preview.</p>
      ) : !preview ? (
        <p className="text-small text-ink-2">
          No bucket is below its target, so there's nothing to preview.
        </p>
      ) : (
        <>
          <p className="text-small">
            If all {money(cents)} went to {toName}:
          </p>
          <SummaryTable
            result={preview.allocation}
            caption={`Buckets after ${money(cents)} more in ${String(toName)}`}
          />
        </>
      )}
    </div>
  );
}

export function Allocation({ holdings }: { holdings: readonly Holding[] }) {
  const [setup, setSetup] = useState(() => readAllocation());
  const { buckets, apart } = setup;
  const [editing, setEditing] = useState(false);
  const result = buckets.length > 0 ? allocate(buckets, holdings, apart) : null;

  return (
    <Section id="allocation-heading" title="Target allocation">
      {editing ? (
        <Editor
          initial={buckets}
          initialApart={apart}
          onSave={(next, nextApart) => {
            if (!writeSetup(next, nextApart))
              return "This browser wouldn't save the buckets: its storage is blocked or full.";
            setSetup({ buckets: next, apart: nextApart });
            setEditing(false);
            return null;
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      ) : !result ? (
        <>
          <p className="text-ink-2">
            Set up buckets with your own target shares and the tickers in each, and see how what you
            hold now compares. Kept in this browser on this device.
          </p>
          <Button
            kind="quiet"
            className="self-start"
            onClick={() => {
              setEditing(true);
            }}
          >
            Set up buckets
          </Button>
        </>
      ) : (
        <>
          {result.totalCents === 0 ? (
            <p className="text-ink-2">
              {result.apart
                ? 'Nothing is in a bucket yet, so every bucket is at 0%.'
                : 'No shares with a price yet, so every bucket is at 0%.'}
            </p>
          ) : (
            <Bars buckets={buckets} result={result} />
          )}
          <SummaryTable result={result} caption="Buckets: value, current and target share, drift" />
          <p className="text-small text-ink-2">
            Shares of {money(result.totalCents)} at the last close, for the person chosen at the
            top. Drift is current less target; To target is what would put a bucket exactly on its
            target (+ to add, − to take out).
            {result.unpriced.length > 0 &&
              ` ${result.unpriced.join(', ')} ${result.unpriced.length === 1 ? 'has' : 'have'} no price yet, so ${result.unpriced.length === 1 ? "it's" : "they're"} left out.`}
          </p>
          {result.apart && (
            <p className="text-small text-ink-2">
              {result.apart.tickers.join(', ')} ({money(result.apart.valueCents)}){' '}
              {result.apart.tickers.length === 1 ? 'is' : 'are'} held apart from the buckets and
              left out of these shares.
            </p>
          )}
          <ContributionPreview buckets={buckets} result={result} />
          <Button
            kind="quiet"
            className="self-start"
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit buckets
          </Button>
        </>
      )}
    </Section>
  );
}
