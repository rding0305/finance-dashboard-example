/**
 * Review reports: the weekly optimization report and the monthly strategy report. For now they're
 * written by Claude in the coding chat (no API cost) from a facts bundle the server computes, then
 * uploaded. The upload is checked here: the report's shape, and every number in its text against
 * the facts it was written from (allowing for rounding); any number that isn't there is listed as
 * unverified on the report instead of being silently trusted. Same approach as the health
 * dashboard's reports.
 *
 * A report can also ask about single charges it couldn't explain (`askAbout`): Review quotes each
 * one and opens it for a note or a new category, and an updated report is written from fresh data.
 * A total it adds up from listed charges carries those charges' ids (`workings`), so the check can
 * add them up too.
 *
 * A monthly report's budget changes and a weekly report's moves are checked against the budget
 * rules as well (docs/BUDGET_SPEC.md section 6): `budgetRuleProblems` and `budgetMoveProblems`.
 */
import { z } from 'zod';
import { monthlyFromYearly } from './budget.js';
import { BUDGET_KINDS } from './categories.js';
import { BUDGET_OWNERS, isoDateSchema, monthSchema } from './commonSchemas.js';
import { formatCents } from './money.js';
import { categoryKeySchema, recordIdSchema } from './plaidSchemas.js';

export const REPORT_KINDS = { weekly: 'Weekly optimization', monthly: 'Monthly strategy' } as const;
export type ReportKind = keyof typeof REPORT_KINDS;

const text = (max: number) => z.string().trim().min(1).max(max);

/** One suggested step. `id` lets a decision ("We did this", "Not now") attach to it. */
export const reportStepSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  text: text(400),
  /** Why, in a sentence or two, with the numbers that justify it. */
  why: text(800).optional(),
});

