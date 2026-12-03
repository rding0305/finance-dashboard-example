import { randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  accountRecordSchema,
  txnRecordSchema,
  type AccountRecord,
  type TxnRecord,
} from '../../../src/lib/plaidSchemas.js';
import { logRecordSchema } from '../../../src/lib/log.js';
import { reportRecordSchema } from '../../../src/lib/reports.js';
import { planRecordSchema } from '../../../src/lib/plans.js';
import { ruleRecordSchema } from '../../../src/lib/rules.js';
import {
  budgetRecordSchema,
  budgetsForMonths,
  limitsByOwnerForMonths,
  limitsForMonths,
} from '../budgets.js';
import { loadKeyring, recordId } from '../crypto.js';
import { MemoryBackend } from '../memoryBackend.js';
import { createSessionToken, SESSION_COOKIE } from '../session.js';
import { readSettings } from '../settings.js';
import { RecordStore } from '../store.js';
import { makeEditHandler } from './edit.js';

const ORIGIN = 'https://finance.example.test';
const NOW = new Date('2026-11-23T12:00:00Z');
const ring = loadKeyring({
  DATA_KEY_V1: randomBytes(32).toString('base64'),
  ID_HMAC_KEY: randomBytes(32).toString('base64'),
});
const secret = randomBytes(32);
const TXN = 'txnAAAAAAAAAAAAAAAAAAAA';
const ACCT = 'acctAAAAAAAAAAAAAAAAAAA';

function txn(overrides: Partial<TxnRecord['plaid']> = {}, user: TxnRecord['user'] = {}): TxnRecord {
  return {
    itemId: 'item',
    plaid: {
      accountId: ACCT,
      date: '2026-11-21',
      authorizedDate: null,
      name: 'WHOLEFDS',
      merchant: 'Whole Foods',
      cents: -8412,
      currency: 'USD',
      pending: false,
      category: 'FOOD_AND_DRINK',
      categoryDetailed: null,
      ...overrides,
    },
    user,
  };
}

let store: RecordStore;
let handler: ReturnType<typeof makeEditHandler>;
let cookie: string;
let ids: number;
/** The server's clock: a test may move it (and must sign in again for the new day). */
let clock = NOW;

beforeEach(async () => {
  clock = NOW;
  store = new RecordStore(new MemoryBackend(), ring, () => clock);
  ids = 0;
  handler = makeEditHandler({
    config: { sessionSecret: secret, allowedOrigins: [ORIGIN] },
    store,
    now: () => clock,
    newId: () => `rule${String(++ids).padStart(18, '0')}`,
    importedTxnId: (externalId) => recordId(ring, 'txn', externalId),
  });
  cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, NOW)}`;
  await store.put('txn', { id: TXN, data: txn(), month: '2026-11' });
});

function post(action: string, body: unknown, headers: Record<string, string> = {}) {
  return handler(
    new Request(`${ORIGIN}/api/edit?action=${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie, ...headers },
      body: JSON.stringify(body),
    }),
  );
}

const getTxn = () => store.get('txn', TXN, txnRecordSchema);

describe('access', () => {
  it('needs a session, our origin, POST and a known action', async () => {
    expect((await post('txn', { id: TXN, notes: 'x' }, { cookie: '' })).status).toBe(401);
    expect(
      (await post('txn', { id: TXN, notes: 'x' }, { origin: 'https://evil.example' })).status,
    ).toBe(403);
    expect((await post('toString', {})).status).toBe(404);
    const get = new Request(`${ORIGIN}/api/edit?action=txn`, { headers: { cookie } });
    expect((await handler(get)).status).toBe(405);
  });
});

describe('txn', () => {
  it('sets a category by hand, and can go back to Plaid’s', async () => {
    const res = await post('txn', { id: TXN, category: 'TRAVEL' });
    expect(res.status).toBe(200);
    expect((await getTxn())?.user).toEqual({ category: 'TRAVEL', categorySource: 'manual' });
    await post('txn', { id: TXN, category: null });
    expect((await getTxn())?.user).toEqual({});
  });

  it('refuses a category that does not exist', async () => {
    expect((await post('txn', { id: TXN, category: 'NOPE' })).status).toBe(422);
  });

  it('saves and removes notes, trimmed, and rejects control characters', async () => {
    await post('txn', { id: TXN, notes: '  for mom  ' });
    expect((await getTxn())?.user.notes).toBe('for mom');
    expect((await post('txn', { id: TXN, notes: 'a\u0007b' })).status).toBe(422);
    await post('txn', { id: TXN, notes: '' });
    expect((await getTxn())?.user.notes).toBeUndefined();
  });

  it('saves a split only when the parts add up to the charge exactly', async () => {
    const short = await post('txn', {
      id: TXN,
      split: [
        { category: 'FOOD_AND_DRINK', cents: -6412 },
        { category: 'HOME_IMPROVEMENT', cents: -1999 },
      ],
    });
    expect(short.status).toBe(422);
    const wrongSign = await post('txn', {
      id: TXN,
      split: [
        { category: 'FOOD_AND_DRINK', cents: -10412 },
        { category: 'HOME_IMPROVEMENT', cents: 2000 },
      ],
    });
    expect(wrongSign.status).toBe(422);
    const ok = await post('txn', {
      id: TXN,
      split: [
        { category: 'FOOD_AND_DRINK', cents: -6412 },
        { category: 'HOME_IMPROVEMENT', cents: -2000 },
      ],
    });
    expect(ok.status).toBe(200);
    expect((await getTxn())?.user.split).toHaveLength(2);
    await post('txn', { id: TXN, split: null });
    expect((await getTxn())?.user.split).toBeUndefined();
  });

  it('returns 404 for a transaction that does not exist and 422 for a bad id', async () => {
    expect((await post('txn', { id: 'missingAAAAAAAAAAAAAAA', notes: 'x' })).status).toBe(404);
    expect((await post('txn', { id: 'x', notes: 'x' })).status).toBe(422);
  });
});

