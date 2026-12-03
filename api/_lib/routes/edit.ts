/**
 * POST /api/edit/:action: every change the household makes. Needs a session and our Origin; every
 * body is validated with the shared schemas, and referenced categories must exist.
 *
 * txn               category (or back to Plaid's), notes, split (must add up exactly)
 * account           hide or show in net worth
 * rule-create       a categorization rule (applies to newly synced transactions)
 * rule-delete       remove a rule
 * rule-move         move a rule up or down (first match wins)
 * budget            a month's limits
 * category-create   add a category
 * category-rename   rename one
 * category-budget-kind  how a spending category sits in the budget (flexible, set-aside, bills)
 * category-delete   remove one, moving its transactions, split parts, rules and limits elsewhere
 * settings          the large-new-merchant threshold, the two names, a savings order, the
 *                   monthly saving target
 * card-import       a card's own transactions export (Apple Card CSV) onto a card added by hand
 * lot-save          a lot of shares (bought, and any sales); lot-delete removes one
 * watch-add         watch a stock by ticker; watch-delete stops watching it
 * watch-add-many    watch a pasted list of tickers at once
 * prices-refresh    fetch prices for everything held or watched (skips the last hour's)
 */
import { randomBytes } from 'node:crypto';
import type { z } from 'zod';
import { afterMoves, KINDS_FROM, spendingByCategory } from '../../../src/lib/budget.js';
import {
  categoryIndex,
  newCategoryKey,
  OTHER,
  type Category,
} from '../../../src/lib/categories.js';
import { formatCents } from '../../../src/lib/money.js';
import {
  accountEditSchema,
  budgetEditSchema,
  budgetMoveEditSchema,
  cardImportSchema,
  categoryCreateSchema,
  categoryDeleteSchema,
  categoryBudgetKindSchema,
  categoryRenameSchema,
  ruleCreateSchema,
  ruleIdSchema,
  ruleMoveSchema,
  planDeleteSchema,
  planSaveSchema,
  manualDeleteSchema,
  manualSaveSchema,
  logDeleteSchema,
  logSaveSchema,
  reportDecisionSchema,
  reportDeleteSchema,
  MANUAL_KINDS,
  settingsEditSchema,
  txnEditSchema,
  lotSaveSchema,
  lotDeleteSchema,
  watchAddSchema,
  watchAddManySchema,
  watchDeleteSchema,
} from '../../../src/lib/editSchemas.js';
import { monthOf, todayIn } from '../../../src/lib/dates.js';
import {
  lotRecordSchema,
  MAX_WATCH,
  watchRecordSchema,
  type LotRecord,
  type WatchRecord,
} from '../../../src/lib/shares.js';
import {
  dropQuoteIfUnused,
  fetchQuote,
  QuoteError,
  quoteRecordSchema,
  REFRESH_TIME_BUDGET_MS,
  refreshShares,
  type QuoteDeps,
  type QuoteRecord,
} from '../quotes.js';
import { savePaperRecord } from '../paper.js';
import { upgradeMonthEnds } from '../snapshots.js';
import { refreshFactorsWithin } from '../factors.js';
import type { MarketFactors } from '../../../src/lib/marketFactors.js';
import {
  accountRecordSchema,
  MANUAL_ITEM_ID,
  txnRecordSchema,
  type AccountRecord,
  type TxnRecord,
} from '../../../src/lib/plaidSchemas.js';
import { parseAppleCardCsv } from '../../../src/lib/cardImport.js';
import { logRecordSchema, type LogRecord } from '../../../src/lib/log.js';
import {
  budgetPlanningOf,
  missingWorkingIds,
  reportRecordSchema,
  reportUploadSchema,
  budgetMoveProblems,
  budgetMovesOf,
  budgetRuleProblems,
  unknownBudgetLines,
  unverifiedNumbers,
  type ReportRecord,
} from '../../../src/lib/reports.js';
import { planRecordSchema, type PlanRecord } from '../../../src/lib/plans.js';
import { matchRule, ruleRecordSchema, sortRules, type RuleRecord } from '../../../src/lib/rules.js';
import { monthOfTxn } from '../../../src/lib/txnMapping.js';
import { budgetAsSet, budgetRecordSchema, MAX_MOVES, saveLimits } from '../budgets.js';
import {
  errors,
  failed,
  hasAllowedOrigin,
  hasValidSession,
  json,
  parseJsonBody,
  withErrorHandling,
  type Handler,
} from '../http.js';
import { errorFields, log } from '../log.js';
import { readSettings, writeSettings, type Settings } from '../settings.js';
import type { PutEntry, RecordStore } from '../store.js';

export interface EditDeps {
  config: { sessionSecret: Uint8Array; allowedOrigins: readonly string[] };
  store: RecordStore;
  now: () => Date;
  /** Opaque ids for new records (a 16-byte random base64url string by default). */
  newId?: () => string;
  /**
   * The id for an imported transaction, from what identifies it: keyed (HMAC), like a synced
   * one's, so the same row imported twice is the same record and its text can't be guessed.
   */
  importedTxnId: (externalId: string) => string;
  /** Price and earnings sources for Shares; absent in tests that don't need them. */
  shares?: Pick<QuoteDeps, 'prices' | 'earnings' | 'quoteId'> & {
    /** The record id for a month's snapshot; with it, a refresh also settles month-ends. */
    snapshotId?: (month: string) => string;
    /**
     * The market factor file's monthly rows (api/_lib/factors.ts). With it, a refresh fetches the
     * factors first when none are stored or they are a day old, so the stocks it goes on to fetch
     * get their residual momentum without waiting for the nightly run.
     */
    factorFile?: () => Promise<MarketFactors>;
  };
}