export const reportContentSchema = z.object({
  kind: z.enum(['weekly', 'monthly']),
  title: text(120),
  /** The report in one sentence. */
  headline: text(300),
  /** 3–5 sentences: what happened, what changed, why. */
  summary: text(1500),
  sections: z
    .array(
      z.object({
        heading: text(120),
        /** good: on track; watch: keep an eye on it; act: worth doing something about soon. */
        status: z.enum(['good', 'watch', 'act']),
        paragraphs: z.array(text(1500)).min(1).max(6),
      }),
    )
    .max(10),
  /** What to do: 1–4 for a week, up to 8 for a month, most important first. */
  steps: z.array(reportStepSchema).max(8),
  /** Monthly: possible explanations for a pattern, each tested against the data. */
  explanations: z
    .array(
      z.object({
        title: text(200),
        likelihood: z.enum(['supported', 'plausible', 'speculative', 'unlikely']),
        evidence: text(1200),
        against: text(1000),
        /** What would settle it. */
        check: text(500),
      }),
    )
    .max(6)
    .default([]),
  /** Things for the two of you to decide together. */
  questions: z.array(text(400)).max(8).default([]),
  /** Follow-through on the last report's steps. */
  sinceLast: z
    .array(
      z.object({ item: text(300), status: z.enum(['done', 'open', 'unknown']), note: text(500) }),
    )
    .max(12)
    .default([]),
  /** What couldn't be judged for lack of data, and what would fill the gap. */
  gaps: z.array(text(300)).max(8).default([]),
  /** Single charges the data couldn't explain: what to ask, and what would answer it. */
  askAbout: z
    .array(
      z.object({
        txnId: recordIdSchema,
        question: text(400),
        /** A note saying what it was, a different category, or either. */
        wants: z.enum(['note', 'category', 'either']),
      }),
    )
    .max(12)
    .default([]),
  /** Totals added up from listed charges ("the Italy trip came to $2,140"), for the check. */
  workings: z
    .array(z.object({ label: text(200), txnIds: z.array(recordIdSchema).min(1).max(300) }))
    .max(20)
    .default([]),
  /**
   * Monthly: new amounts for budget lines in the facts' `budgetPlanning`, each from its `startsIn`
   * month on. Review offers each one to apply. A flexible line takes a monthly limit and a bills
   * line what it's expected to come to a month (`limitCents`); a set-aside takes a yearly amount
   * (`yearlyCents`), kept as a twelfth a month.
   */
  budgetChanges: z
    .array(
      z
        .object({
          owner: z.enum(BUDGET_OWNERS),
          category: categoryKeySchema,
          /** The new monthly amount, whole cents; 0 removes the line. */
          limitCents: z.number().int().min(0).max(1_000_000_000).optional(),
          /** A set-aside's new yearly amount, whole cents; 0 removes the line. */
          yearlyCents: z.number().int().min(0).max(12_000_000_000).optional(),
          why: text(600),
        })
        .refine(
          (c) => c.limitCents !== undefined || c.yearlyCents !== undefined,
          'A budget change needs limitCents, or yearlyCents for a set-aside.',
        )
        .refine(
          (c) =>
            c.limitCents === undefined ||
            c.yearlyCents === undefined ||
            c.limitCents === monthlyFromYearly(c.yearlyCents),
          'limitCents has to be a twelfth of yearlyCents; give yearlyCents alone.',
        )
        // The amount kept per month, whichever way it was given.
        .transform((c) => ({
          ...c,
          limitCents:
            c.yearlyCents !== undefined ? monthlyFromYearly(c.yearlyCents) : (c.limitCents ?? 0),
        })),
    )
    .max(16)
    .refine(
      (list) => new Set(list.map((c) => `${c.owner} ${c.category}`)).size === list.length,
      'Each budget line can change only once.',
    )
    .default([]),
  /**
   * Weekly: amounts to move between two flexible lines of one owner in the facts' `budgetMoves`,
   * for the rest of that month only. Review offers each one to make.
   */
  budgetMoves: z
    .array(
      z
        .object({
          owner: z.enum(BUDGET_OWNERS),
          from: categoryKeySchema,
          to: categoryKeySchema,
          /** What moves, whole cents. */
          cents: z.number().int().min(1).max(1_000_000_000),
          why: text(600),
        })
        .refine((m) => m.from !== m.to, 'A move needs two different lines.'),
    )
    .max(8)
    .refine(
      (list) => new Set(list.map((m) => `${m.owner} ${m.from} ${m.to}`)).size === list.length,
      'Each move between two lines can be made only once.',
    )
    .default([]),
});
export type ReportContent = z.infer<typeof reportContentSchema>;

/** What gets uploaded: the report and the facts bundle it was written from. */
export const reportUploadSchema = z.object({
  report: reportContentSchema,
  facts: z
    .object({
      kind: z.enum(['weekly', 'monthly']),
      period: z.object({ from: z.string(), to: z.string() }),
      generatedAt: z.iso.datetime(),
      today: isoDateSchema.optional(),
    })
    .loose(),
});
export type ReportUpload = z.infer<typeof reportUploadSchema>;

export const reportRecordSchema = z.object({
  content: reportContentSchema,
  period: z.object({ from: z.string(), to: z.string() }),
  /** The day its facts were built for: an update rebuilds them as of this day. */
  asOf: isoDateSchema.optional(),
  /**
   * The month its budget changes start in (the facts' `budgetPlanning.startsIn`), or the month
   * its moves are for (the facts' `budgetMoves.month`).
   */
  budgetMonth: monthSchema.optional(),
  /** Numbers in the text that aren't in the facts. */
  unverified: z.array(z.string()).max(50),
  /** stepId → what you decided. */
  decisions: z.record(z.string(), z.enum(['done', 'notnow'])),
  /** stepId → why not, in your words, for a step marked "Not now". The next report reads it. */
  reasons: z.record(z.string(), text(300)).default({}),
  /**
   * Each charge asked about, as it was when the report was saved: the quote Review shows, and
   * what it had then, so a note or category changed since reads as answered.
   */
  asked: z
    .record(
      recordIdSchema,
      z.object({
        date: z.string(),
        merchant: z.string(),
        cents: z.number().int(),
        account: z.string(),
        notes: z.string().nullable(),
        category: z.string().nullable(),
        split: z.boolean(),
      }),
    )
    .default({}),
  createdAt: z.iso.datetime(),
});
export type ReportRecord = z.infer<typeof reportRecordSchema>;