describe('account', () => {
  const account: AccountRecord = {
    itemId: 'item',
    plaid: {
      name: 'Checking',
      officialName: null,
      mask: '0000',
      type: 'depository',
      subtype: 'checking',
      currentCents: 1,
      availableCents: 1,
      limitCents: null,
      currency: 'USD',
    },
    user: { hidden: false },
    closed: false,
  };

  it('hides and shows an account', async () => {
    await store.put('account', { id: ACCT, data: account });
    await post('account', { id: ACCT, hidden: true });
    expect((await store.get('account', ACCT, accountRecordSchema))?.user.hidden).toBe(true);
  });

  it('sets, changes and clears whose account it is, keeping the net-worth switch', async () => {
    await store.put('account', { id: ACCT, data: { ...account, user: { hidden: true } } });
    const user = async () => (await store.get('account', ACCT, accountRecordSchema))?.user;
    expect((await post('account', { id: ACCT, owner: 'p2' })).status).toBe(200);
    expect(await user()).toEqual({ hidden: true, owner: 'p2' });
    await post('account', { id: ACCT, owner: 'joint' });
    expect(await user()).toEqual({ hidden: true, owner: 'joint' });
    await post('account', { id: ACCT, owner: null });
    expect(await user()).toEqual({ hidden: true });
  });

  it('counts an account as savings or not, and goes back to the default, keeping the rest', async () => {
    await store.put('account', {
      id: ACCT,
      data: { ...account, user: { hidden: true, owner: 'p1' } },
    });
    const user = async () => (await store.get('account', ACCT, accountRecordSchema))?.user;
    expect((await post('account', { id: ACCT, savings: true })).status).toBe(200);
    expect(await user()).toEqual({ hidden: true, owner: 'p1', savings: true });
    await post('account', { id: ACCT, owner: 'p2' });
    expect(await user()).toEqual({ hidden: true, owner: 'p2', savings: true });
    await post('account', { id: ACCT, savings: null });
    expect(await user()).toEqual({ hidden: true, owner: 'p2' });
  });

  it("sets and clears a card's due day, which other edits keep", async () => {
    await store.put('account', {
      id: ACCT,
      data: { ...account, user: { hidden: false, owner: 'p2' } },
    });
    const user = async () => (await store.get('account', ACCT, accountRecordSchema))?.user;
    expect((await post('account', { id: ACCT, dueDay: 22 })).status).toBe(200);
    expect(await user()).toEqual({ hidden: false, owner: 'p2', dueDay: 22 });
    await post('account', { id: ACCT, hidden: true });
    await post('account', { id: ACCT, owner: 'p1' });
    expect(await user()).toEqual({ hidden: true, owner: 'p1', dueDay: 22 });
    await post('account', { id: ACCT, dueDay: null });
    expect(await user()).toEqual({ hidden: true, owner: 'p1' });
    expect((await post('account', { id: ACCT, dueDay: 32 })).status).toBe(422);
    expect((await post('account', { id: ACCT, dueDay: 0 })).status).toBe(422);
  });

  it('refuses an unknown owner or an edit that changes nothing', async () => {
    await store.put('account', { id: ACCT, data: account });
    expect((await post('account', { id: ACCT, owner: 'neighbour' })).status).toBe(422);
    expect((await post('account', { id: ACCT })).status).toBe(422);
  });
});

describe('rules', () => {
  const rule = { field: 'merchant', op: 'contains', text: 'whole', category: 'FOOD_AND_DRINK' };

  it('creates rules in order, moves and deletes them', async () => {
    const a = (await (await post('rule-create', rule)).json()) as { id: string; order: number };
    const b = (await (await post('rule-create', { ...rule, text: 'cafe' })).json()) as {
      id: string;
      order: number;
    };
    expect([a.order, b.order]).toEqual([0, 1]);
    await post('rule-move', { id: b.id, direction: 'up' });
    const after = await store.list('rule', ruleRecordSchema);
    expect(after.find((r) => r.id === b.id)?.data.order).toBe(0);
    expect(after.find((r) => r.id === a.id)?.data.order).toBe(1);
    await post('rule-delete', { id: a.id });
    expect((await store.list('rule', ruleRecordSchema)).map((r) => r.id)).toEqual([b.id]);
  });

  it('keeps the same rule once when it is made twice', async () => {
    const a = (await (await post('rule-create', rule)).json()) as { id: string };
    const b = (await (await post('rule-create', { ...rule, text: 'Whole' })).json()) as {
      id: string;
    };
    expect(b.id).toBe(a.id);
    expect(await store.list('rule', ruleRecordSchema)).toHaveLength(1);
    // A different category is a different rule.
    await post('rule-create', { ...rule, category: 'GENERAL_MERCHANDISE' });
    expect(await store.list('rule', ruleRecordSchema)).toHaveLength(2);
  });

  it('rejects a rule for an unknown category or with empty text', async () => {
    expect((await post('rule-create', { ...rule, category: 'NOPE' })).status).toBe(422);
    expect((await post('rule-create', { ...rule, text: '   ' })).status).toBe(422);
  });
});

describe('budget', () => {
  it('saves a month and carries it forward to later months', async () => {
    await post('budget', { month: '2026-10', limits: { FOOD_AND_DRINK: 40000 } });
    const limits = await limitsForMonths(store, ['2026-09', '2026-10', '2026-11']);
    expect(limits).toEqual({
      '2026-09': {},
      '2026-10': { FOOD_AND_DRINK: 40000 },
      '2026-11': { FOOD_AND_DRINK: 40000 },
    });
  });

  it('keeps each person and the joint budget apart, and adds them up for Combined', async () => {
    await post('budget', { month: '2026-10', limits: { FOOD_AND_DRINK: 60000 } }); // joint
    await post('budget', {
      month: '2026-10',
      owner: 'p1',
      limits: { FOOD_AND_DRINK: 20000, TRAVEL: 5000 },
    });
    await post('budget', { month: '2026-11', owner: 'p2', limits: { FOOD_AND_DRINK: 15000 } });
    const byOwner = await limitsByOwnerForMonths(store, ['2026-10', '2026-11']);
    expect(byOwner['2026-11']).toEqual({
      p1: { FOOD_AND_DRINK: 20000, TRAVEL: 5000 }, // carried forward on its own
      p2: { FOOD_AND_DRINK: 15000 },
      joint: { FOOD_AND_DRINK: 60000 },
    });
    expect(byOwner['2026-10']?.p2).toEqual({});
    expect((await limitsForMonths(store, ['2026-11']))['2026-11']).toEqual({
      FOOD_AND_DRINK: 95000,
      TRAVEL: 5000,
    });
  });

  it('treats limits saved before per-person budgets as the joint budget', async () => {
    await store.put('budget', {
      id: 'budget-2026-09',
      data: { month: '2026-09', limits: { TRAVEL: 7000 } },
      month: '2026-09',
    });
    expect((await limitsByOwnerForMonths(store, ['2026-09']))['2026-09']?.joint).toEqual({
      TRAVEL: 7000,
    });
    await post('budget', { month: '2026-09', owner: 'joint', limits: { TRAVEL: 8000 } });
    expect(await store.get('budget', 'budget-2026-09', budgetRecordSchema)).toMatchObject({
      limits: { TRAVEL: 8000 },
    });
  });

  it('refuses an owner that is not a person or joint', async () => {
    expect(
      (await post('budget', { month: '2026-11', owner: 'neighbour', limits: {} })).status,
    ).toBe(422);
  });

  it('only accepts limits on spending categories, in whole cents', async () => {
    expect((await post('budget', { month: '2026-11', limits: { INCOME: 100 } })).status).toBe(422);
    expect((await post('budget', { month: '2026-11', limits: { TRAVEL: 1.5 } })).status).toBe(422);
    expect((await post('budget', { month: '2026-13', limits: {} })).status).toBe(422);
  });
});

