/**
 * Review: the weekly optimization report and the monthly strategy report. For now Claude writes
 * them in the coding chat from a facts bundle downloaded here, and they're uploaded back; the
 * server checks every number against that bundle. Each step can be marked "We did this" or "Not
 * now" (with an optional reason, which can also become a household note), and the next report
 * follows up. A report can ask about single charges it couldn't explain: each is quoted here and
 * opens in the shared edit sheet; once answered, fresh data rebuilt for the same day lets Claude
 * update the report, and the upload replaces it. Reports cover budgeting, cash flow, goals and
 * debt, never investment picks.
 */
import { useEffect, useId, useState, type ChangeEvent } from 'react';
import { KINDS_FROM, withoutMoves, yearlyFromMonthly } from '../../lib/budget';
import { categoryIndex } from '../../lib/categories';
import { formatDay, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { formatCents } from '../../lib/money';
import { REPORT_KINDS, type ReportKind } from '../../lib/reports';
import type { DataResponse } from '../../lib/dataSchemas';
import { api, ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { downloadFile } from '../../app/download';
import { AlertIcon } from '../../app/icons';
import { Button, GroupedList, Page, Problem, Section } from '../../app/ui';
import { saveHouseholdNote } from '../plans/saveHouseholdNote';
import { useTxnEditor } from '../transactions/useTxnEditor';

type Report = DataResponse['reports'][number];

const STATUS = {
  good: { label: 'On track', className: 'text-pine' },
  watch: { label: 'Keep an eye on it', className: 'text-ink-2' },
  act: { label: 'Worth acting on', className: 'text-mulberry' },
} as const;

const LIKELIHOOD = {
  supported: 'Supported by your data',
  plausible: 'Plausible',
  speculative: 'A lead worth checking',
  unlikely: 'Unlikely',
} as const;

const shortDay = (date: string) => formatDay(date).split(', ')[1] ?? date;
/** The New York day a report was written, from its UTC timestamp. */
const writtenDay = (createdAt: string) => shortDay(todayIn(new Date(createdAt)));

/** The server's answer to a body that doesn't match the schema. */
const INVALID_BODY = 'Some fields are missing or invalid.';

function StepDecision({
  report,
  stepId,
  busy,
  setBusy,
}: {
  report: Report;
  stepId: string;
  /** Shared by every step of the report, so only one decision saves at a time. */
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { data, reload } = useAppData();
  const [problem, setProblem] = useState<string | null>(null);
  const current = report.data.decisions[stepId] ?? null;
  const savedReason = report.data.reasons[stepId] ?? '';
  const [reason, setReason] = useState(savedReason);
  const [editingReason, setEditingReason] = useState(false);
  // From the data, not this screen's state: a reason already kept as a note isn't offered again.
  const noted = (data?.log ?? []).some(
    (l) => l.data.type === 'household' && l.data.text === savedReason.trim(),
  );
  const reasonId = useId();

  async function saveReason() {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/report-decision', {
        body: { id: report.id, stepId, decision: 'notnow', reason: reason.trim() },
      });
      setEditingReason(false);
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function keepAsNote() {
    setBusy(true);
    setProblem(null);
    try {
      await saveHouseholdNote(savedReason, '');
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function decide(decision: 'done' | 'notnow') {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/report-decision', {
        body: { id: report.id, stepId, decision: current === decision ? null : decision },
      });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['done', 'We did this'],
            ['notnow', 'Not now'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={current === value}
            disabled={busy}
            className={[
              'min-h-11 rounded-full px-4 text-small disabled:opacity-60',
              current === value ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
            ].join(' ')}
            onClick={() => void decide(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {current === 'notnow' &&
        (savedReason && !editingReason ? (
          <div className="flex flex-col gap-2">
            <p className="text-small">
              <span className="font-semibold">Why not: </span>
              <span className="break-words">{savedReason}</span>
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                kind="subtle"
                disabled={busy}
                onClick={() => {
                  setReason(savedReason);
                  setEditingReason(true);
                }}
              >
                Edit
              </Button>
              {noted ? (
                <p className="text-small text-pine">Saved as a household note, on Plans.</p>
              ) : (
                <Button kind="subtle" disabled={busy} onClick={() => void keepAsNote()}>
                  Save as a household note
                </Button>
              )}
            </div>
            {!noted && (
              <p className="text-small text-ink-2">
                The next report reads this. A household note applies to every report.
              </p>
            )}
          </div>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void saveReason();
            }}
          >
            <label htmlFor={reasonId} className="flex flex-col gap-1 text-small font-semibold">
              Why not? (optional) The next report reads this.
              <textarea
                id={reasonId}
                className="min-h-16 w-full rounded-lg border border-ink-2 bg-surface px-3 py-2 font-normal text-ink"
                maxLength={300}
                placeholder="We pay it on December 20 to keep the savings interest."
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                }}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" kind="quiet" className="px-3" disabled={busy}>
                Save reason
              </Button>
              {editingReason && (
                <Button
                  kind="subtle"
                  disabled={busy}
                  onClick={() => {
                    setEditingReason(false);
                  }}
                >
                  Cancel
                </Button>
              )}
            </div>
          </form>
        ))}
      {problem && <Problem>{problem}</Problem>}
    </div>
  );
}

const WANTS = {
  note: 'Add a note',
  category: 'Change the category',
  either: 'Add a note or category',
} as const;

/**
 * The charges a report asked about, each quoted as it was then, with the question and a button
 * that opens it in the shared edit sheet. A charge whose note, category or split has changed since
 * reads as answered; once any is, fresh data rebuilt for the report's day lets Claude update it.
 */
function ChargeQuestions({ report }: { report: Report }) {
  const { data, reload, ensureMonths } = useAppData();
  const editor = useTxnEditor(data, reload);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asks = report.data.content.askAbout;
  const asked = report.data.asked;
  const monthsKey = [...new Set(Object.values(asked).map((a) => monthOf(a.date)))].sort().join(',');
  useEffect(() => {
    if (monthsKey) ensureMonths(monthsKey.split(','));
  }, [ensureMonths, monthsKey]);

  if (asks.length === 0 || !data) return null;
  const loaded = monthsKey.split(',').every((m) => !m || data.months.includes(m));
  const rows = new Map(data.transactions.map((t) => [t.id, t]));
  const cats = categoryIndex(data.categories);
  const status = (txnId: string) => {
    const was = asked[txnId];
    const row = rows.get(txnId);
    if (!was || !row) return null;
    const u = row.data.user;
    const answered =
      (u.notes ?? null) !== was.notes ||
      (u.category ?? null) !== was.category ||
      (u.split !== undefined) !== was.split;
    return { row, answered };
  };
  const answeredCount = asks.filter((a) => status(a.txnId)?.answered).length;
  const kind = report.data.content.kind;
  const asOf = report.data.asOf ?? todayIn(new Date(report.data.createdAt));

  async function downloadUpdate() {
    setBusy(true);
    setProblem(null);
    try {
      await downloadFile(`/api/download/report-facts?kind=${kind}&asOf=${asOf}`);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'The download failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id={`charges-${report.id}`} title="Charges to explain">
      <p className="text-ink-2">
        The report couldn&apos;t tell what these were from the data. A note or a category on each
        lets its next version explain them.
      </p>
      <ul className="flex flex-col gap-3">
        {asks.map((a) => {
          const was = asked[a.txnId];
          const s = status(a.txnId);
          const u = s?.row.data.user;
          return (
            <li key={a.txnId} className="flex flex-col gap-2 rounded-xl bg-surface p-4">
              {was && (
                <div>
                  <p className="flex items-baseline justify-between gap-4 font-semibold">
                    <span className="break-words">{was.merchant}</span>
                    <span className="tabular shrink-0">{formatCents(was.cents)}</span>
                  </p>
                  <p className="text-small text-ink-2">
                    {shortDay(was.date)}, {was.account}
                  </p>
                </div>
              )}
              <p>{a.question}</p>
              {s?.answered && u && (
                <p className="text-small text-pine">
                  <span className="font-semibold">Answered. </span>
                  {[
                    u.notes && `Note: ${u.notes}`,
                    u.split
                      ? 'Split across categories'
                      : u.category && `Category: ${cats.get(u.category).name}`,
                  ]
                    .filter(Boolean)
                    .join('. ')}
                </p>
              )}
              {s ? (
                <Button
                  kind={s.answered ? 'subtle' : 'quiet'}
                  className="self-start px-3"
                  aria-label={`${s.answered ? 'Change your answer' : WANTS[a.wants]}: ${was?.merchant ?? 'this charge'}`}
                  onClick={(e) => {
                    editor.open(s.row, e.currentTarget);
                  }}
                >
                  {s.answered ? 'Change your answer' : WANTS[a.wants]}
                </Button>
              ) : (
                <p className="text-small text-ink-2">
                  {loaded ? 'This charge is no longer in your data.' : 'Loading the charge…'}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {answeredCount > 0 && (
        <div className="flex flex-col gap-2 rounded-xl border border-hairline p-4">
          <p>
            You&apos;ve answered {answeredCount} of {asks.length}. To update this report, download
            its data again, rebuilt for {shortDay(asOf)} with your answers, and ask Claude to update
            the report from it. Uploading the update replaces this report and keeps your decisions.
          </p>
          <Button
            kind="quiet"
            className="self-start px-4"
            disabled={busy}
            onClick={() => void downloadUpdate()}
          >
            Download data to update it
          </Button>
          {problem && <Problem>{problem}</Problem>}
        </div>
      )}
      {editor.sheet}
    </Section>
  );
}

type BudgetChange = Report['data']['content']['budgetChanges'][number];

/**
 * A monthly report's suggested budget amounts, each with what it is now and a button that puts it
 * in that person's budget from the report's start month on (budgets carry forward from there). A
 * change already in the budget reads as in use. A flexible line's is a monthly limit, a bill's
 * what it's expected to come to a month, and a set-aside's a yearly amount (kept as a twelfth a
 * month, as on Month).
 */
function BudgetChanges({ report }: { report: Report }) {
  const { data, reload, ensureMonths } = useAppData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const changes = report.data.content.budgetChanges;
  const month = report.data.budgetMonth;
  useEffect(() => {
    if (month) ensureMonths([month]);
  }, [ensureMonths, month]);

  if (changes.length === 0 || !month || !data) return null;
  const owners = data.budgetsByOwner[month];
  const cats = categoryIndex(data.categories);
  const name = monthName(month);
  // Without names set, the joint budget is the household's only one: just the category.
  const whose = (c: BudgetChange) =>
    !data.people ? '' : c.owner === 'joint' ? 'Joint ' : `${data.people[c.owner]}'s `;
  // The limits as set: a month's moves sit on top of them and aren't part of a change.
  const asSet = (owner: BudgetChange['owner']) =>
    withoutMoves(owners?.[owner] ?? {}, data.budgetMoves[month]?.[owner] ?? []);
  const nowOf = (c: BudgetChange) => asSet(c.owner)[c.category] ?? 0;
  const inUse = (c: BudgetChange) => owners !== undefined && nowOf(c) === c.limitCents;
  const waiting = changes.filter((c) => !inUse(c));
  // To the cent, so a twelfth of a yearly amount reads as it's kept.
  const amount = (cents: number) => formatCents(cents, { wholeDollars: cents % 100 === 0 });
  /** How a change's amount reads, by the kind of line it's for. */
  const wording = (c: BudgetChange) => {
    if (c.yearlyCents !== undefined) {
      return {
        to: c.yearlyCents > 0 ? `${amount(c.yearlyCents)} a year` : 'Nothing set aside',
        detail: c.yearlyCents > 0 ? `${amount(c.limitCents)} added each month. ` : '',
        now:
          nowOf(c) > 0
            ? `${amount(yearlyFromMonthly(nowOf(c)))} a year now.`
            : 'Nothing set aside now.',
        use: c.yearlyCents > 0 ? `Use ${amount(c.yearlyCents)} a year` : 'Stop setting aside',
      };
    }
    if (month >= KINDS_FROM && cats.budgetKind(c.category) === 'bills') {
      return {
        to: c.limitCents > 0 ? `${amount(c.limitCents)} expected a month` : 'Nothing expected',
        detail: '',
        now: nowOf(c) > 0 ? `${amount(nowOf(c))} expected a month now.` : 'Nothing expected now.',
        use: c.limitCents > 0 ? `Use ${amount(c.limitCents)}` : 'Remove the expected amount',
      };
    }
    return {
      to: c.limitCents > 0 ? `${amount(c.limitCents)} a month` : 'No limit',
      detail: '',
      now: nowOf(c) > 0 ? `${amount(nowOf(c))} a month now.` : 'No limit now.',
      use: c.limitCents > 0 ? `Use ${amount(c.limitCents)}` : 'Remove the limit',
    };
  };
  const byKind = month >= KINDS_FROM;

  async function apply(list: readonly BudgetChange[]) {
    if (!owners) return;
    setBusy(true);
    setProblem(null);
    try {
      for (const owner of [...new Set(list.map((c) => c.owner))]) {
        const merged: Record<string, number> = { ...asSet(owner) };
        for (const c of list.filter((x) => x.owner === owner)) merged[c.category] = c.limitCents;
        // A limit of 0 removes the line, as on Month.
        const limits = Object.fromEntries(Object.entries(merged).filter(([, cents]) => cents > 0));
        await api('/api/edit/budget', {
          body: owner === 'joint' ? { month, limits } : { month, owner, limits },
        });
      }
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id={`budget-${report.id}`} title="Budget changes">
      <p className="text-ink-2">
        {byKind
          ? `Suggested amounts from ${name} on, weighed against your take-home and your saving target.`
          : `Suggested limits from ${name} on, weighed against your take-home and what your goals need.`}{' '}
        Each one changes that budget from {name}; you can still edit it on Month.
      </p>
      {waiting.length > 1 && owners && (
        <Button
          kind="quiet"
          className="self-start px-4"
          disabled={busy}
          onClick={() => void apply(waiting)}
        >
          Use all {waiting.length} from {name}
        </Button>
      )}
      <ul className="flex flex-col gap-3">
        {changes.map((c) => {
          const label = `${whose(c)}${cats.get(c.category).name}`;
          const w = wording(c);
          return (
            <li
              key={`${c.owner}-${c.category}`}
              className="flex flex-col gap-2 rounded-xl bg-surface p-4"
            >
              <p className="flex items-baseline justify-between gap-4 font-semibold">
                <span className="break-words">{label}</span>
                <span className="tabular shrink-0">{w.to}</span>
              </p>
              {owners && (
                <p className="text-small text-ink-2">
                  {w.detail}
                  {w.now}
                </p>
              )}
              <p>{c.why}</p>
              {!owners ? (
                <p className="text-small text-ink-2">Loading the budget…</p>
              ) : inUse(c) ? (
                <p className="text-small text-pine">In your budget from {name}.</p>
              ) : (
                <Button
                  kind="quiet"
                  className="self-start px-3"
                  aria-label={`${w.use} for ${label} from ${name}`}
                  disabled={busy}
                  onClick={() => void apply([c])}
                >
                  {w.use} from {name}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div role="status" aria-live="polite">
        {problem && <Problem>{problem}</Problem>}
      </div>
    </Section>
  );
}

type BudgetMoveLine = Report['data']['content']['budgetMoves'][number];

/**
 * A weekly report's suggested moves: an amount taken from one flexible line and given to another
 * of the same owner, for the rest of the report's month only. Each has a button that makes it, and
 * a move already made reads as moved (it's undone on Month).
 */
function BudgetMoves({ report }: { report: Report }) {
  const { data, reload, ensureMonths } = useAppData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const moves = report.data.content.budgetMoves;
  const month = report.data.budgetMonth;
  useEffect(() => {
    if (month) ensureMonths([month]);
  }, [ensureMonths, month]);

  if (moves.length === 0 || !month || !data) return null;
  const owners = data.budgetsByOwner[month];
  const made = data.budgetMoves[month];
  const cats = categoryIndex(data.categories);
  const name = monthName(month);
  const current = month === monthOf(todayIn(new Date()));
  const amount = (cents: number) => formatCents(cents, { wholeDollars: cents % 100 === 0 });
  const whose = (m: BudgetMoveLine) =>
    !data.people ? '' : m.owner === 'joint' ? 'Joint ' : `${data.people[m.owner]}'s `;
  // The same move from the same report is one move: making it again replaces it.
  const keyOf = (m: BudgetMoveLine) => `${report.id}:${m.owner}:${m.from}:${m.to}`;
  const inUse = (m: BudgetMoveLine) =>
    made?.[m.owner].some((x) => x.key === keyOf(m) && x.cents === m.cents) ?? false;

  async function make(m: BudgetMoveLine) {
    setBusy(true);
    setProblem(null);
    try {
      await api('/api/edit/budget-move', {
        body: {
          month,
          ...(m.owner === 'joint' ? {} : { owner: m.owner }),
          add: { key: keyOf(m), from: m.from, to: m.to, cents: m.cents },
        },
      });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id={`moves-${report.id}`} title="Budget moves">
      <p className="text-ink-2">
        {current
          ? `Each one takes an amount from one flexible line and gives it to another, for the rest of ${name} only. Next month starts from the limits you set. A move can be undone on Month.`
          : `These were for ${name}, which is over.`}
      </p>
      <ul className="flex flex-col gap-3">
        {moves.map((m) => {
          const from = cats.get(m.from).name;
          const to = cats.get(m.to).name;
          const label = `${whose(m)}${from} to ${to}`;
          const nowFrom = owners?.[m.owner][m.from] ?? 0;
          const nowTo = owners?.[m.owner][m.to] ?? 0;
          return (
            <li key={keyOf(m)} className="flex flex-col gap-2 rounded-xl bg-surface p-4">
              <p className="flex items-baseline justify-between gap-4 font-semibold">
                <span className="break-words">{label}</span>
                <span className="tabular shrink-0">{amount(m.cents)}</span>
              </p>
              {owners && current && (
                <p className="text-small text-ink-2">
                  {inUse(m)
                    ? `${from} is ${amount(nowFrom)} and ${to} is ${amount(nowTo)} for ${name}.`
                    : `${from} would go from ${amount(nowFrom)} to ${amount(nowFrom - m.cents)}, and ${to} from ${amount(nowTo)} to ${amount(nowTo + m.cents)}.`}
                </p>
              )}
              <p>{m.why}</p>
              {!current ? null : !owners ? (
                <p className="text-small text-ink-2">Loading the budget…</p>
              ) : inUse(m) ? (
                <p className="text-small text-pine">Moved for {name}.</p>
              ) : (
                <Button
                  kind="quiet"
                  className="self-start px-3"
                  aria-label={`Move ${amount(m.cents)} from ${whose(m)}${from} to ${to} for ${name}`}
                  disabled={busy}
                  onClick={() => void make(m)}
                >
                  Move {amount(m.cents)} for {name}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div role="status" aria-live="polite">
        {problem && <Problem>{problem}</Problem>}
      </div>
    </Section>
  );
}

function ReportView({ report }: { report: Report }) {
  const { reload } = useAppData();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function remove() {
    setProblem(null);
    try {
      await api('/api/edit/report-delete', { body: { id: report.id } });
      reload();
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Deleting failed. Try again.');
    }
  }
  const c = report.data.content;
  const { from, to } = report.data.period;

  return (
    <article aria-labelledby={`report-${report.id}`} className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h2 id={`report-${report.id}`} className="text-title font-semibold">
          {c.title}
        </h2>
        <p className="text-small text-ink-2">
          {shortDay(from)} to {shortDay(to)}. Written {writtenDay(report.data.createdAt)}.
        </p>
        <p className="text-display font-semibold text-balance">{c.headline}</p>
        <p className="text-lead">{c.summary}</p>
      </header>

      {report.data.unverified.length > 0 && (
        <Problem>
          {report.data.unverified.length === 1
            ? '1 number'
            : `${String(report.data.unverified.length)} numbers`}{' '}
          in this report couldn&apos;t be matched to the data it was written from:{' '}
          {report.data.unverified.join(', ')}. Treat{' '}
          {report.data.unverified.length === 1 ? 'it' : 'them'} with care.
        </Problem>
      )}

      {c.steps.length > 0 && (
        <Section id={`steps-${report.id}`} title="What to do">
          <ol className="flex flex-col gap-4">
            {c.steps.map((s, i) => (
              <li key={s.id} className="flex flex-col gap-2 rounded-xl bg-surface p-4">
                <p className="font-semibold">
                  {i + 1}. {s.text}
                </p>
                {s.why && <p className="text-small text-ink-2">{s.why}</p>}
                <StepDecision report={report} stepId={s.id} busy={deciding} setBusy={setDeciding} />
              </li>
            ))}
          </ol>
        </Section>
      )}

      <BudgetChanges report={report} />

      <BudgetMoves report={report} />

      <ChargeQuestions report={report} />

      {c.sinceLast.length > 0 && (
        <Section id={`since-${report.id}`} title="Since the last report">
          <GroupedList label="Since the last report">
            {c.sinceLast.map((s, i) => (
              <li key={i} className="flex flex-col gap-1 p-4">
                <p className="font-semibold">{s.item}</p>
                <p className="text-small text-ink-2">
                  {s.status === 'done' ? 'Done' : s.status === 'open' ? 'Still open' : 'Unknown'}.{' '}
                  {s.note}
                </p>
              </li>
            ))}
          </GroupedList>
        </Section>
      )}

      {c.sections.map((s, i) => (
        <section key={i} className="flex flex-col gap-2">
          <h3 className="text-lead font-semibold">{s.heading}</h3>
          <p
            className={`flex items-center gap-1 text-small font-semibold ${STATUS[s.status].className}`}
          >
            {s.status === 'act' && <AlertIcon className="size-4" />}
            {STATUS[s.status].label}
          </p>
          {s.paragraphs.map((p, j) => (
            <p key={j}>{p}</p>
          ))}
        </section>
      ))}

      {c.explanations.length > 0 && (
        <Section id={`explain-${report.id}`} title="Possible explanations, tested">
          {c.explanations.map((e, i) => (
            <details key={i} className="rounded-xl bg-surface p-4">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">
                {e.title}{' '}
                <span className="text-small font-normal text-ink-2">
                  ({LIKELIHOOD[e.likelihood]})
                </span>
              </summary>
              <div className="mt-2 flex flex-col gap-2">
                <p>
                  <span className="font-semibold">For: </span>
                  {e.evidence}
                </p>
                <p>
                  <span className="font-semibold">Against: </span>
                  {e.against}
                </p>
                <p>
                  <span className="font-semibold">What would settle it: </span>
                  {e.check}
                </p>
              </div>
            </details>
          ))}
        </Section>
      )}

      {c.questions.length > 0 && (
        <Section id={`questions-${report.id}`} title="To decide together">
          <ul className="flex list-disc flex-col gap-2 pl-6">
            {c.questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </Section>
      )}

      {c.gaps.length > 0 && (
        <Section id={`gaps-${report.id}`} title="What the data couldn't show">
          <ul className="flex list-disc flex-col gap-2 pl-6 text-ink-2">
            {c.gaps.map((g, i) => (
              <li key={i}>{g}</li>
            ))}
          </ul>
        </Section>
      )}

      <div className="flex flex-col gap-2">
        {problem && <Problem>{problem}</Problem>}
        {confirmDelete ? (
          <Button kind="danger" onClick={() => void remove()}>
            Delete this report for good
          </Button>
        ) : (
          <Button
            kind="subtle"
            onClick={() => {
              setConfirmDelete(true);
            }}
          >
            Delete this report
          </Button>
        )}
      </div>
    </article>
  );
}

export function ReviewPage() {
  const { data, error, reload } = useAppData();
  const [kind, setKind] = useState<ReportKind>('weekly');
  const [picked, setPicked] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const uploadId = useId();

  const reports = (data?.reports ?? []).filter((r) => r.data.content.kind === kind);
  const shown = reports.find((r) => r.id === picked) ?? reports[0] ?? null;
  const label = REPORT_KINDS[kind].toLowerCase();

  async function downloadData() {
    setBusy(true);
    setMessage(null);
    try {
      const name = await downloadFile(`/api/download/report-facts?kind=${kind}`);
      setMessage({
        ok: true,
        text: `Saved ${name}. Put it in the project's private folder and ask Claude to write the ${label} report from it.`,
      });
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof ApiError ? e.message : 'The download failed. Try again.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      let body: unknown;
      try {
        body = JSON.parse(await file.text());
      } catch {
        throw new ApiError(422, "That file isn't a report Claude wrote (it isn't JSON).");
      }
      const r = await api<{ id: string; unverified: string[]; replaced?: boolean }>(
        '/api/edit/report-save',
        { body },
      );
      const uploaded = (body as { report?: { kind?: unknown } }).report?.kind;
      if (uploaded === 'weekly' || uploaded === 'monthly') setKind(uploaded);
      setPicked(r.id);
      setMessage({
        ok: true,
        text: [
          r.replaced
            ? 'Report updated. It replaces the earlier one for the same days and keeps your decisions.'
            : 'Report saved.',
          r.unverified.length === 0
            ? 'Every number in it matches the data.'
            : `${String(r.unverified.length)} of its numbers couldn't be matched to the data; they're listed on the report.`,
        ].join(' '),
      });
      reload();
    } catch (err) {
      setMessage({
        ok: false,
        text:
          err instanceof ApiError
            ? err.message === INVALID_BODY
              ? "That file isn't in the shape of a report. Ask Claude to write it again from fresh data."
              : err.message
            : 'Uploading failed. Try again.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Review">
      {error && <Problem>{error}</Problem>}
      <div role="group" aria-label="Which report" className="flex flex-wrap gap-2">
        {(Object.keys(REPORT_KINDS) as ReportKind[]).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            className={[
              'min-h-11 rounded-full px-4 text-small',
              kind === k ? 'bg-cobalt font-semibold text-on-cobalt' : 'bg-hairline text-ink',
            ].join(' ')}
            onClick={() => {
              setKind(k);
              setPicked(null);
            }}
          >
            {REPORT_KINDS[k]}
          </button>
        ))}
      </div>

      <Section id="new-report-heading" title={`A new ${label} report`}>
        <ol className="flex list-decimal flex-col gap-1 pl-6">
          <li>Download the data: every number is worked out by the app.</li>
          <li>
            Put the file in the project&apos;s <code>private</code> folder and ask Claude, in your
            coding chat, to write the {label} report from it.
          </li>
          <li>Upload the report Claude saves. Its numbers are checked against the data.</li>
        </ol>
        <div className="flex flex-wrap items-center gap-3">
          <Button kind="quiet" className="px-4" disabled={busy} onClick={() => void downloadData()}>
            Download {kind} data
          </Button>
          <label
            htmlFor={uploadId}
            className="inline-flex min-h-11 cursor-pointer items-center rounded-lg px-4 font-semibold text-cobalt has-focus-visible:outline-2 has-focus-visible:outline-cobalt"
          >
            Upload a report
            <input
              id={uploadId}
              type="file"
              accept="application/json,.json"
              className="sr-only"
              disabled={busy}
              onChange={(e) => void upload(e)}
            />
          </label>
        </div>
        <div role="status" aria-live="polite">
          {message &&
            (message.ok ? (
              <p className="text-pine">{message.text}</p>
            ) : (
              <Problem>{message.text}</Problem>
            ))}
        </div>
        <p className="text-small text-ink-2">
          Reports cover budgeting, cash flow, goals and debt. They aren&apos;t investment advice.
        </p>
      </Section>

      {shown ? (
        <ReportView key={shown.id} report={shown} />
      ) : (
        <p className="text-ink-2">No {label} report yet.</p>
      )}

      {reports.length > 1 && (
        <Section id="past-heading" title={`Past ${label} reports`}>
          <GroupedList label={`Past ${label} reports`}>
            {reports.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  aria-current={r.id === shown?.id ? 'true' : undefined}
                  className="flex min-h-11 w-full items-baseline justify-between gap-4 p-4 text-left"
                  onClick={() => {
                    setPicked(r.id);
                  }}
                >
                  <span className={r.id === shown?.id ? 'font-semibold' : ''}>
                    {r.data.content.title}
                  </span>
                  <span className="text-small text-ink-2">{writtenDay(r.data.createdAt)}</span>
                </button>
              </li>
            ))}
          </GroupedList>
        </Section>
      )}
    </Page>
  );
}
