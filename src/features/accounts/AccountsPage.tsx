/**
 * Accounts: net worth as a sentence, then each bank's accounts with balances. Each account has a
 * switch to leave it out of net worth and, once both names are set, a choice of whose it is (for
 * the person switcher). Closed accounts stay listed, muted, for their history. Follows the
 * switcher: one person's view lists only their own accounts. Each credit card says what its own
 * transactions show: the last payment, any interest or fees, and on a card with a 0% offer the
 * likely minimum (cards.ts, the same figures the reports get). A card added by hand, like an Apple
 * Card Plaid can't reach, takes its own transactions export (Import transactions) and then reads
 * the same as a linked card.
 */
import { useEffect, useId, useState, type ChangeEvent, type ReactNode } from 'react';
import { cardActivity } from '../../lib/cards';
import { addMonths, formatDay, monthOf, todayIn } from '../../lib/dates';
import { monthName } from '../../lib/headline';
import { monthsBetween } from '../../lib/periods';
import type { AccountRow } from '../../lib/dataSchemas';
import { TIME_ZONE } from '../../lib/config';
import { MANUAL_KINDS } from '../../lib/editSchemas';
import { balanceIsStale, kindOf, rateText } from '../../lib/manual';
import { formatCents } from '../../lib/money';
import { MANUAL_ITEM_ID } from '../../lib/plaidSchemas';
import { isDebt, netWorth } from '../../lib/networth';
import { api, ApiError } from '../../app/api';
import type { Owner, People } from '../../lib/commonSchemas';
import { accountKindLabel } from '../../lib/accountNames';
import { unownedAccounts, viewName } from '../../lib/people';
import { useAppData } from '../../app/dataContext';
import { useScopedData, useView } from '../../app/viewContext';
import { SyncStatus } from '../../app/SyncStatus';
import { AlertIcon } from '../../app/icons';
import { Button, GroupedList, Page, Problem, Section } from '../../app/ui';
import { NoBanksYet } from '../placeholder/NoBanksYet';
import { ManualForm } from './ManualForm';

function describeAccount(a: AccountRow): string {
  const label = accountKindLabel(a.plaid.subtype, a.plaid.type);
  return a.plaid.mask ? `${label} ending ${a.plaid.mask}` : label;
}

function balanceText(a: AccountRow): string {
  if (a.plaid.currentCents === null) return 'No balance reported';
  const amount = formatCents(a.plaid.currentCents, { sign: 'never' });
  if (a.plaid.currency !== 'USD') return `${amount} (${a.plaid.currency ?? 'other currency'})`;
  return isDebt(a) ? `${amount} owed` : amount;
}