const NUMBER = /\d[\d,]*(?:\.\d+)?/g;
/**
 * Not amounts: ids are opaque, and a bank's description carries store numbers and reference codes,
 * which would let an invented number pass.
 */
const NOT_AMOUNTS = new Set([
  'id',
  'txnId',
  'txnIds',
  'accountId',
  'description',
  'categoryKey',
  'owner',
]);
const toNumber = (s: string) => Number(s.replace(/,/g, ''));

/**
 * Every number in the facts, as values and inside strings, in the forms a report might write it:
 * cents also as dollars (and whole dollars), shares (0–1) also as percents.
 */
export function factNumbers(facts: unknown): Set<number> {
  const out = new Set<number>();
  const add = (n: number) => {
    out.add(n);
    out.add(Math.round(n));
    out.add(Math.round(n * 10) / 10);
    out.add(Math.round(n * 100) / 100);
  };
  const walk = (v: unknown, key: string) => {
    if (typeof v === 'number' && Number.isFinite(v)) {
      const n = Math.abs(v);
      add(n);
      if (/cents/i.test(key)) add(n / 100);
      if (/share|rate|pct/i.test(key) && n <= 1) add(n * 100);
    } else if (typeof v === 'string') {
      for (const m of v.match(NUMBER) ?? []) add(toNumber(m));
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, key);
    } else if (v && typeof v === 'object') {
      // coveredBy maps whose → cents, so its keys are names: carry the cents through.
      for (const [k, x] of Object.entries(v)) {
        if (!NOT_AMOUNTS.has(k)) walk(x, key === 'coveredBy' ? 'coveredByCents' : k);
      }
    }
  };
  walk(facts, '');
  return out;
}

/** All the prose in a report, for the number check. */
export function reportTexts(c: ReportContent): string[] {
  return [
    c.title,
    c.headline,
    c.summary,
    ...c.sections.flatMap((s) => [s.heading, ...s.paragraphs]),
    ...c.steps.flatMap((s) => [s.text, s.why ?? '']),
    ...c.explanations.flatMap((e) => [e.title, e.evidence, e.against, e.check]),
    ...c.questions,
    ...c.sinceLast.flatMap((s) => [s.item, s.note]),
    ...c.gaps,
    ...c.askAbout.map((a) => a.question),
    ...c.workings.map((w) => w.label),
    ...c.budgetChanges.map((b) => b.why),
    ...c.budgetMoves.map((m) => m.why),
  ];
}

const ledgerSchema = z.object({
  ledger: z.object({
    transactions: z.array(z.object({ id: z.string(), cents: z.number().int() }).loose()),
  }),
});

/** The facts' ledger as id → cents; empty for facts without one. */
function ledgerCents(facts: unknown): Map<string, number> {
  const parsed = ledgerSchema.safeParse(facts);
  return new Map(parsed.success ? parsed.data.ledger.transactions.map((t) => [t.id, t.cents]) : []);
}

/** Charge ids in the report's workings that aren't in the facts' ledger. */
export function missingWorkingIds(content: ReportContent, facts: unknown): string[] {
  const ledger = ledgerCents(facts);
  return [...new Set(content.workings.flatMap((w) => w.txnIds.filter((id) => !ledger.has(id))))];
}

/** To the cent, without the ".00" on whole dollars. */
const dollars = (cents: number) => formatCents(cents, { wholeDollars: cents % 100 === 0 });