describe('moves between flexible lines', () => {
  const JAN = '2027-01';
  const move = (over: Record<string, unknown> = {}) => ({
    key: 'report1:joint:GENERAL_MERCHANDISE:FOOD_AND_DRINK',
    from: 'GENERAL_MERCHANDISE',
    to: 'FOOD_AND_DRINK',
    cents: 6_000,
    ...over,
  });
  const error = async (res: Response) => ((await res.json()) as { error: string }).error;
  const inForce = async (months: string[]) => (await budgetsForMonths(store, months)).limits;

  beforeEach(async () => {
    clock = new Date('2027-01-16T17:00:00Z');
    cookie = `${SESSION_COOKIE}=${await createSessionToken(secret, 0, clock)}`;
    // Set in December, so January has no record of its own until something is saved for it.
    await post('budget', {
      month: '2026-12',
      limits: {
        FOOD_AND_DRINK: 20_000,
        GENERAL_MERCHANDISE: 15_000,
        MEDICAL: 10_000,
        RENT_AND_UTILITIES: 180_000,
      },
    });
    await store.put('txn', {
      id: 'txnJANSHOPAAAAAAAAAAAA',
      data: txn({ date: '2027-01-08', cents: -4_000, category: 'GENERAL_MERCHANDISE' }),
      month: JAN,
    });
  });

  it('moves an amount for this month only: next month starts from the limits as set', async () => {
    expect((await post('budget-move', { month: JAN, add: move() })).status).toBe(200);
    const limits = await inForce(['2026-12', JAN, '2027-02']);
    expect(limits[JAN]?.joint).toMatchObject({
      FOOD_AND_DRINK: 26_000,
      GENERAL_MERCHANDISE: 9_000,
    });
    expect(limits['2027-02']?.joint).toMatchObject({
      FOOD_AND_DRINK: 20_000,
      GENERAL_MERCHANDISE: 15_000,
    });
    expect(limits['2026-12']?.joint).toMatchObject({ FOOD_AND_DRINK: 20_000 });
    // The record keeps the limits as set, with the move beside them.
    expect(await store.get('budget', 'budget-2027-01', budgetRecordSchema)).toMatchObject({
      limits: { FOOD_AND_DRINK: 20_000, GENERAL_MERCHANDISE: 15_000 },
      moves: [move()],
    });
    expect((await budgetsForMonths(store, [JAN, '2027-02'])).moves).toEqual({
      [JAN]: { p1: [], p2: [], joint: [move()] },
    });
  });

  it('replaces a move made again from the same report line, and undoes one by its key', async () => {
    await post('budget-move', { month: JAN, add: move() });
    await post('budget-move', { month: JAN, add: move({ cents: 4_000 }) });
    expect((await inForce([JAN]))[JAN]?.joint).toMatchObject({
      FOOD_AND_DRINK: 24_000,
      GENERAL_MERCHANDISE: 11_000,
    });
    expect((await post('budget-move', { month: JAN, remove: move().key })).status).toBe(200);
    expect((await inForce([JAN]))[JAN]?.joint).toMatchObject({
      FOOD_AND_DRINK: 20_000,
      GENERAL_MERCHANDISE: 15_000,
    });
    expect((await budgetsForMonths(store, [JAN])).moves).toEqual({});
  });

  it('refuses a move below what the line has already spent, or beyond its limit', async () => {
    // $40 is spent in Shopping: $150 less $120 would leave $30.
    const spent = await post('budget-move', { month: JAN, add: move({ cents: 12_000 }) });
    expect(spent.status).toBe(422);
    expect(await error(spent)).toBe(
      "Shopping has $40 spent already, so its limit can't go to $30.",
    );
    const beyond = await post('budget-move', { month: JAN, add: move({ cents: 16_000 }) });
    expect(await error(beyond)).toBe('Shopping has $150 of limit, less than the $160 to move.');
    expect((await budgetsForMonths(store, [JAN])).moves).toEqual({});
  });

  it('refuses a line that is not flexible, has no limit, or belongs to another month', async () => {
    const setAside = await post('budget-move', { month: JAN, add: move({ to: 'MEDICAL' }) });
    expect(await error(setAside)).toBe('A move is between two flexible lines.');
    const bill = await post('budget-move', {
      month: JAN,
      add: move({ from: 'RENT_AND_UTILITIES' }),
    });
    expect(bill.status).toBe(422);
    const none = await post('budget-move', { month: JAN, add: move({ to: 'ENTERTAINMENT' }) });
    expect(await error(none)).toBe('Entertainment has no limit this month.');
    const other = await post('budget-move', { month: '2027-02', add: move() });
    expect(await error(other)).toBe('A move is for the current month only.');
    expect((await post('budget-move', { month: JAN })).status).toBe(422);
    expect(
      (await post('budget-move', { month: JAN, add: move({ to: 'GENERAL_MERCHANDISE' }) })).status,
    ).toBe(422);
  });

  it('keeps the move when the limits are edited, and refuses a limit below what moved out', async () => {
    await post('budget-move', { month: JAN, add: move() });
    const lowered = await post('budget', {
      month: JAN,
      limits: { FOOD_AND_DRINK: 20_000, GENERAL_MERCHANDISE: 5_000 },
    });
    expect(lowered.status).toBe(422);
    expect(await error(lowered)).toBe(
      'Shopping has $60 moved out of it this month. Keep its limit at that or more, or undo the move first.',
    );
    // Raising Food & drink's limit as set leaves the move on top of it.
    await post('budget', {
      month: JAN,
      limits: { FOOD_AND_DRINK: 25_000, GENERAL_MERCHANDISE: 15_000 },
    });
    const limits = await inForce([JAN, '2027-02']);
    expect(limits[JAN]?.joint).toEqual({ FOOD_AND_DRINK: 31_000, GENERAL_MERCHANDISE: 9_000 });
    expect(limits['2027-02']?.joint).toEqual({
      FOOD_AND_DRINK: 25_000,
      GENERAL_MERCHANDISE: 15_000,
    });
  });

  it("takes a deleted category's moves along with its limit", async () => {
    await post('budget-move', { month: JAN, add: move() });
    await post('category-delete', { key: 'GENERAL_MERCHANDISE', moveTo: 'ENTERTAINMENT' });
    expect(await store.get('budget', 'budget-2027-01', budgetRecordSchema)).toMatchObject({
      limits: { FOOD_AND_DRINK: 20_000, ENTERTAINMENT: 15_000 },
      moves: [move({ from: 'ENTERTAINMENT' })],
    });
  });

  it("counts only the owner's own spending once the two names are set", async () => {
    await post('settings', { people: { p1: 'Alex', p2: 'Sam' } });
    await post('budget', {
      month: JAN,
      owner: 'p1',
      limits: { FOOD_AND_DRINK: 20_000, GENERAL_MERCHANDISE: 15_000 },
    });
    // The $40 in Shopping is on an account that isn't Alex's, so his line has nothing spent.
    const res = await post('budget-move', {
      month: JAN,
      owner: 'p1',
      add: move({ key: 'report1:p1:shop:food', cents: 12_000 }),
    });
    expect(res.status).toBe(200);
    expect((await inForce([JAN]))[JAN]?.p1).toEqual({
      FOOD_AND_DRINK: 32_000,
      GENERAL_MERCHANDISE: 3_000,
    });
  });
});