function OwnerChoice({
  account,
  people,
  onError,
}: {
  account: AccountRow;
  people: People;
  onError: (m: string) => void;
}) {
  const { reload } = useAppData();
  const [owner, setOwner] = useState<Owner | ''>(account.user.owner ?? '');
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function choose(next: Owner | '') {
    const before = owner;
    setOwner(next);
    setSaving(true);
    try {
      await api('/api/edit/account', {
        body: { id: account.id, owner: next === '' ? null : next },
      });
      reload();
    } catch (e) {
      setOwner(before);
      onError(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <label htmlFor={id} className="flex min-h-11 flex-wrap items-center gap-3 self-start">
      Whose account
      <select
        id={id}
        className="min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
        value={owner}
        disabled={saving}
        onChange={(e) => void choose(e.target.value as Owner | '')}
      >
        <option value="">Not set yet</option>
        <option value="p1">{people.p1}</option>
        <option value="p2">{people.p2}</option>
        <option value="joint">Joint</option>
      </select>
    </label>
  );
}

/**
 * The day a linked card's payment is due each month. Plaid doesn't send it, so it's typed here;
 * Month lists the cards due in the next week from it. A card added by hand keeps its due day in
 * its own terms instead.
 */
function DueDayChoice({ account, onError }: { account: AccountRow; onError: (m: string) => void }) {
  const { reload } = useAppData();
  const [day, setDay] = useState(account.user.dueDay ? String(account.user.dueDay) : '');
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function choose(next: string) {
    const before = day;
    setDay(next);
    setSaving(true);
    try {
      await api('/api/edit/account', {
        body: { id: account.id, dueDay: next === '' ? null : Number(next) },
      });
      reload();
    } catch (e) {
      setDay(before);
      onError(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <label htmlFor={id} className="flex min-h-11 flex-wrap items-center gap-3 self-start">
      Payment due on the
      <select
        id={id}
        className="min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink"
        value={day}
        disabled={saving}
        onChange={(e) => void choose(e.target.value)}
      >
        <option value="">Not set</option>
        {Array.from({ length: 31 }, (_, i) => (
          <option key={i + 1} value={String(i + 1)}>
            {ordinal(i + 1)}
          </option>
        ))}
      </select>
    </label>
  );
}

function AccountItem({
  account,
  onError,
  children,
}: {
  account: AccountRow;
  onError: (m: string) => void;
  /** Extra lines: a hand-typed account's terms, or a card's payments and interest. */
  children?: ReactNode;
}) {
  const { reload } = useAppData();
  const { people } = useView();
  const [counted, setCounted] = useState(!account.user.hidden);
  const [saving, setSaving] = useState(false);
  const switchId = useId();

  async function toggle(next: boolean) {
    setCounted(next);
    setSaving(true);
    try {
      await api('/api/edit/account', { body: { id: account.id, hidden: !next } });
      reload();
    } catch (e) {
      setCounted(!next);
      onError(e instanceof ApiError ? e.message : 'Saving failed. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className={`flex flex-col gap-1 p-4 ${account.closed ? 'text-ink-2' : ''}`}>
      <div className="flex items-baseline justify-between gap-4">
        <p className="font-semibold">{account.plaid.name}</p>
        <p className="tabular shrink-0 text-right">{balanceText(account)}</p>
      </div>
      <p className="text-small text-ink-2">
        {account.manual ? MANUAL_KINDS[kindOf(account)].label : describeAccount(account)}
        {account.closed && '. Closed: the bank no longer reports it.'}
      </p>
      {children}
      {!account.closed && (
        <label htmlFor={switchId} className="flex min-h-11 items-center gap-3 self-start">
          <input
            id={switchId}
            type="checkbox"
            className="size-5 accent-cobalt"
            checked={counted}
            disabled={saving}
            onChange={(e) => void toggle(e.target.checked)}
          />
          Count in net worth
        </label>
      )}
      {/* Closed accounts too, so their history lands in the right person's view. */}
      {people && <OwnerChoice account={account} people={people} onError={onError} />}
    </li>
  );
}

const ordinal = (n: number) =>
  `${String(n)}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const setOn = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  timeZone: TIME_ZONE,
});

/** A hand-typed account's rate, payment, due day and when its balance was last set. */
function ManualDetails({ account, onEdit }: { account: AccountRow; onEdit: () => void }) {
  const m = account.manual;
  if (!m) return null;
  const terms = [
    m.aprBps !== undefined && `${rateText(m.aprBps)} interest`,
    m.minimumCents !== undefined &&
      `${formatCents(m.minimumCents)} a month${m.dueDay ? `, due on the ${ordinal(m.dueDay)}` : ''}`,
    m.minimumCents === undefined && m.dueDay && `Due on the ${ordinal(m.dueDay)}`,
  ].filter(Boolean);
  const stale = balanceIsStale(m.updatedAt, new Date());
  return (
    <>
      {terms.length > 0 && <p className="text-small text-ink-2">{terms.join('. ')}.</p>}
      <p
        className={`flex items-start gap-2 text-small ${stale ? 'font-semibold text-mulberry' : 'text-ink-2'}`}
      >
        {stale && <AlertIcon className="mt-0.5 size-4 shrink-0" />}
        <span>
          Balance set {setOn.format(new Date(m.updatedAt))}.
          {stale && ' Update it from your latest statement.'}
        </span>
      </p>
      <Button
        kind="quiet"
        className="self-start"
        aria-label={`Update ${account.plaid.name}`}
        onClick={onEdit}
      >
        Update balance
      </Button>
    </>
  );
}

const dayText = (date: string) => formatDay(date).split(', ')[1] ?? date;

/**
 * Import a card's own export (Apple Card CSV) onto a card added by hand. The server parses and
 * checks it; importing overlapping months again adds only what's new.
 */
function ImportCard({ account }: { account: AccountRow }) {
  const { reload } = useAppData();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const inputId = useId();
  const helpId = useId();

  async function upload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ added: number; alreadyHere: number }>('/api/edit/card-import', {
        body: { id: account.id, csv: await file.text() },
      });
      const added = r.added === 1 ? '1 transaction' : `${String(r.added)} transactions`;
      setMessage({
        ok: true,
        text:
          r.alreadyHere > 0
            ? `Added ${added}. ${String(r.alreadyHere)} were already here.`
            : `Added ${added}.`,
      });
      reload();
    } catch (err) {
      setMessage({
        ok: false,
        text: err instanceof ApiError ? err.message : 'Importing failed. Try again.',
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor={inputId}
        className="inline-flex min-h-11 cursor-pointer items-center self-start rounded-lg font-semibold text-cobalt has-focus-visible:outline-2 has-focus-visible:outline-cobalt"
      >
        Import transactions
        <input
          id={inputId}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          aria-describedby={helpId}
          disabled={busy}
          onChange={(e) => void upload(e)}
        />
      </label>
      <p id={helpId} className="text-small text-ink-2">
        For Apple Card: at card.apple.com, choose the dates and export as CSV. Or in Wallet, tap the
        card, then Card Balance, a statement, and Export Transactions.
      </p>
      <div role="status" aria-live="polite">
        {message &&
          (message.ok ? (
            <p className="text-small text-pine">{message.text}</p>
          ) : (
            <Problem>{message.text}</Problem>
          ))}
      </div>
    </div>
  );
}

/**
 * A linked credit card's activity in plain sentences: its last payment and usual day, interest and
 * fees over the last 12 months (or since its history starts), and the likely minimum when a 0%
 * offer is tied to it. Reads the year of transactions Insights also loads.
 */
function CardDetails({ account }: { account: AccountRow }) {
  const { data, ensureMonths } = useAppData();
  const today = todayIn(new Date());
  const months = monthsBetween(addMonths(monthOf(today), -12), monthOf(today));
  const key = months.join(',');
  useEffect(() => {
    ensureMonths(key.split(','));
  }, [ensureMonths, key]);
  if (!data || !months.every((m) => data.months.includes(m))) return null;

  const promo = data.plans.some(
    (p) => p.data.type === 'promo' && p.data.status === 'active' && p.data.accountId === account.id,
  );
  const c = cardActivity({
    accountId: account.id,
    balanceCents: account.plaid.currentCents,
    carriesBalance: promo,
    today,
    txns: data.transactions.map((t) => t.data),
  });
  if (c.historyFrom === null) return null;
  const yearStart = `${addMonths(monthOf(today), -11)}-01`;
  const span =
    c.historyFrom > yearStart ? `since ${monthName(monthOf(c.historyFrom))}` : 'in the last year';
  const last = c.payments[0];
  const lines = [
    last
      ? `Last paid ${formatCents(last.cents)} on ${dayText(last.date)}${c.usualPaymentDay ? `, usually around the ${ordinal(c.usualPaymentDay)}` : ''}.`
      : `No payments ${span}.`,
    c.likelyMinimum &&
      `Likely minimum about ${formatCents(c.likelyMinimum.cents)}, from the last small payment.`,
    c.feesLast12MonthsCents > 0 && `Fees ${span}: ${formatCents(c.feesLast12MonthsCents)}.`,
  ].filter(Boolean);
  return (
    <>
      <p className="text-small text-ink-2">{lines.join(' ')}</p>
      {c.interestLast12MonthsCents > 0 ? (
        <p className="flex items-start gap-2 text-small font-semibold text-mulberry">
          <AlertIcon className="mt-0.5 size-4 shrink-0" />
          <span>
            Interest charged {span}: {formatCents(c.interestLast12MonthsCents)}.
          </span>
        </p>
      ) : (
        last && <p className="text-small text-ink-2">No interest charged {span}.</p>
      )}
    </>
  );
}

/**
 * Accounts with no owner yet, and one tap to mark them all (each still changeable one by one).
 * Saves them one at a time through the same edit as the per-account choice, then reloads.
 */
function AssignAll({
  ids,
  people,
  onError,
}: {
  ids: readonly string[];
  people: People;
  onError: (m: string) => void;
}) {
  const { reload } = useAppData();
  const [busy, setBusy] = useState(false);

  async function assign(owner: Owner) {
    setBusy(true);
    try {
      for (const id of ids) await api('/api/edit/account', { body: { id, owner } });
    } catch (e) {
      onError(e instanceof ApiError ? e.message : 'Saving failed part-way. Try again.');
    } finally {
      setBusy(false);
      reload();
    }
  }

  const count = ids.length;
  return (
    <div className="flex flex-col gap-2">
      <p>
        {count === 1 ? '1 account has' : `${String(count)} accounts have`} no owner yet, so{' '}
        {count === 1 ? 'it shows' : 'they show'} only in Combined. Choose whose each one is below,
        or mark {count === 1 ? 'it' : 'them all'} at once:
      </p>
      <div className="flex flex-wrap gap-2">
        {(['p1', 'p2', 'joint'] as const).map((owner) => (
          <Button
            key={owner}
            kind="quiet"
            className="px-3"
            disabled={busy}
            onClick={() => void assign(owner)}
          >
            {owner === 'joint' ? 'All joint' : `All ${people[owner]}'s`}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function AccountsPage() {
  const { data, error, reload } = useScopedData();
  const [editingManual, setEditingManual] = useState<string | null>(null);
  const { view, people } = useView();
  const [problem, setProblem] = useState<string | null>(null);

  if (data?.banks.length === 0) return <NoBanksYet title="Accounts" />;

  const accounts = data?.accounts ?? [];
  const worth = netWorth(accounts.map((a) => a));
  const unowned = view === 'combined' && people ? unownedAccounts(accounts) : 0;
  const byBank = (data?.banks ?? []).map((bank) => ({
    bank,
    accounts: accounts
      .filter((a) => a.itemId === bank.id)
      .sort(
        (a, b) => Number(a.closed) - Number(b.closed) || a.plaid.name.localeCompare(b.plaid.name),
      ),
  }));
  // One person's view lists only the banks where they have an account.
  const shown = view === 'combined' ? byBank : byBank.filter((b) => b.accounts.length > 0);
  const manual = accounts
    .filter((a) => a.itemId === MANUAL_ITEM_ID)
    .sort((a, b) => a.plaid.name.localeCompare(b.plaid.name));
  const finishManual = (saved: boolean) => {
    setEditingManual(null);
    if (saved) reload();
  };

  return (
    <Page title="Accounts" status={<SyncStatus />}>
      {error && <Problem>{error}</Problem>}
      {problem && <Problem>{problem}</Problem>}
      {data && (
        <div className="flex flex-col gap-2">
          <p className="text-display font-semibold">
            {view === 'combined' ? 'Your' : `${viewName(view, people)}'s`} net worth is{' '}
            <span className="tabular">{formatCents(worth.netCents, { wholeDollars: true })}</span>.
          </p>
          <p className="text-ink-2">
            <span className="tabular">{formatCents(worth.assetsCents)}</span> in cash and
            investments, minus <span className="tabular">{formatCents(worth.debtsCents)}</span> owed
            on cards and loans.
          </p>
          {(worth.otherCurrency > 0 || worth.noBalance > 0) && (
            <p className="text-small text-ink-2">
              Left out:{' '}
              {[
                worth.otherCurrency > 0 &&
                  `${String(worth.otherCurrency)} in another currency (not converted)`,
                worth.noBalance > 0 && `${String(worth.noBalance)} with no balance reported`,
              ]
                .filter(Boolean)
                .join(', ')}
              .
            </p>
          )}
        </div>
      )}
      {unowned > 0 && people && (
        <AssignAll
          ids={accounts.filter((a) => !a.closed && a.user.owner === undefined).map((a) => a.id)}
          people={people}
          onError={setProblem}
        />
      )}
      {view !== 'combined' && shown.length === 0 && data && (
        <p>
          No accounts are marked as {viewName(view, people)}&apos;s yet. Switch to Combined and
          choose whose each account is.
        </p>
      )}
      {shown.map(({ bank, accounts: list }) => (
        <Section key={bank.id} id={`bank-${bank.id}`} title={bank.name}>
          {list.length === 0 ? (
            <p className="text-ink-2">No accounts yet. They appear after the first sync.</p>
          ) : (
            <GroupedList label={`${bank.name} accounts`}>
              {list.map((a) => (
                <AccountItem key={a.id} account={a} onError={setProblem}>
                  {a.plaid.type === 'credit' && !a.closed && (
                    <>
                      <CardDetails account={a} />
                      <DueDayChoice account={a} onError={setProblem} />
                    </>
                  )}
                </AccountItem>
              ))}
            </GroupedList>
          )}
        </Section>
      ))}
      <Section id="manual-heading" title="Added by hand">
        <p className="text-ink-2">
          Loans and accounts Plaid can&apos;t reach, like a student loan servicer or Apple Card.
          They count in net worth; update the balance when your statement comes. A card can also
          import its transactions.
        </p>
        {manual.length > 0 && (
          <GroupedList label="Accounts added by hand">
            {manual.map((a) =>
              editingManual === a.id ? (
                <li key={a.id} className="p-2">
                  <ManualForm existing={a} people={people} onDone={finishManual} />
                </li>
              ) : (
                <AccountItem key={a.id} account={a} onError={setProblem}>
                  {a.plaid.type === 'credit' && <CardDetails account={a} />}
                  <ManualDetails
                    account={a}
                    onEdit={() => {
                      setEditingManual(a.id);
                    }}
                  />
                  {a.plaid.type === 'credit' && <ImportCard account={a} />}
                </AccountItem>
              ),
            )}
          </GroupedList>
        )}
        {editingManual === 'new' ? (
          <ManualForm existing={null} people={people} onDone={finishManual} />
        ) : (
          <Button
            kind="quiet"
            className="self-start"
            onClick={() => {
              setEditingManual('new');
            }}
          >
            Add an account by hand
          </Button>
        )}
      </Section>
    </Page>
  );
}