const planningSchema = z.object({
  budgetPlanning: z
    .object({
      startsIn: monthSchema,
      owners: z.array(
        z
          .object({
            owner: z.enum(BUDGET_OWNERS),
            limitsTotalCents: z.number().int(),
            roomCents: z.number().int(),
            lines: z.array(
              z
                .object({
                  categoryKey: z.string(),
                  category: z.string().optional(),
                  /** From December 2026; a line without one is a plain monthly limit. */
                  kind: z.enum(BUDGET_KINDS).optional(),
                  limitCents: z.number().int(),
                  yearlyCents: z.number().int().optional(),
                })
                .loose(),
            ),
          })
          .loose(),
      ),
      householdRoomCents: z.number().int().optional(),
      /** The saving target's sum for `startsIn`; absent or null when it can't be worked out. */
      flexiblePlan: z
        .object({
          billsExpectedCents: z.number().int(),
          setAsidesPerMonthCents: z.number().int(),
          flexibleTotalCents: z.number().int(),
          flexibleLimitsCents: z.number().int(),
        })
        .loose()
        .nullish(),
    })
    .loose(),
});

/** The facts' budget planning, or null for facts without it (weekly, or older bundles). */
export function budgetPlanningOf(facts: unknown) {
  const parsed = planningSchema.safeParse(facts);
  return parsed.success ? parsed.data.budgetPlanning : null;
}

/** Budget changes naming a line (whose and category) that isn't in the facts' budget planning. */
export function unknownBudgetLines(content: ReportContent, facts: unknown): string[] {
  const planning = budgetPlanningOf(facts);
  return content.budgetChanges
    .filter(
      (c) =>
        !planning?.owners.some(
          (o) => o.owner === c.owner && o.lines.some((l) => l.categoryKey === c.category),
        ),
    )
    .map((c) => `${c.owner} ${c.category}`);
}

const movesSchema = z.object({
  budgetMoves: z
    .object({
      month: monthSchema,
      owners: z.array(
        z
          .object({
            owner: z.enum(BUDGET_OWNERS),
            lines: z.array(
              z
                .object({
                  category: z.string(),
                  categoryKey: z.string(),
                  limitCents: z.number().int(),
                  spentCents: z.number().int(),
                })
                .loose(),
            ),
          })
          .loose(),
      ),
    })
    .loose(),
});

/** The facts a weekly report's moves are weighed against, or null for facts without them. */
export function budgetMovesOf(facts: unknown) {
  const parsed = movesSchema.safeParse(facts);
  return parsed.success ? parsed.data.budgetMoves : null;
}

/** Each line a report's moves touch, with its limit before and after all of them. */
function linesAfterMoves(content: ReportContent, facts: unknown) {
  const known = budgetMovesOf(facts);
  const out = new Map<
    string,
    { name: string; limitCents: number; spentCents: number; afterCents: number }
  >();
  for (const m of content.budgetMoves) {
    const lines = known?.owners.find((o) => o.owner === m.owner)?.lines ?? [];
    for (const [key, sign] of [
      [m.from, -1],
      [m.to, 1],
    ] as const) {
      const line = lines.find((l) => l.categoryKey === key);
      if (!line) continue;
      const id = `${m.owner} ${key}`;
      const entry = out.get(id) ?? {
        name: line.category,
        limitCents: line.limitCents,
        spentCents: line.spentCents,
        afterCents: line.limitCents,
      };
      entry.afterCents += sign * m.cents;
      out.set(id, entry);
    }
  }
  return out;
}

/**
 * Moves that break a rule (docs/BUDGET_SPEC.md section 6), each as a sentence. An upload with any
 * is refused.
 * - A move is between two flexible lines with a limit, both one owner's (the facts list them).
 * - After the report's moves, no line's limit is below what it has already spent.
 * A move adds nothing to the flexible total: every dollar given is taken from another line.
 */
export function budgetMoveProblems(content: ReportContent, facts: unknown): string[] {
  if (content.budgetMoves.length === 0) return [];
  const known = budgetMovesOf(facts);
  if (content.kind !== 'weekly' || !known) {
    return ["Moves belong in a weekly report whose data lists this month's flexible lines."];
  }
  const problems: string[] = [];
  for (const m of content.budgetMoves) {
    const lines = known.owners.find((o) => o.owner === m.owner)?.lines ?? [];
    for (const key of [m.from, m.to]) {
      if (!lines.some((l) => l.categoryKey === key)) {
        problems.push(`${m.owner} ${key} isn't a flexible line with a limit in the report's data.`);
      }
    }
  }
  for (const line of linesAfterMoves(content, facts).values()) {
    if (line.afterCents < line.spentCents) {
      problems.push(
        `The moves would leave ${line.name} with a limit of ${dollars(line.afterCents)}, below the ${dollars(line.spentCents)} already spent.`,
      );
    }
  }
  return problems;
}