const unknownCategory = () => json(422, { error: 'That category no longer exists.' });

/** Plans are typed by hand; this bounds the record list (and each data read). */
const MAX_PLANS = 200;
/** Log entries are typed by hand too; years of them fit well under this. */
const MAX_LOG = 2000;
/**
 * An upload carries its facts bundle, ledger included, so it's bigger than other edits (Vercel
 * allows 4.5 MB per request).
 */
const MAX_REPORT_BYTES = 4 * 1024 * 1024;
const MAX_REPORTS = 500;
/** A card export is a few hundred bytes a transaction; years of them fit in this. */
const MAX_IMPORT_BYTES = 1_200_000;
/** Lots are typed by hand: years of monthly purchases fit well under this. */
const MAX_LOTS = 500;
/**
 * Closes change once a day; an hour between fetches keeps a full watchlist inside Tiingo's free
 * 50 requests an hour.
 */
const REFRESH_PRICES_AFTER_MS = 60 * 60 * 1000;

export function makeEditHandler(deps: EditDeps): Handler {
  const { store } = deps;
  const newId = deps.newId ?? (() => randomBytes(16).toString('base64url'));
  const session = { sessionSecret: deps.config.sessionSecret, store, now: deps.now };

  async function body<T>(req: Request, schema: z.ZodType<T>) {
    return parseJsonBody(req, schema);
  }

  const has = (settings: Settings, key: string) => settings.categories.some((c) => c.key === key);

  async function editTxn(req: Request) {
    const b = await body(req, txnEditSchema);
    if (failed(b)) return b.response;
    const txn = await store.get('txn', b.data.id, txnRecordSchema);
    if (!txn) return errors.notFound();
    const settings = await readSettings(store);
    const user: TxnRecord['user'] = { ...txn.user };

    if (b.data.category !== undefined) {
      if (b.data.category === null) {
        delete user.category;
        delete user.categorySource;
      } else {
        if (!has(settings, b.data.category)) return unknownCategory();
        user.category = b.data.category;
        user.categorySource = 'manual';
      }
    }
    if (b.data.notes !== undefined) {
      if (b.data.notes === null || b.data.notes === '') delete user.notes;
      else user.notes = b.data.notes;
    }
    if (b.data.split !== undefined) {
      if (b.data.split === null) {
        delete user.split;
      } else {
        const parts = b.data.split;
        const sign = Math.sign(txn.plaid.cents);
        const total = parts.reduce((s, p) => s + p.cents, 0);
        if (
          parts.some((p) => p.cents === 0 || Math.sign(p.cents) !== sign) ||
          total !== txn.plaid.cents
        ) {
          return json(422, { error: 'The parts must add up to the charge exactly.' });
        }
        if (parts.some((p) => !has(settings, p.category))) return unknownCategory();
        user.split = parts;
      }
    }
    const data = txnRecordSchema.parse({ ...txn, user });
    await store.put('txn', { id: b.data.id, data, month: monthOfTxn(data.plaid) });
    return json(200, { id: b.data.id, data });
  }

  async function editAccount(req: Request) {
    const b = await body(req, accountEditSchema);
    if (failed(b)) return b.response;
    const account = await store.get('account', b.data.id, accountRecordSchema);
    if (!account) return errors.notFound();
    // owner: undefined keeps it, null clears it (nobody's), a value sets it.
    const owner = b.data.owner === undefined ? account.user.owner : (b.data.owner ?? undefined);
    // savings likewise: undefined keeps it, null goes back to the default.
    const savings =
      b.data.savings === undefined ? account.user.savings : (b.data.savings ?? undefined);
    // dueDay likewise: undefined keeps it, null clears it.
    const dueDay = b.data.dueDay === undefined ? account.user.dueDay : (b.data.dueDay ?? undefined);
    await store.put('account', {
      id: b.data.id,
      data: {
        ...account,
        user: {
          hidden: b.data.hidden ?? account.user.hidden,
          ...(owner ? { owner } : {}),
          ...(savings === undefined ? {} : { savings }),
          ...(dueDay === undefined ? {} : { dueDay }),
        },
      },
    });
    return json(200, { ok: true });
  }

  async function allRules() {
    return (await store.list('rule', ruleRecordSchema)).map(({ id, data }) => ({ id, data }));
  }

  async function createRule(req: Request) {
    const b = await body(req, ruleCreateSchema);
    if (failed(b)) return b.response;
    if (!has(await readSettings(store), b.data.category)) return unknownCategory();
    const rules = await allRules();
    // The same rule twice (a double tap, or made again from another transaction) is kept once.
    const same = rules.find(
      (r) =>
        r.data.field === b.data.field &&
        r.data.op === b.data.op &&
        r.data.category === b.data.category &&
        r.data.text.toLocaleLowerCase('en-US') === b.data.text.toLocaleLowerCase('en-US'),
    );
    if (same) return json(200, { id: same.id, ...same.data });
    const rule: RuleRecord = {
      ...b.data,
      order: rules.reduce((max, r) => Math.max(max, r.data.order + 1), 0),
      createdAt: deps.now().toISOString(),
    };
    const id = newId();
    await store.put('rule', { id, data: ruleRecordSchema.parse(rule) });
    return json(200, { id, ...rule });
  }

  async function deleteRule(req: Request) {
    const b = await body(req, ruleIdSchema);
    if (failed(b)) return b.response;
    if (!(await store.get('rule', b.data.id, ruleRecordSchema))) return errors.notFound();
    await store.delete('rule', [b.data.id]);
    return json(200, { ok: true });
  }

  async function moveRule(req: Request) {
    const b = await body(req, ruleMoveSchema);
    if (failed(b)) return b.response;
    const ordered = (await allRules()).sort(
      (a, b) => a.data.order - b.data.order || a.data.createdAt.localeCompare(b.data.createdAt),
    );
    const from = ordered.findIndex((r) => r.id === b.data.id);
    if (from === -1) return errors.notFound();
    const to = b.data.direction === 'up' ? from - 1 : from + 1;
    if (to >= 0 && to < ordered.length) {
      const [moved] = ordered.splice(from, 1);
      if (moved) ordered.splice(to, 0, moved);
    }
    // Renumber 0..n so positions stay tidy.
    await store.putMany(
      'rule',
      ordered.map((r, order) => ({ id: r.id, data: { ...r.data, order } })),
    );
    return json(200, { ok: true });
  }

  async function editBudget(req: Request) {
    const b = await body(req, budgetEditSchema);
    if (failed(b)) return b.response;
    const settings = await readSettings(store);
    for (const key of Object.keys(b.data.limits)) {
      const category = settings.categories.find((c) => c.key === key);
      if (!category) return unknownCategory();
      if (category.kind !== 'spending') {
        return json(422, { error: 'Only spending categories can have a limit.' });
      }
    }
    // The month's moves stay on top of the limits as set: none may be left taking a line below 0.
    const owner = b.data.owner ?? 'joint';
    const { moves } = await budgetAsSet(store, b.data.month, owner);
    const short = Object.entries(afterMoves(b.data.limits, moves)).find(([, cents]) => cents < 0);
    if (short) {
      const name = settings.categories.find((c) => c.key === short[0])?.name ?? short[0];
      const out = moves.filter((m) => m.from === short[0]).reduce((sum, m) => sum + m.cents, 0);
      return json(422, {
        error: `${name} has ${formatCents(out, { wholeDollars: out % 100 === 0 })} moved out of it this month. Keep its limit at that or more, or undo the move first.`,
      });
    }
    await saveLimits(store, b.data.month, b.data.limits, owner);
    return json(200, { ok: true });
  }

  /**
   * Makes or undoes a move in this month's budget: an amount taken from one flexible line and
   * given to another of the same owner, for this month only (docs/BUDGET_SPEC.md section 6).
   */
  async function editBudgetMove(req: Request) {
    const b = await body(req, budgetMoveEditSchema);
    if (failed(b)) return b.response;
    const { month, add, remove } = b.data;
    const owner = b.data.owner ?? 'joint';
    if (month !== monthOf(todayIn(deps.now()))) {
      return json(422, { error: 'A move is for the current month only.' });
    }
    if (month < KINDS_FROM) {
      return json(422, { error: 'Moves between lines start with December 2026.' });
    }
    const settings = await readSettings(store);
    const cats = categoryIndex(settings.categories);
    const dollars = (cents: number) => formatCents(cents, { wholeDollars: cents % 100 === 0 });
    const { limits, moves } = await budgetAsSet(store, month, owner);

    if (remove !== undefined) {
      const next = moves.filter((m) => m.key !== remove);
      const short = Object.entries(afterMoves(limits, next)).find(([, cents]) => cents < 0);
      if (short) {
        return json(422, {
          error: `Undo the later move out of ${cats.get(short[0]).name} first.`,
        });
      }
      await saveLimits(store, month, limits, owner, next);
      return json(200, { ok: true });
    }
    if (!add) return errors.invalid();

    for (const key of [add.from, add.to]) {
      if (!has(settings, key)) return unknownCategory();
      if (!cats.isSpending(key) || cats.budgetKind(key) !== 'flexible') {
        return json(422, { error: 'A move is between two flexible lines.' });
      }
    }
    // Making the same move again replaces it.
    const others = moves.filter((m) => m.key !== add.key);
    if (others.length >= MAX_MOVES) {
      return json(422, { error: `Up to ${String(MAX_MOVES)} moves fit in a month. Undo one.` });
    }
    const before = afterMoves(limits, others);
    for (const key of [add.from, add.to]) {
      if ((before[key] ?? 0) <= 0) {
        return json(422, { error: `${cats.get(key).name} has no limit this month.` });
      }
    }
    const left = (before[add.from] ?? 0) - add.cents;
    if (left < 0) {
      return json(422, {
        error: `${cats.get(add.from).name} has ${dollars(before[add.from] ?? 0)} of limit, less than the ${dollars(add.cents)} to move.`,
      });
    }
    // A line can't be moved below what it has already spent.
    const [accounts, txns] = await Promise.all([
      store.list('account', accountRecordSchema),
      store.list('txn', txnRecordSchema, { months: [month] }),
    ]);
    const ownerOf = new Map(accounts.map((a) => [a.id, a.data.user.owner ?? null]));
    const own = txns
      .map((t) => t.data)
      .filter((t) => settings.people === null || ownerOf.get(t.plaid.accountId) === owner);
    const spent = spendingByCategory(own, month, cats).get(add.from) ?? 0;
    if (left < spent) {
      return json(422, {
        error: `${cats.get(add.from).name} has ${dollars(spent)} spent already, so its limit can't go to ${dollars(left)}.`,
      });
    }
    await saveLimits(store, month, limits, owner, [...others, add]);
    return json(200, { ok: true });
  }

  async function createCategory(req: Request) {
    const b = await body(req, categoryCreateSchema);
    if (failed(b)) return b.response;
    const settings = await readSettings(store);
    if (settings.categories.some((c) => c.name.toLowerCase() === b.data.name.toLowerCase())) {
      return json(422, { error: 'A category with that name already exists.' });
    }
    const category: Category = { key: newCategoryKey(b.data.name, settings.categories), ...b.data };
    await writeSettings(store, { ...settings, categories: [...settings.categories, category] });
    return json(200, category);
  }

  async function renameCategory(req: Request) {
    const b = await body(req, categoryRenameSchema);
    if (failed(b)) return b.response;
    const settings = await readSettings(store);
    if (!has(settings, b.data.key)) return unknownCategory();
    await writeSettings(store, {
      ...settings,
      categories: settings.categories.map((c) =>
        c.key === b.data.key ? { ...c, name: b.data.name } : c,
      ),
    });
    return json(200, { ok: true });
  }

  async function setCategoryBudgetKind(req: Request) {
    const b = await body(req, categoryBudgetKindSchema);
    if (failed(b)) return b.response;
    const settings = await readSettings(store);
    const category = settings.categories.find((c) => c.key === b.data.key);
    if (!category) return unknownCategory();
    if (category.kind !== 'spending') {
      return json(422, { error: 'Only spending categories have a place in the budget.' });
    }
    await writeSettings(store, {
      ...settings,
      categories: settings.categories.map((c) =>
        c.key === b.data.key ? { ...c, budgetKind: b.data.budgetKind } : c,
      ),
    });
    return json(200, { ok: true });
  }

  async function deleteCategory(req: Request) {
    const b = await body(req, categoryDeleteSchema);
    if (failed(b)) return b.response;
    const { key, moveTo } = b.data;
    const settings = await readSettings(store);
    if (key === OTHER) return json(422, { error: 'Other is needed for uncategorized charges.' });
    if (key === moveTo || !has(settings, key) || !has(settings, moveTo)) return unknownCategory();
    const kindOf = (k: string) => settings.categories.find((c) => c.key === k)?.kind;
    if (kindOf(key) !== kindOf(moveTo)) {
      return json(422, { error: 'Move it into a category of the same kind.' });
    }

    // Transactions: your category, split parts, and Plaid's category when you hadn't set one.
    const txns = await store.list('txn', txnRecordSchema);
    const changed: PutEntry<TxnRecord>[] = [];
    for (const { id, data } of txns) {
      const user = { ...data.user };
      let touched = false;
      if (user.category === key) {
        user.category = moveTo;
        touched = true;
      }
      if (user.split?.some((p) => p.category === key)) {
        user.split = user.split.map((p) => (p.category === key ? { ...p, category: moveTo } : p));
        touched = true;
      }
      if (!user.category && !user.split && data.plaid.category === key) {
        user.category = moveTo;
        user.categorySource = 'manual';
        touched = true;
      }
      if (touched) changed.push({ id, data: { ...data, user }, month: monthOfTxn(data.plaid) });
    }
    await store.putMany('txn', changed);

    const rules = await allRules();
    await store.putMany(
      'rule',
      rules
        .filter((r) => r.data.category === key)
        .map((r) => ({ id: r.id, data: { ...r.data, category: moveTo } })),
    );

    const budgets = await store.list('budget', budgetRecordSchema);
    for (const { data } of budgets) {
      const limit = data.limits[key];
      const moved = (data.moves ?? []).some((m) => m.from === key || m.to === key);
      if (limit === undefined && !moved) continue;
      const limits = Object.fromEntries(
        Object.entries(
          limit === undefined
            ? data.limits
            : { ...data.limits, [moveTo]: (data.limits[moveTo] ?? 0) + limit },
        ).filter(([k]) => k !== key),
      );
      // Its moves follow it; one that would now move a line into itself is gone.
      const moves = (data.moves ?? [])
        .map((m) => ({
          ...m,
          from: m.from === key ? moveTo : m.from,
          to: m.to === key ? moveTo : m.to,
        }))
        .filter((m) => m.from !== m.to);
      await saveLimits(store, data.month, limits, data.owner ?? 'joint', moves);
    }

    // Expected costs filed under it follow it.
    const plans = await store.list('plan', planRecordSchema);
    await store.putMany(
      'plan',
      plans.flatMap(({ id, data }) =>
        data.type === 'cost' && data.category === key
          ? [{ id, data: { ...data, category: moveTo } }]
          : [],
      ),
    );

    // Remember where it went, and re-point anything that was already being sent here.
    const retiredCategories = Object.fromEntries(
      Object.entries(settings.retiredCategories).map(([k, v]) => [k, v === key ? moveTo : v]),
    );
    retiredCategories[key] = moveTo;
    await writeSettings(store, {
      ...settings,
      categories: settings.categories.filter((c) => c.key !== key),
      retiredCategories,
    });
    log.info('category.deleted', { transactions: changed.length });
    return json(200, { ok: true, moved: changed.length });
  }

  async function editSettings(req: Request) {
    const b = await body(req, settingsEditSchema);
    if (failed(b)) return b.response;
    const settings = await readSettings(store);
    await writeSettings(store, {
      ...settings,
      ...(b.data.unusualThresholdCents === undefined
        ? {}
        : { unusualThresholdCents: b.data.unusualThresholdCents }),
      ...(b.data.people === undefined ? {} : { people: b.data.people }),
      ...(b.data.savingTargetCents === undefined
        ? {}
        : { savingTargetCents: b.data.savingTargetCents }),
      ...(b.data.savingsOrder === undefined
        ? {}
        : {
            savingsOrders: {
              ...settings.savingsOrders,
              [b.data.savingsOrder.pool]: [...new Set(b.data.savingsOrder.ids)],
            },
          }),
    });
    return json(200, { ok: true });
  }

  async function savePlan(req: Request) {
    const b = await body(req, planSaveSchema);
    if (failed(b)) return b.response;
    const plan = b.data.plan;
    if (plan.type === 'cost' && plan.category !== undefined) {
      const settings = await readSettings(store);
      const category = settings.categories.find((c) => c.key === plan.category);
      if (category?.kind !== 'spending') return unknownCategory();
    }
    let createdAt = deps.now().toISOString();
    if (b.data.id) {
      const existing = await store.get('plan', b.data.id, planRecordSchema);
      if (!existing) return errors.notFound();
      createdAt = existing.createdAt;
    } else if ((await store.list('plan', planRecordSchema)).length >= MAX_PLANS) {
      return json(422, { error: `You can keep up to ${String(MAX_PLANS)} plans.` });
    }
    const id = b.data.id ?? newId();
    const data: PlanRecord = planRecordSchema.parse({ ...b.data.plan, createdAt });
    await store.put('plan', { id, data });
    return json(200, { ok: true, id });
  }

  async function deletePlan(req: Request) {
    const b = await body(req, planDeleteSchema);
    if (failed(b)) return b.response;
    await store.delete('plan', [b.data.id]);
    return json(200, { ok: true });
  }

  /** Add or update an account typed in by hand. Never touches an account a bank reports. */
  async function saveManual(req: Request) {
    const b = await body(req, manualSaveSchema);
    if (failed(b)) return b.response;
    let existing: AccountRecord | null = null;
    if (b.data.id) {
      existing = await store.get('account', b.data.id, accountRecordSchema);
      if (existing?.itemId !== MANUAL_ITEM_ID) return errors.notFound();
    }
    const kind = MANUAL_KINDS[b.data.kind];
    const owner = b.data.owner === undefined ? existing?.user.owner : (b.data.owner ?? undefined);
    const id = b.data.id ?? newId();
    const data: AccountRecord = accountRecordSchema.parse({
      itemId: MANUAL_ITEM_ID,
      plaid: {
        name: b.data.name,
        officialName: null,
        mask: null,
        type: kind.type,
        subtype: kind.subtype,
        currentCents: b.data.balanceCents,
        availableCents: null,
        limitCents: null,
        currency: 'USD',
      },
      user: {
        hidden: existing?.user.hidden ?? false,
        ...(owner ? { owner } : {}),
        ...(existing?.user.savings === undefined ? {} : { savings: existing.user.savings }),
      },
      closed: false,
      manual: {
        updatedAt: deps.now().toISOString(),
        ...(b.data.aprBps === undefined ? {} : { aprBps: b.data.aprBps }),
        ...(b.data.minimumCents === undefined ? {} : { minimumCents: b.data.minimumCents }),
        ...(b.data.dueDay === undefined ? {} : { dueDay: b.data.dueDay }),
      },
    });
    await store.put('account', { id, data });
    return json(200, { ok: true, id });
  }

  async function deleteManual(req: Request) {
    const b = await body(req, manualDeleteSchema);
    if (failed(b)) return b.response;
    const existing = await store.get('account', b.data.id, accountRecordSchema);
    if (existing?.itemId !== MANUAL_ITEM_ID) return errors.notFound();
    // A card's imported transactions go with it.
    const imported = (await store.list('txn', txnRecordSchema)).filter(
      (t) => t.data.plaid.accountId === b.data.id,
    );
    await store.delete(
      'txn',
      imported.map((t) => t.id),
    );
    await store.delete('account', [b.data.id]);
    return json(200, { ok: true });
  }

  /**
   * Import a card's own export onto a card added by hand. Each row's id comes from the card, the
   * day, the amount, the description and how many identical rows came before it in the file, so
   * importing overlapping months again updates rather than duplicates. A row already here keeps
   * its note and category; a new one gets the rules, like a synced transaction. Nothing is
   * removed: a row missing from a later export stays.
   */
  async function importCard(req: Request) {
    const b = await parseJsonBody(req, cardImportSchema, MAX_IMPORT_BYTES);
    if (failed(b)) return b.response;
    const account = await store.get('account', b.data.id, accountRecordSchema);
    if (account?.itemId !== MANUAL_ITEM_ID) return errors.notFound();
    if (account.plaid.type !== 'credit') {
      return json(422, { error: 'Transactions can be imported onto a credit card only.' });
    }
    const parsed = parseAppleCardCsv(b.data.csv);
    if (!parsed.ok) return json(422, { error: parsed.error });

    const seen = new Map<string, number>();
    const rows = parsed.rows.map((row) => {
      const key = `${row.date}|${String(row.cents)}|${row.name}`;
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      return { row, id: deps.importedTxnId(`card-import:${b.data.id}|${key}|${String(n)}`) };
    });
    const existing = await store.getMany(
      'txn',
      rows.map((r) => r.id),
      txnRecordSchema,
    );
    const rules = sortRules((await store.list('rule', ruleRecordSchema)).map((r) => r.data));
    const { retiredCategories } = await readSettings(store);
    const entries: PutEntry<TxnRecord>[] = rows.map(({ row, id }) => {
      const plaid: TxnRecord['plaid'] = {
        accountId: b.data.id,
        date: row.date,
        authorizedDate: null,
        name: row.name,
        merchant: row.merchant,
        cents: row.cents,
        currency: 'USD',
        pending: false,
        category: row.category,
        categoryDetailed: row.categoryDetailed,
      };
      const prev = existing.get(id);
      const category = matchRule(rules, plaid) ?? retiredCategories[row.category];
      const user: TxnRecord['user'] =
        prev?.user ?? (category ? { category, categorySource: 'rule' } : {});
      const data = txnRecordSchema.parse({ itemId: MANUAL_ITEM_ID, plaid, user });
      return { id, data, month: monthOfTxn(data.plaid) };
    });
    await store.putMany('txn', entries);
    const added = entries.filter((e) => !existing.has(e.id)).length;
    log.info('card.imported', { added, updated: entries.length - added });
    return json(200, { ok: true, added, alreadyHere: entries.length - added });
  }

  async function saveLog(req: Request) {
    const b = await body(req, logSaveSchema);
    if (failed(b)) return b.response;
    let createdAt = deps.now().toISOString();
    if (b.data.id) {
      const existing = await store.get('log', b.data.id, logRecordSchema);
      if (!existing) return errors.notFound();
      createdAt = existing.createdAt;
    } else if ((await store.list('log', logRecordSchema)).length >= MAX_LOG) {
      return json(422, { error: `The log holds up to ${String(MAX_LOG)} entries.` });
    }
    const id = b.data.id ?? newId();
    const data: LogRecord = logRecordSchema.parse({ ...b.data.entry, createdAt });
    await store.put('log', { id, data });
    return json(200, { ok: true, id });
  }

  async function deleteLog(req: Request) {
    const b = await body(req, logDeleteSchema);
    if (failed(b)) return b.response;
    await store.delete('log', [b.data.id]);
    return json(200, { ok: true });
  }

  /**
   * Save a report written from a facts bundle. Checks its shape, that it matches the bundle's
   * kind, and every number in it against the bundle; numbers not found are kept as unverified.
   * Totals in `workings` must name charges in the bundle's ledger, and each charge it asks about
   * must exist: it's quoted as it is now, so a later note or category reads as answered. A report
   * for the same kind and period replaces the earlier one (an update written from fresh data),
   * keeping the decisions on steps it still has. The bundle itself isn't stored.
   */
  async function saveReport(req: Request) {
    const b = await parseJsonBody(req, reportUploadSchema, MAX_REPORT_BYTES);
    if (failed(b)) return b.response;
    const { report, facts } = b.data;
    if (report.kind !== facts.kind) {
      return json(422, { error: `That report is ${report.kind}, but its data is ${facts.kind}.` });
    }
    if (missingWorkingIds(report, facts).length > 0) {
      return json(422, {
        error:
          "A total in that report names charges that aren't in its data. Ask Claude to fix it.",
      });
    }
    if (unknownBudgetLines(report, facts).length > 0) {
      return json(422, {
        error:
          "A budget change in that report names a budget line that isn't in its data. Ask Claude to fix it.",
      });
    }
    const [ruleBroken] = [
      ...budgetRuleProblems(report, facts),
      ...budgetMoveProblems(report, facts),
    ];
    if (ruleBroken) {
      return json(422, {
        error: `That report breaks a budget rule. ${ruleBroken} Ask Claude to fix it.`,
      });
    }
    const askedIds = [...new Set(report.askAbout.map((a) => a.txnId))];
    const askedTxns = await store.getMany('txn', askedIds, txnRecordSchema);
    if (askedTxns.size !== askedIds.length) {
      return json(422, {
        error: "That report asks about a charge that isn't in your data. Ask Claude to fix it.",
      });
    }
    const accountIds = [...askedTxns.values()].map((t) => t.plaid.accountId);
    const accounts = await store.getMany('account', accountIds, accountRecordSchema);
    const asked: ReportRecord['asked'] = Object.fromEntries(
      [...askedTxns].map(([id, t]) => {
        const a = accounts.get(t.plaid.accountId);
        return [
          id,
          {
            date: t.plaid.date,
            merchant: t.plaid.merchant ?? t.plaid.name,
            cents: t.plaid.cents,
            account: a
              ? a.plaid.mask
                ? `${a.plaid.name} ending ${a.plaid.mask}`
                : a.plaid.name
              : 'an account no longer linked',
            notes: t.user.notes ?? null,
            category: t.user.category ?? null,
            split: t.user.split !== undefined,
          },
        ];
      }),
    );

    const reports = await store.list('report', reportRecordSchema);
    const earlier = reports.find(
      (r) =>
        r.data.content.kind === report.kind &&
        r.data.period.from === facts.period.from &&
        r.data.period.to === facts.period.to,
    );
    if (!earlier && reports.length >= MAX_REPORTS) {
      return json(422, {
        error: `Up to ${String(MAX_REPORTS)} reports are kept. Delete an old one.`,
      });
    }
    const stepIds = new Set(report.steps.map((s) => s.id));
    const kept = <T>(o: Record<string, T> | undefined) =>
      Object.fromEntries(Object.entries(o ?? {}).filter(([step]) => stepIds.has(step)));
    const unverified = unverifiedNumbers(report, facts);
    const data: ReportRecord = reportRecordSchema.parse({
      content: report,
      period: facts.period,
      ...(facts.today ? { asOf: facts.today } : {}),
      ...(report.budgetChanges.length > 0
        ? { budgetMonth: budgetPlanningOf(facts)?.startsIn }
        : report.budgetMoves.length > 0
          ? { budgetMonth: budgetMovesOf(facts)?.month }
          : {}),
      unverified,
      decisions: kept(earlier?.data.decisions),
      reasons: kept(earlier?.data.reasons),
      asked,
      createdAt: deps.now().toISOString(),
    });
    const id = earlier?.id ?? newId();
    await store.put('report', { id, data });
    log.info('report.saved', {
      kind: report.kind,
      unverified: unverified.length,
      asks: askedIds.length,
      replaced: earlier !== undefined,
    });
    return json(200, { ok: true, id, unverified, replaced: earlier !== undefined });
  }

  async function decideReport(req: Request) {
    const b = await body(req, reportDecisionSchema);
    if (failed(b)) return b.response;
    const existing = await store.get('report', b.data.id, reportRecordSchema);
    if (!existing?.content.steps.some((s) => s.id === b.data.stepId)) return errors.notFound();
    const { stepId, decision, reason } = b.data;
    const decisions = Object.fromEntries(
      Object.entries(existing.decisions).filter(([step]) => step !== stepId),
    );
    if (decision !== null) decisions[stepId] = decision;
    // A reason belongs to "Not now" only. Sent empty, it's cleared; left out, it's kept.
    const reasons = Object.fromEntries(
      Object.entries(existing.reasons).filter(
        ([step]) => step !== stepId || (decision === 'notnow' && reason === undefined),
      ),
    );
    if (decision === 'notnow' && reason) reasons[stepId] = reason;
    await store.put('report', { id: b.data.id, data: { ...existing, decisions, reasons } });
    return json(200, { ok: true });
  }

  async function deleteReport(req: Request) {
    const b = await body(req, reportDeleteSchema);
    if (failed(b)) return b.response;
    await store.delete('report', [b.data.id]);
    return json(200, { ok: true });
  }

  // ---- Shares ---------------------------------------------------------------------------------

  const quoteDeps = (): QuoteDeps | null =>
    deps.shares ? { store, now: deps.now, ...deps.shares } : null;

  /**
   * Fetch a stock's prices the first time it's held or watched, so the screen has them at once and
   * a mistyped ticker is caught. Without prices set up, the ticker is taken as typed.
   */
  async function checkTicker(ticker: string): Promise<Response | QuoteRecord | null> {
    const found = await lookUpTicker(ticker);
    if (found === 'unknown') {
      return json(422, { error: `No prices found for ${ticker}. Check the ticker.` });
    }
    return found === 'later' || found === 'over-budget' ? null : found;
  }

  /**
   * The stored quote, a fresh one, 'unknown' (the price source doesn't know the ticker), or
   * 'later': prices aren't set up or the source failed. 'over-budget' is 'later' because the
   * hourly request allowance ran out, so trying more tickers now is pointless.
   */
  async function lookUpTicker(
    ticker: string,
    /** False for a pasted list: names come later, with what's left of the allowance. */
    withName = true,
  ): Promise<QuoteRecord | 'unknown' | 'later' | 'over-budget'> {
    const q = quoteDeps();
    if (!q?.prices) return 'later';
    const existing = await store.get('quote', q.quoteId(ticker), quoteRecordSchema);
    if (existing) return existing;
    try {
      return await fetchQuote(q, ticker, null, { name: withName });
    } catch (error) {
      if (error instanceof QuoteError && error.unknownTicker) return 'unknown';
      if (error instanceof QuoteError && error.overBudget) return 'over-budget';
      // The price source being down shouldn't stop you recording what you bought.
      log.warn('quotes.check_failed', errorFields(error));
      return 'later';
    }
  }

  async function saveLot(req: Request) {
    const b = await body(req, lotSaveSchema);
    if (failed(b)) return b.response;
    const { id, lot } = b.data;
    const today = todayIn(deps.now());
    if (lot.date > today || lot.sales.some((s) => s.date > today)) {
      return json(422, { error: "Dates can't be later than today." });
    }
    const existing = id ? await store.get('lot', id, lotRecordSchema) : null;
    if (id && !existing) return errors.notFound();
    if (!existing && (await store.list('lot', lotRecordSchema)).length >= MAX_LOTS) {
      return json(422, { error: `Up to ${String(MAX_LOTS)} lots are kept. Delete an old one.` });
    }
    const checked = await checkTicker(lot.ticker);
    if (checked instanceof Response) return checked;
    const data: LotRecord = lotRecordSchema.parse({
      ...lot,
      createdAt: existing?.createdAt ?? deps.now().toISOString(),
    });
    const saved = id ?? newId();
    await store.put('lot', { id: saved, data });
    const q = quoteDeps();
    if (q && existing && existing.ticker !== lot.ticker)
      await dropQuoteIfUnused(q, existing.ticker);
    return json(200, { ok: true, id: saved });
  }

  async function deleteLot(req: Request) {
    const b = await body(req, lotDeleteSchema);
    if (failed(b)) return b.response;
    const existing = await store.get('lot', b.data.id, lotRecordSchema);
    if (!existing) return errors.notFound();
    await store.delete('lot', [b.data.id]);
    const q = quoteDeps();
    if (q) await dropQuoteIfUnused(q, existing.ticker);
    return json(200, { ok: true });
  }

  async function addWatch(req: Request) {
    const b = await body(req, watchAddSchema);
    if (failed(b)) return b.response;
    const { ticker } = b.data;
    const watches = await store.list('watch', watchRecordSchema);
    const already = watches.find((w) => w.data.ticker === ticker);
    if (already) return json(200, { ok: true, id: already.id });
    if (watches.length >= MAX_WATCH) {
      return json(422, {
        error: `Up to ${String(MAX_WATCH)} stocks can be watched. Remove one first.`,
      });
    }
    const checked = await checkTicker(ticker);
    if (checked instanceof Response) return checked;
    const now = deps.now();
    const data: WatchRecord = {
      ticker,
      addedOn: todayIn(now),
      addedCloseCents: checked?.closeCents ?? null,
      createdAt: now.toISOString(),
    };
    const id = newId();
    await store.put('watch', { id, data });
    return json(200, { ok: true, id });
  }

  /**
   * A pasted list: each new ticker is checked while the hourly price allowance lasts (an unknown
   * one isn't added); once it's used up, the rest are added as typed and get their prices with
   * the next refresh, which marks any the price source doesn't know.
   */
  async function addManyWatches(req: Request) {
    const b = await body(req, watchAddManySchema);
    if (failed(b)) return b.response;
    const tickers = [...new Set(b.data.tickers)];
    const watches = await store.list('watch', watchRecordSchema);
    const watched = new Set(watches.map((w) => w.data.ticker));
    const already = tickers.filter((t) => watched.has(t));
    const room = Math.max(0, MAX_WATCH - watches.length);
    const candidates = tickers.filter((t) => !watched.has(t));

    const notFound: string[] = [];
    const toAdd: { ticker: string; quote: QuoteRecord | null }[] = [];
    let budgetGone = false;
    // Three at a time, like a refresh: each check is a few requests to Tiingo and the SEC.
    const check = async (queue: string[]) => {
      for (let t = queue.shift(); t !== undefined; t = queue.shift()) {
        const found = budgetGone ? 'later' : await lookUpTicker(t, false);
        if (found === 'unknown') notFound.push(t);
        else {
          if (found === 'over-budget') budgetGone = true;
          toAdd.push({ ticker: t, quote: typeof found === 'string' ? null : found });
        }
      }
    };
    // Fill the room in rounds: a ticker that isn't found frees its place for the next in line.
    while (toAdd.length < room && candidates.length > 0) {
      const batch = candidates.splice(0, room - toAdd.length);
      await Promise.all([check(batch), check(batch), check(batch)]);
    }
    const full = candidates;
    const tried = tickers.filter((t) => toAdd.some((a) => a.ticker === t));

    const now = deps.now();
    const entries = tried.flatMap((ticker) => {
      const add = toAdd.find((a) => a.ticker === ticker);
      if (!add) return [];
      const data: WatchRecord = {
        ticker,
        addedOn: todayIn(now),
        addedCloseCents: add.quote?.closeCents ?? null,
        createdAt: now.toISOString(),
      };
      return [{ id: newId(), data }];
    });
    await store.putMany('watch', entries);
    const waiting = quoteDeps()?.prices ? toAdd.filter((a) => a.quote === null).length : 0;
    log.info('watch.added_many', {
      added: entries.length,
      already: already.length,
      notFound: notFound.length,
      full: full.length,
      waiting,
    });
    return json(200, {
      ok: true,
      added: entries.length,
      already: already.length,
      waiting,
      notFound,
      full,
    });
  }

  async function deleteWatch(req: Request) {
    const b = await body(req, watchDeleteSchema);
    if (failed(b)) return b.response;
    const existing = await store.get('watch', b.data.id, watchRecordSchema);
    if (!existing) return errors.notFound();
    await store.delete('watch', [b.data.id]);
    const q = quoteDeps();
    if (q) await dropQuoteIfUnused(q, existing.ticker);
    return json(200, { ok: true });
  }

  /** "Refresh prices": anything fetched more than an hour ago (prices change once a day). */
  async function refreshPrices() {
    const q = quoteDeps();
    if (!q?.prices) {
      return json(409, { error: "Prices aren't set up yet. Run npm run setup-env:shares." });
    }
    // The market factors first: the stocks fetched below read them, and the market's return is
    // one price request, which the stocks would leave no allowance for. The wait comes out of
    // the time the stocks get, so the whole refresh stays inside the limit.
    const started = Date.now();
    const factorFile = deps.shares?.factorFile;
    if (factorFile) {
      await refreshFactorsWithin({ store, now: deps.now, factorFile, prices: q.prices });
    }
    const tally = await refreshShares(
      q,
      REFRESH_PRICES_AFTER_MS,
      REFRESH_TIME_BUDGET_MS - (Date.now() - started),
    );
    log.info('quotes.refreshed', { ...tally });
    // Stocks fetched just now may bring last month's snapshot to its last close.
    const snapshotId = deps.shares?.snapshotId;
    if (snapshotId) {
      try {
        const done = await upgradeMonthEnds({ store, now: deps.now, snapshotId });
        if (done.upgraded > 0) log.info('snapshot.upgraded', { ...done });
        // The paper record reads every month-end: work it out again with what just came in.
        await savePaperRecord({ store, now: deps.now });
      } catch (error) {
        log.warn('snapshot.upgrade_failed', errorFields(error));
      }
    }
    return json(200, { ok: true, ...tally });
  }

  const actions = new Map<string, (r: Request) => Promise<Response>>([
    ['txn', editTxn],
    ['plan-save', savePlan],
    ['manual-save', saveManual],
    ['log-save', saveLog],
    ['report-save', saveReport],
    ['report-decision', decideReport],
    ['report-delete', deleteReport],
    ['log-delete', deleteLog],
    ['manual-delete', deleteManual],
    ['card-import', importCard],
    ['plan-delete', deletePlan],
    ['account', editAccount],
    ['rule-create', createRule],
    ['rule-delete', deleteRule],
    ['rule-move', moveRule],
    ['budget', editBudget],
    ['budget-move', editBudgetMove],
    ['category-create', createCategory],
    ['category-rename', renameCategory],
    ['category-budget-kind', setCategoryBudgetKind],
    ['category-delete', deleteCategory],
    ['settings', editSettings],
    ['lot-save', saveLot],
    ['lot-delete', deleteLot],
    ['watch-add', addWatch],
    ['watch-add-many', addManyWatches],
    ['watch-delete', deleteWatch],
    ['prices-refresh', refreshPrices],
  ]);

  return withErrorHandling('edit', async (req) => {
    const action = new URL(req.url).searchParams.get('action');
    const run = action === null ? undefined : actions.get(action);
    if (!run) return errors.notFound();
    if (req.method !== 'POST') return errors.method('POST');
    if (!hasAllowedOrigin(req, deps.config.allowedOrigins)) return errors.badOrigin();
    if (!(await hasValidSession(req, session))) return errors.unauthorized();
    return run(req);
  });
}