describe('moves before December 2026', () => {
  it('are refused: lines are not budgeted by kind yet', async () => {
    await post('budget', {
      month: '2026-11',
      limits: { FOOD_AND_DRINK: 20_000, GENERAL_MERCHANDISE: 15_000 },
    });
    const res = await post('budget-move', {
      month: '2026-11',
      add: { key: 'r:1', from: 'GENERAL_MERCHANDISE', to: 'FOOD_AND_DRINK', cents: 1_000 },
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(
      'Moves between lines start with December 2026.',
    );
  });
});

describe('deleting a category with per-person limits', () => {
  it("moves each owner's limit within that owner's budget", async () => {
    await post('budget', {
      month: '2026-11',
      owner: 'p1',
      limits: { ENTERTAINMENT: 3000, TRAVEL: 1000 },
    });
    await post('budget', { month: '2026-11', limits: { ENTERTAINMENT: 5000 } });
    await post('category-delete', { key: 'ENTERTAINMENT', moveTo: 'TRAVEL' });
    const byOwner = await limitsByOwnerForMonths(store, ['2026-11']);
    expect(byOwner['2026-11']).toEqual({
      p1: { TRAVEL: 4000 },
      p2: {},
      joint: { TRAVEL: 5000 },
    });
  });
});

describe('categories', () => {
  it('creates and renames a category, refusing duplicate names', async () => {
    const created = (await (
      await post('category-create', { name: 'Groceries', kind: 'spending' })
    ).json()) as {
      key: string;
    };
    expect(created.key).toBe('C_GROCERIES');
    expect((await post('category-create', { name: 'groceries', kind: 'spending' })).status).toBe(
      422,
    );
    await post('category-rename', { key: 'C_GROCERIES', name: 'Food at home' });
    const settings = await readSettings(store);
    expect(settings.categories.find((c) => c.key === 'C_GROCERIES')?.name).toBe('Food at home');
  });

  it('sets how a spending category sits in the budget, and only a spending one', async () => {
    expect((await readSettings(store)).categories.find((c) => c.key === 'MEDICAL')).toEqual({
      key: 'MEDICAL',
      name: 'Medical',
      kind: 'spending',
    });
    await post('category-budget-kind', { key: 'MEDICAL', budgetKind: 'flexible' });
    const settings = await readSettings(store);
    expect(settings.categories.find((c) => c.key === 'MEDICAL')?.budgetKind).toBe('flexible');
    // Every other category is as it was.
    expect(settings.categories.filter((c) => c.budgetKind !== undefined)).toHaveLength(1);
    expect(
      (await post('category-budget-kind', { key: 'INCOME', budgetKind: 'bills' })).status,
    ).toBe(422);
    expect(
      (await post('category-budget-kind', { key: 'C_GONE', budgetKind: 'bills' })).status,
    ).toBe(422);
    expect((await post('category-budget-kind', { key: 'MEDICAL', budgetKind: 'pot' })).status).toBe(
      422,
    );
  });

  it('deleting moves transactions, split parts, rules and limits to the chosen category', async () => {
    await store.put('txn', {
      id: 'txnBBBBBBBBBBBBBBBBBBBB',
      data: txn(
        { category: 'TRAVEL' },
        {
          split: [
            { category: 'ENTERTAINMENT', cents: -4000 },
            { category: 'FOOD_AND_DRINK', cents: -4412 },
          ],
        },
      ),
      month: '2026-11',
    });
    await post('rule-create', {
      field: 'merchant',
      op: 'contains',
      text: 'x',
      category: 'ENTERTAINMENT',
    });
    await post('budget', { month: '2026-11', limits: { ENTERTAINMENT: 1000, TRAVEL: 500 } });
    await post('txn', { id: TXN, category: 'ENTERTAINMENT' });

    const res = await post('category-delete', { key: 'ENTERTAINMENT', moveTo: 'TRAVEL' });
    expect(res.status).toBe(200);
    expect((await getTxn())?.user.category).toBe('TRAVEL');
    const split = await store.get('txn', 'txnBBBBBBBBBBBBBBBBBBBB', txnRecordSchema);
    expect(split?.user.split?.[0]?.category).toBe('TRAVEL');
    expect((await store.list('rule', ruleRecordSchema))[0]?.data.category).toBe('TRAVEL');
    const budget = (await store.list('budget', budgetRecordSchema))[0]?.data.limits;
    expect(budget).toEqual({ TRAVEL: 1500 });
    expect((await readSettings(store)).categories.some((c) => c.key === 'ENTERTAINMENT')).toBe(
      false,
    );
  });

  it('moves charges that only had Plaid’s category too', async () => {
    await post('category-delete', { key: 'FOOD_AND_DRINK', moveTo: 'TRAVEL' });
    expect((await getTxn())?.user).toEqual({ category: 'TRAVEL', categorySource: 'manual' });
  });

  it('moves expected costs filed under it', async () => {
    const plan = {
      type: 'cost',
      name: 'Concert tickets',
      amountCents: 20_000,
      date: '2027-03-01',
      cadence: 'yearly',
      category: 'ENTERTAINMENT',
      status: 'active',
    };
    const { id } = (await (await post('plan-save', { plan })).json()) as { id: string };
    await post('category-delete', { key: 'ENTERTAINMENT', moveTo: 'TRAVEL' });
    expect(await store.get('plan', id, planRecordSchema)).toMatchObject({ category: 'TRAVEL' });
  });

  it('remembers where a deleted category went, for charges synced later', async () => {
    await post('category-delete', { key: 'ENTERTAINMENT', moveTo: 'TRAVEL' });
    await post('category-delete', { key: 'TRAVEL', moveTo: 'GENERAL_MERCHANDISE' });
    expect((await readSettings(store)).retiredCategories).toEqual({
      ENTERTAINMENT: 'GENERAL_MERCHANDISE',
      TRAVEL: 'GENERAL_MERCHANDISE',
    });
  });

  it('only moves a category into one of the same kind', async () => {
    const res = await post('category-delete', { key: 'TRANSFER_OUT', moveTo: 'FOOD_AND_DRINK' });
    expect(res.status).toBe(422);
  });

  it('will not delete Other, or move a category into itself', async () => {
    expect((await post('category-delete', { key: 'OTHER', moveTo: 'TRAVEL' })).status).toBe(422);
    expect((await post('category-delete', { key: 'TRAVEL', moveTo: 'TRAVEL' })).status).toBe(422);
  });
});

describe('settings', () => {
  it('saves the large-new-merchant threshold, at least $1', async () => {
    await post('settings', { unusualThresholdCents: 50000 });
    expect((await readSettings(store)).unusualThresholdCents).toBe(50000);
    expect((await post('settings', { unusualThresholdCents: 50 })).status).toBe(422);
  });

  it('saves the monthly saving target, removes it, and leaves the rest alone', async () => {
    expect((await readSettings(store)).savingTargetCents).toBeNull();
    await post('settings', { people: { p1: 'Alex', p2: 'Sam' } });
    await post('settings', { savingTargetCents: 300000 });
    const s = await readSettings(store);
    expect(s.savingTargetCents).toBe(300000);
    expect(s.people).toEqual({ p1: 'Alex', p2: 'Sam' });
    expect((await post('settings', { savingTargetCents: 50 })).status).toBe(422);
    expect((await post('settings', { savingTargetCents: 3000.5 })).status).toBe(422);
    // Another setting saved later keeps it.
    await post('settings', { unusualThresholdCents: 50000 });
    expect((await readSettings(store)).savingTargetCents).toBe(300000);
    await post('settings', { savingTargetCents: null });
    expect((await readSettings(store)).savingTargetCents).toBeNull();
  });

  it('saves the two names for the person switcher without touching the threshold', async () => {
    await post('settings', { unusualThresholdCents: 50000 });
    await post('settings', { people: { p1: ' Alex ', p2: 'Sam' } });
    const s = await readSettings(store);
    expect(s.people).toEqual({ p1: 'Alex', p2: 'Sam' });
    expect(s.unusualThresholdCents).toBe(50000);
    expect((await post('settings', { people: { p1: '', p2: 'Sam' } })).status).toBe(422);
    expect((await post('settings', {})).status).toBe(422);
  });

  it("saves one pool's order, once each, and refuses a bad id or pool", async () => {
    await post('settings', { people: { p1: 'Alex', p2: 'Sam' } });
    const a = 'planAAAAAAAAAAAAAAAAAA';
    const b = 'planBBBBBBBBBBBBBBBBBB';
    expect((await post('settings', { savingsOrder: { pool: 'p1', ids: [b, a, b] } })).status).toBe(
      200,
    );
    await post('settings', { savingsOrder: { pool: 'joint', ids: [a] } });
    const s = await readSettings(store);
    expect(s.savingsOrders).toEqual({ joint: [a], p1: [b, a], p2: [] });
    expect(s.people).toEqual({ p1: 'Alex', p2: 'Sam' });
    expect((await post('settings', { savingsOrder: { pool: 'p1', ids: ['../x'] } })).status).toBe(
      422,
    );
    expect((await post('settings', { savingsOrder: { pool: 'p3', ids: [a] } })).status).toBe(422);
    expect((await readSettings(store)).savingsOrders.p1).toEqual([b, a]);
  });

  it('starts every pool from the one order saved before savings were split', async () => {
    const a = 'planAAAAAAAAAAAAAAAAAA';
    await store.put('settings', { id: 'settings', data: { sessionEpoch: 0, savingsOrder: [a] } });
    expect((await readSettings(store)).savingsOrders).toEqual({ joint: [a], p1: [a], p2: [a] });
    await post('settings', { savingsOrder: { pool: 'p2', ids: [] } });
    expect((await readSettings(store)).savingsOrders).toEqual({ joint: [a], p1: [a], p2: [] });
  });
});

describe('plans', () => {
  const goal = {
    type: 'goal',
    kind: 'house',
    name: 'House down payment',
    targetCents: 6_000_000,
    targetMonth: '2028-06',
    status: 'active',
  };

  it('creates a plan with a new id and the time, then updates it keeping that time', async () => {
    const res = await post('plan-save', { plan: goal });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const saved = await store.get('plan', id, planRecordSchema);
    expect(saved).toMatchObject({ ...goal, createdAt: NOW.toISOString() });

    await post('plan-save', { id, plan: { ...goal, targetCents: 6_500_000, owner: 'joint' } });
    expect(await store.get('plan', id, planRecordSchema)).toMatchObject({
      targetCents: 6_500_000,
      owner: 'joint',
      createdAt: NOW.toISOString(),
    });
  });

  it('refuses a malformed plan, and an update to one that does not exist', async () => {
    expect((await post('plan-save', { plan: { ...goal, targetCents: 0 } })).status).toBe(422);
    expect((await post('plan-save', { plan: { ...goal, type: 'lottery' } })).status).toBe(422);
    expect((await post('plan-save', { id: 'missingAAAAAAAAAAAAAAA', plan: goal })).status).toBe(
      404,
    );
  });

  it('saves an expected cost in a spending category, and refuses any other category', async () => {
    const cost = {
      type: 'cost',
      name: 'Car insurance',
      amountCents: 90_000,
      date: '2027-02-01',
      cadence: 'semiannual',
      category: 'TRANSPORTATION',
      status: 'active',
    };
    expect((await post('plan-save', { plan: cost })).status).toBe(200);
    expect((await post('plan-save', { plan: { ...cost, category: 'INCOME' } })).status).toBe(422);
    expect((await post('plan-save', { plan: { ...cost, category: 'NOPE' } })).status).toBe(422);
  });

  it('deletes a plan', async () => {
    const { id } = (await (await post('plan-save', { plan: goal })).json()) as { id: string };
    expect((await post('plan-delete', { id })).status).toBe(200);
    expect(await store.get('plan', id, planRecordSchema)).toBeNull();
  });
});

describe('accounts typed in by hand', () => {
  const loan = {
    name: 'Edfinancial student loans',
    kind: 'student',
    balanceCents: 2_345_600,
    aprBps: 545,
    minimumCents: 28_000,
    dueDay: 12,
    owner: 'p1',
  };

  it('adds a loan as an account no bank owns, then updates its balance keeping its settings', async () => {
    const res = await post('manual-save', loan);
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const saved = await store.get('account', id, accountRecordSchema);
    expect(saved).toEqual({
      itemId: 'manual',
      plaid: {
        name: 'Edfinancial student loans',
        officialName: null,
        mask: null,
        type: 'loan',
        subtype: 'student',
        currentCents: 2_345_600,
        availableCents: null,
        limitCents: null,
        currency: 'USD',
      },
      user: { hidden: false, owner: 'p1' },
      closed: false,
      manual: { updatedAt: NOW.toISOString(), aprBps: 545, minimumCents: 28_000, dueDay: 12 },
    });

    await post('account', { id, hidden: true });
    await post('manual-save', { id, name: loan.name, kind: 'student', balanceCents: 2_300_000 });
    expect(await store.get('account', id, accountRecordSchema)).toMatchObject({
      plaid: { currentCents: 2_300_000 },
      user: { hidden: true, owner: 'p1' },
    });
  });

  it('never edits or deletes an account a bank reports', async () => {
    const bankAccount: AccountRecord = {
      itemId: 'item',
      plaid: {
        name: 'Checking',
        officialName: null,
        mask: '0000',
        type: 'depository',
        subtype: 'checking',
        currentCents: 1,
        availableCents: 1,
        limitCents: null,
        currency: 'USD',
      },
      user: { hidden: false },
      closed: false,
    };
    await store.put('account', { id: ACCT, data: bankAccount });
    expect((await post('manual-save', { ...loan, id: ACCT })).status).toBe(404);
    expect((await post('manual-delete', { id: ACCT })).status).toBe(404);
    expect(await store.get('account', ACCT, accountRecordSchema)).toEqual(bankAccount);
  });

  it('deletes a hand-typed account, and refuses nonsense', async () => {
    const { id } = (await (await post('manual-save', loan)).json()) as { id: string };
    expect((await post('manual-delete', { id })).status).toBe(200);
    expect(await store.get('account', id, accountRecordSchema)).toBeNull();
    expect((await post('manual-save', { ...loan, kind: 'lottery' })).status).toBe(422);
    expect((await post('manual-save', { ...loan, balanceCents: -5 })).status).toBe(422);
    expect((await post('manual-save', { ...loan, aprBps: 20_000 })).status).toBe(422);
  });
});

describe('log', () => {
  const entry = {
    type: 'income',
    date: '2026-11-15',
    text: 'Raise at work',
    amountCents: 600_000,
    owner: 'p1',
  };

  it('adds an entry with the time, updates it keeping that time, and deletes it', async () => {
    const { id } = (await (await post('log-save', { entry })).json()) as { id: string };
    expect(await store.get('log', id, logRecordSchema)).toEqual({
      ...entry,
      createdAt: NOW.toISOString(),
    });
    await post('log-save', { id, entry: { ...entry, text: 'Raise: 5%' } });
    expect(await store.get('log', id, logRecordSchema)).toMatchObject({
      text: 'Raise: 5%',
      createdAt: NOW.toISOString(),
    });
    expect((await post('log-delete', { id })).status).toBe(200);
    expect(await store.get('log', id, logRecordSchema)).toBeNull();
  });

  it('refuses an empty note, an unknown type, and an update to a missing entry', async () => {
    expect((await post('log-save', { entry: { ...entry, text: '  ' } })).status).toBe(422);
    expect((await post('log-save', { entry: { ...entry, type: 'gossip' } })).status).toBe(422);
    expect((await post('log-save', { id: 'missingAAAAAAAAAAAAAAA', entry })).status).toBe(404);
  });
});

describe('reports', () => {
  const facts = {
    kind: 'weekly',
    period: { from: '2026-11-17', to: '2026-11-23' },
    generatedAt: '2026-11-23T12:00:00.000Z',
    thisWeek: { spentCents: 106_500 },
  };
  const report = {
    kind: 'weekly',
    title: 'Week of November 17',
    headline: 'You spent $1,065 this week.',
    summary: 'Rent was most of it; groceries ran about $430.',
    sections: [{ heading: 'Spending', status: 'watch', paragraphs: ['You spent $1,065.'] }],
    steps: [{ id: 'review-groceries', text: 'Plan meals for the week.' }],
  };

  it('saves a report, listing the numbers it could not find in its facts', async () => {
    const res = await post('report-save', { report, facts });
    expect(res.status).toBe(200);
    const { id, unverified } = (await res.json()) as { id: string; unverified: string[] };
    expect(unverified).toEqual(['430']);
    const saved = await store.get('report', id, reportRecordSchema);
    expect(saved).not.toHaveProperty('facts');
    expect(saved).toMatchObject({
      period: facts.period,
      unverified: ['430'],
      decisions: {},
      createdAt: NOW.toISOString(),
    });
  });

  it('refuses a report whose kind does not match its data', async () => {
    const res = await post('report-save', { report: { ...report, kind: 'monthly' }, facts });
    expect(res.status).toBe(422);
  });

  it('records, changes and clears a decision on a step, and deletes a report', async () => {
    const { id } = (await (await post('report-save', { report, facts })).json()) as { id: string };
    await post('report-decision', { id, stepId: 'review-groceries', decision: 'done' });
    expect((await store.get('report', id, reportRecordSchema))?.decisions).toEqual({
      'review-groceries': 'done',
    });
    await post('report-decision', { id, stepId: 'review-groceries', decision: null });
    expect((await store.get('report', id, reportRecordSchema))?.decisions).toEqual({});
    expect(
      (await post('report-decision', { id, stepId: 'no-such-step', decision: 'done' })).status,
    ).toBe(404);
    expect((await post('report-delete', { id })).status).toBe(200);
    expect(await store.get('report', id, reportRecordSchema)).toBeNull();
  });
  it('keeps a reason only on "Not now": saved, kept, cleared, and dropped on "done"', async () => {
    const { id } = (await (await post('report-save', { report, facts })).json()) as { id: string };
    const reasons = async () => (await store.get('report', id, reportRecordSchema))?.reasons;
    const step = { id, stepId: 'review-groceries' };
    await post('report-decision', { ...step, decision: 'notnow', reason: 'We cook already' });
    expect(await reasons()).toEqual({ 'review-groceries': 'We cook already' });
    await post('report-decision', { ...step, decision: 'notnow' });
    expect(await reasons()).toEqual({ 'review-groceries': 'We cook already' });
    await post('report-decision', { ...step, decision: 'notnow', reason: '' });
    expect(await reasons()).toEqual({});
    await post('report-decision', { ...step, decision: 'notnow', reason: 'Later' });
    await post('report-decision', { ...step, decision: 'done' });
    expect(await reasons()).toEqual({});
  });

  it('quotes each charge it asks about as it is now, and refuses one that does not exist', async () => {
    await store.put('account', {
      id: ACCT,
      data: {
        itemId: 'item',
        plaid: {
          name: 'Savor',
          officialName: null,
          mask: '4321',
          type: 'credit',
          subtype: 'credit card',
          currentCents: 1,
          availableCents: null,
          limitCents: null,
          currency: 'USD',
        },
        user: { hidden: false },
        closed: false,
      },
    });
    const ask = { txnId: TXN, question: 'What was this for?', wants: 'note' };
    const res = await post('report-save', { report: { ...report, askAbout: [ask] }, facts });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect((await store.get('report', id, reportRecordSchema))?.asked).toEqual({
      [TXN]: {
        date: '2026-11-21',
        merchant: 'Whole Foods',
        cents: -8412,
        account: 'Savor ending 4321',
        notes: null,
        category: null,
        split: false,
      },
    });
    const missing = { ...ask, txnId: 'missingAAAAAAAAAAAAAAA' };
    expect(
      (await post('report-save', { report: { ...report, askAbout: [missing] }, facts })).status,
    ).toBe(422);
  });

  it('accepts totals of ledger charges, and refuses a total naming a charge not in it', async () => {
    const withLedger = { ...facts, ledger: { transactions: [{ id: TXN, cents: -8412 }] } };
    const r = { ...report, summary: 'Groceries came to $84.12.' };
    const ok = await post('report-save', {
      report: { ...r, workings: [{ label: 'Groceries', txnIds: [TXN] }] },
      facts: withLedger,
    });
    expect(((await ok.json()) as { unverified: string[] }).unverified).toEqual([]);
    const bad = await post('report-save', {
      report: { ...r, workings: [{ label: 'Groceries', txnIds: ['missingAAAAAAAAAAAAAAA'] }] },
      facts: withLedger,
    });
    expect(bad.status).toBe(422);
  });

  it('replaces the report for the same period, keeping decisions on steps it still has', async () => {
    const first = (await (await post('report-save', { report, facts })).json()) as { id: string };
    await post('report-decision', { id: first.id, stepId: 'review-groceries', decision: 'notnow' });
    const updated = {
      ...report,
      headline: 'Updated: you spent $1,065 this week.',
      steps: [...report.steps, { id: 'new-step', text: 'Something new.' }],
    };
    const res = await post('report-save', { report: updated, facts });
    const second = (await res.json()) as { id: string; replaced: boolean };
    expect(second).toMatchObject({ id: first.id, replaced: true });
    const saved = await store.get('report', first.id, reportRecordSchema);
    expect(saved?.content.headline).toBe('Updated: you spent $1,065 this week.');
    expect(saved?.decisions).toEqual({ 'review-groceries': 'notnow' });
    expect(await store.list('report', reportRecordSchema)).toHaveLength(1);
  });

  it('keeps the month budget changes start in, and refuses a change to a line not in its data', async () => {
    const monthly = {
      ...facts,
      kind: 'monthly',
      period: { from: '2026-10-01', to: '2026-10-31' },
      budgetPlanning: {
        startsIn: '2026-12',
        owners: [
          {
            owner: 'p2',
            limitsTotalCents: 5_000,
            roomCents: 0,
            lines: [{ categoryKey: 'GENERAL_SERVICES', limitCents: 5_000 }],
          },
        ],
      },
    };
    const change = { owner: 'p2', category: 'GENERAL_SERVICES', limitCents: 10_000, why: 'Rent.' };
    const ok = await post('report-save', {
      report: { ...report, kind: 'monthly', budgetChanges: [change] },
      facts: monthly,
    });
    const { id } = (await ok.json()) as { id: string };
    expect((await store.get('report', id, reportRecordSchema))?.budgetMonth).toBe('2026-12');
    const bad = await post('report-save', {
      report: { ...report, kind: 'monthly', budgetChanges: [{ ...change, category: 'TRAVEL' }] },
      facts: monthly,
    });
    expect(bad.status).toBe(422);
  });

  describe('a monthly report against the budget rules', () => {
    const monthly = {
      ...facts,
      kind: 'monthly',
      period: { from: '2026-12-01', to: '2026-12-31' },
      budgetPlanning: {
        startsIn: '2027-02',
        flexiblePlan: {
          billsExpectedCents: 240_000,
          setAsidesPerMonthCents: 40_000,
          flexibleTotalCents: 260_000,
          flexibleLimitsCents: 255_000,
        },
        owners: [
          {
            owner: 'p1',
            limitsTotalCents: 295_000,
            roomCents: 0,
            lines: [
              { categoryKey: 'FOOD_AND_DRINK', kind: 'flexible', limitCents: 80_000 },
              {
                categoryKey: 'MEDICAL',
                kind: 'setAside',
                limitCents: 10_000,
                yearlyCents: 120_000,
              },
            ],
          },
        ],
      },
    };
    const save = (budgetChanges: unknown[]) =>
      post('report-save', {
        report: { ...report, kind: 'monthly', budgetChanges },
        facts: monthly,
      });

    it('refuses flexible limits above the flexible total, and says by how much', async () => {
      const res = await save([
        { owner: 'p1', category: 'FOOD_AND_DRINK', limitCents: 90_000, why: 'It ran higher.' },
      ]);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe(
        'That report breaks a budget rule. After these changes the flexible limits add up to $2,650, $50 more than the flexible total of $2,600. Ask Claude to fix it.',
      );
      expect(await store.list('report', reportRecordSchema)).toHaveLength(0);
    });

    it("saves a set-aside's yearly amount with the twelfth kept for each month", async () => {
      const res = await save([
        {
          owner: 'p1',
          category: 'MEDICAL',
          yearlyCents: 100_000,
          // $1,200 to $1,000 a year frees $16.67 a month: the flexible total becomes $2,616.67.
          why: 'Medical ran under: $1,000 a year leaves a flexible total of $2,616.67.',
        },
      ]);
      expect(res.status).toBe(200);
      const { id } = (await res.json()) as { id: string };
      const saved = await store.get('report', id, reportRecordSchema);
      expect(saved?.content.budgetChanges[0]).toMatchObject({
        yearlyCents: 100_000,
        limitCents: 8_333,
      });
      // '430' is the base report's own unmatched figure; the new amounts all check out.
      expect(saved?.unverified).toEqual(['430']);
    });
  });
});

describe('a weekly report with moves', () => {
  const weekly = {
    kind: 'weekly',
    period: { from: '2027-01-10', to: '2027-01-16' },
    generatedAt: '2027-01-16T12:00:00.000Z',
    budgetMoves: {
      month: '2027-01',
      owners: [
        {
          owner: 'p2',
          lines: [
            {
              category: 'Food & drink',
              categoryKey: 'FOOD_AND_DRINK',
              limitCents: 20_000,
              spentCents: 16_000,
            },
            {
              category: 'Shopping',
              categoryKey: 'GENERAL_MERCHANDISE',
              limitCents: 15_000,
              spentCents: 4_000,
            },
          ],
        },
      ],
    },
  };
  const content = (cents: number) => ({
    kind: 'weekly',
    title: 'A week in January',
    headline: 'Food & drink is close to its limit.',
    summary: 'Shopping has room to spare.',
    sections: [],
    steps: [],
    budgetMoves: [
      {
        owner: 'p2',
        from: 'GENERAL_MERCHANDISE',
        to: 'FOOD_AND_DRINK',
        cents,
        why: 'Room to spare.',
      },
    ],
  });

  it('keeps the month its moves are for', async () => {
    const res = await post('report-save', { report: content(6_000), facts: weekly });
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    expect((await store.get('report', id, reportRecordSchema))?.budgetMonth).toBe('2027-01');
  });

  it('refuses a move below what the line has spent, and says why', async () => {
    const res = await post('report-save', { report: content(12_000), facts: weekly });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe(
      'That report breaks a budget rule. The moves would leave Shopping with a limit of $30, below the $40 already spent. Ask Claude to fix it.',
    );
  });
});

describe('importing a card export', () => {
  const CARD = 'cardAAAAAAAAAAAAAAAAAAA';
  const HEADER =
    'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By';
  const csv = [
    HEADER,
    "11/03/2026,11/04/2026,TRADER JOES,Trader Joe's,Grocery,Purchase,54.21,Sam",
    '11/03/2026,11/04/2026,COFFEE,Cafe,Restaurants,Purchase,4.50,Sam',
    '11/03/2026,11/04/2026,COFFEE,Cafe,Restaurants,Purchase,4.50,Sam',
    '11/05/2026,11/05/2026,PAYMENT,Payment,Payment,Payment,-100.00,Sam',
  ].join('\n');
  const card = (type = 'credit'): AccountRecord => ({
    itemId: 'manual',
    plaid: {
      name: 'Apple Card',
      officialName: null,
      mask: null,
      type,
      subtype: null,
      currentCents: 120_000,
      availableCents: null,
      limitCents: null,
      currency: 'USD',
    },
    user: { hidden: false, owner: 'p2' },
    closed: false,
    manual: { updatedAt: NOW.toISOString() },
  });
  const imported = async () =>
    (await store.list('txn', txnRecordSchema)).filter((t) => t.data.plaid.accountId === CARD);

  beforeEach(async () => {
    await store.put('account', { id: CARD, data: card() });
  });

  it('adds each row once, two identical coffees as two, and the same file again as nothing new', async () => {
    const first = await post('card-import', { id: CARD, csv });
    expect(await first.json()).toEqual({ ok: true, added: 4, alreadyHere: 0 });
    const rows = await imported();
    expect(rows).toHaveLength(4);
    expect(rows.find((t) => t.data.plaid.merchant === "Trader Joe's")?.data).toMatchObject({
      itemId: 'manual',
      plaid: { date: '2026-11-03', cents: -5421, category: 'FOOD_AND_DRINK', pending: false },
    });
    const again = await post('card-import', { id: CARD, csv });
    expect(await again.json()).toEqual({ ok: true, added: 0, alreadyHere: 4 });
    expect(await imported()).toHaveLength(4);
  });

  it('keeps a note added since, when the same row is imported again', async () => {
    await post('card-import', { id: CARD, csv });
    const joes = (await imported()).find((t) => t.data.plaid.merchant === "Trader Joe's");
    if (!joes) throw new Error('missing');
    await store.put('txn', {
      id: joes.id,
      data: { ...joes.data, user: { notes: 'Thanksgiving groceries' } },
      month: '2026-11',
    });
    await post('card-import', { id: CARD, csv });
    expect((await store.get('txn', joes.id, txnRecordSchema))?.user).toEqual({
      notes: 'Thanksgiving groceries',
    });
  });

  it('refuses a bank account, an account that is not a card, and a file that is not an export', async () => {
    expect((await post('card-import', { id: ACCT, csv })).status).toBe(404);
    await store.put('account', { id: CARD, data: card('loan') });
    expect((await post('card-import', { id: CARD, csv })).status).toBe(422);
    await store.put('account', { id: CARD, data: card() });
    const bad = await post('card-import', { id: CARD, csv: 'Date,Amount\n1,2' });
    expect(bad.status).toBe(422);
    expect(await imported()).toHaveLength(0);
  });

  it('deletes the imported transactions with the card', async () => {
    await post('card-import', { id: CARD, csv });
    expect((await post('manual-delete', { id: CARD })).status).toBe(200);
    expect(await imported()).toHaveLength(0);
    expect(await getTxn()).not.toBeNull();
  });
});