/**
 * Dollar figures a report's moves make true: each amount moved, and for each line touched its
 * new limit, the change in it and what's left of it.
 */
function budgetMoveTotals(content: ReportContent, facts: unknown): number[] {
  const out = content.budgetMoves.map((m) => m.cents / 100);
  for (const line of linesAfterMoves(content, facts).values()) {
    out.push(
      Math.abs(line.afterCents) / 100,
      Math.abs(line.afterCents - line.limitCents) / 100,
      Math.abs(line.afterCents - line.spentCents) / 100,
    );
  }
  return out;
}

type Planning = NonNullable<ReturnType<typeof budgetPlanningOf>>;

/**
 * The saving target's sum after a report's budget changes, in cents: what bills are expected to
 * come to, the set-asides a month, the flexible total those leave and the flexible limits. The
 * target, take-home and loan payments don't move. Null for facts without the sum.
 */
function planAfter(content: ReportContent, planning: Planning) {
  const plan = planning.flexiblePlan;
  if (!plan) return null;
  const delta = { flexible: 0, setAside: 0, bills: 0 };
  for (const c of content.budgetChanges) {
    const line = planning.owners
      .find((o) => o.owner === c.owner)
      ?.lines.find((l) => l.categoryKey === c.category);
    if (line) delta[line.kind ?? 'flexible'] += c.limitCents - line.limitCents;
  }
  const flexibleTotalCents = plan.flexibleTotalCents - delta.bills - delta.setAside;
  const flexibleLimitsCents = plan.flexibleLimitsCents + delta.flexible;
  return {
    delta,
    billsExpectedCents: plan.billsExpectedCents + delta.bills,
    setAsidesPerMonthCents: plan.setAsidesPerMonthCents + delta.setAside,
    flexibleTotalCents,
    flexibleLimitsCents,
    /** Flexible total less the limits: negative is above what the target allows. */
    unassignedCents: flexibleTotalCents - flexibleLimitsCents,
  };
}

/**
 * Budget changes that break a budget rule (docs/BUDGET_SPEC.md section 6), each as a sentence. An
 * upload with any is refused.
 * - A set-aside's change is a yearly amount, and only a set-aside's is.
 * - After the changes the flexible limits may not add up to more than the flexible total. If they
 *   already do, the changes may not raise them.
 * - A change to a bill or a set-aside moves the flexible total, and the report has to say the new
 *   one.
 */
export function budgetRuleProblems(content: ReportContent, facts: unknown): string[] {
  const planning = budgetPlanningOf(facts);
  if (!planning || content.budgetChanges.length === 0) return [];
  const problems: string[] = [];
  for (const c of content.budgetChanges) {
    const owner = planning.owners.find((o) => o.owner === c.owner);
    const line = owner?.lines.find((l) => l.categoryKey === c.category);
    if (!line) continue; // unknownBudgetLines names these.
    const label = `${c.owner} ${line.category ?? c.category}`;
    if (line.kind === 'setAside' && c.yearlyCents === undefined) {
      problems.push(`${label} is a set-aside: give its yearly amount (yearlyCents).`);
    } else if (line.kind !== 'setAside' && c.yearlyCents !== undefined) {
      problems.push(`${label} isn't a set-aside, so it takes a monthly amount (limitCents).`);
    }
  }
  const plan = planning.flexiblePlan;
  const after = planAfter(content, planning);
  if (!plan || !after) return problems;

  if (after.unassignedCents < 0) {
    if (plan.flexibleLimitsCents <= plan.flexibleTotalCents) {
      problems.push(
        `After these changes the flexible limits add up to ${dollars(after.flexibleLimitsCents)}, ${dollars(-after.unassignedCents)} more than the flexible total of ${dollars(after.flexibleTotalCents)}.`,
      );
    } else if (after.delta.flexible > 0) {
      problems.push(
        `The flexible limits are already above the flexible total, and these changes raise them by ${dollars(after.delta.flexible)}.`,
      );
    }
  }
  if (after.delta.bills !== 0 || after.delta.setAside !== 0) {
    const total = Math.abs(after.flexibleTotalCents) / 100;
    const said = reportTexts(content).some((t) =>
      (t.match(NUMBER) ?? []).some((m) => [total, Math.round(total)].includes(toNumber(m))),
    );
    if (!said) {
      problems.push(
        `These changes make the flexible total ${dollars(after.flexibleTotalCents)}, and the report doesn't say so.`,
      );
    }
  }
  return problems;
}

/**
 * Dollar figures a report's budget changes make true: each new amount (a set-aside's by the year
 * too), its difference from today's, for each owner the new total of limits and the room it
 * leaves, and the saving target's sum after the changes.
 */
function budgetChangeTotals(content: ReportContent, facts: unknown): number[] {
  const planning = budgetPlanningOf(facts);
  if (!planning || content.budgetChanges.length === 0) return [];
  const out: number[] = [];
  let total = 0;
  for (const o of planning.owners) {
    const changes = content.budgetChanges.filter((c) => c.owner === o.owner);
    if (changes.length === 0) continue;
    let delta = 0;
    for (const c of changes) {
      const line = o.lines.find((l) => l.categoryKey === c.category);
      const now = line?.limitCents ?? 0;
      out.push(c.limitCents / 100, Math.abs(c.limitCents - now) / 100);
      if (c.yearlyCents !== undefined) {
        out.push(c.yearlyCents / 100, Math.abs(c.yearlyCents - (line?.yearlyCents ?? 0)) / 100);
      }
      delta += c.limitCents - now;
    }
    out.push(Math.abs(delta) / 100, (o.limitsTotalCents + delta) / 100);
    out.push(Math.abs(o.roomCents - delta) / 100);
    total += delta;
  }
  if (planning.householdRoomCents !== undefined) {
    out.push(Math.abs(planning.householdRoomCents - total) / 100);
  }
  const after = planAfter(content, planning);
  if (after) {
    out.push(
      ...[
        after.billsExpectedCents,
        after.setAsidesPerMonthCents,
        after.flexibleTotalCents,
        after.flexibleLimitsCents,
        after.unassignedCents,
        after.delta.flexible,
        after.delta.bills,
        after.delta.setAside,
      ].map((cents) => Math.abs(cents) / 100),
    );
  }
  return out;
}

/** Each working's total in dollars (money out and in netted, then as a positive amount). */
function workingTotals(content: ReportContent, facts: unknown): number[] {
  const ledger = ledgerCents(facts);
  return content.workings.map(
    (w) => Math.abs([...new Set(w.txnIds)].reduce((s, id) => s + (ledger.get(id) ?? 0), 0)) / 100,
  );
}

/**
 * Numbers in the report that aren't in the facts. Small whole numbers (0–12) are allowed: counts
 * and ordinals in ordinary prose. So are years and day-of-month numbers that appear in the facts'
 * dates (those are in the facts as strings, so they pass anyway). Totals in `workings` count as
 * known: they're the sum of charges in the facts' ledger.
 */
export function unverifiedNumbers(content: ReportContent, facts: unknown): string[] {
  const known = factNumbers(facts);
  for (const total of [
    ...workingTotals(content, facts),
    ...budgetChangeTotals(content, facts),
    ...budgetMoveTotals(content, facts),
  ]) {
    known.add(total);
    known.add(Math.round(total));
  }
  const bad = new Set<string>();
  for (const t of reportTexts(content)) {
    for (const m of t.match(NUMBER) ?? []) {
      const n = toNumber(m);
      if ((Number.isInteger(n) && n <= 12) || known.has(n) || known.has(Math.round(n))) continue;
      bad.add(m);
    }
  }
  return [...bad].slice(0, 50);
}
