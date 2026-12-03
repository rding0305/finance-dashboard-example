/**
 * More > Banks: link a bank, see each bank's sync status in words, reconnect, add new accounts,
 * remove (after an explicit confirmation), and refresh everything.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BankSummary } from '../../lib/dataSchemas';
import { refreshMessage, refreshReplySchema } from '../../lib/refreshMessage';
import { describeLastSync, isStale } from '../../lib/relativeTime';
import { api, ApiError } from '../../app/api';
import type { AppData as DataState } from '../../app/dataContext';
import { Button, GroupedList, Problem, Section } from '../../app/ui';
import { noticeFor, type LinkOutcome, type Notice } from './linkFlow';
import { viewName } from '../../lib/people';
import { useView } from '../../app/viewContext';
import { useBankLink } from './useBankLink';

/** When to reload after a link or reconnect, so the first sync's result shows up. */
export const SYNC_FOLLOW_UP_MS = 8000;

function accountsText(count: number): string {
  if (count === 0) return 'No accounts yet.';
  return `${count} account${count === 1 ? '' : 's'}.`;
}

function BankRow({
  bank,
  now,
  linkBusy,
  onReconnect,
  onAddAccounts,
  onRemoved,
}: {
  bank: BankSummary;
  now: Date;
  linkBusy: boolean;
  onReconnect: () => void;
  onAddAccounts: () => void;
  onRemoved: (notice: Notice) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const confirmRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (confirming) confirmRef.current?.focus();
  }, [confirming]);

  async function remove() {
    setRemoving(true);
    try {
      await api('/api/plaid-link/remove', { body: { itemId: bank.id, confirm: true } });
      onRemoved({ tone: 'ok', text: `${bank.name} is removed.` });
    } catch (e) {
      setRemoving(false);
      setConfirming(false);
      onRemoved({
        tone: 'problem',
        text: e instanceof ApiError ? e.message : 'Removing the bank failed. Try again.',
      });
    }
  }

  const synced = describeLastSync(bank.lastSyncAt, now);
  const stale = bank.lastSyncAt !== null && isStale(bank.lastSyncAt, now);

  return (
    <li className="flex flex-col gap-2 p-4">
      <p className="text-lead font-semibold">{bank.name}</p>

      {bank.status === 'login_required' ? (
        <>
          <Problem>{bank.name} needs you to sign in again before it can sync.</Problem>
          <Button className="self-start" disabled={linkBusy} onClick={onReconnect}>
            Reconnect
          </Button>
        </>
      ) : bank.status === 'error' ? (
        <Problem>The last sync failed. It tries again tonight, or use Refresh below.</Problem>
      ) : (
        <p className="text-ink-2">
          {accountsText(bank.accountCount)} {synced}.{stale && ' This may be out of date.'}
        </p>
      )}

      {/*
        Always offered, not only when Plaid says a new account exists: Plaid doesn't flag every
        new account, and a bank that stopped sharing its accounts is repaired the same way. It
        opens the bank's own list of accounts for this connection; nothing new is linked. A bank
        waiting for a sign-in gets Reconnect instead.
      */}
      {bank.status !== 'login_required' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {bank.newAccountsAvailable && <p>New accounts are available at {bank.name}.</p>}
          <Button
            kind="quiet"
            disabled={linkBusy}
            aria-label={`Add accounts at ${bank.name}`}
            onClick={onAddAccounts}
          >
            Add accounts
          </Button>
        </div>
      )}

      {confirming ? (
        <div className="mt-2 flex flex-col gap-3 rounded-lg border border-mulberry p-3">
          <p ref={confirmRef} tabIndex={-1}>
            Remove {bank.name}? Its accounts and transactions are deleted from this app, and Plaid
            stops sharing its data.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button kind="danger" disabled={removing} onClick={() => void remove()}>
              {removing ? 'Removing…' : 'Remove bank'}
            </Button>
            <Button
              kind="quiet"
              disabled={removing}
              onClick={() => {
                setConfirming(false);
              }}
            >
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <Button
          kind="subtle"
          className="self-start"
          onClick={() => {
            setConfirming(true);
          }}
        >
          Remove {bank.name}
        </Button>
      )}
    </li>
  );
}

export function BanksSection({
  data,
  now = () => new Date(),
}: {
  data: DataState;
  now?: () => Date;
}) {
  const [notice, setNotice] = useState<Notice>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { reload } = data;

  // The first sync after linking runs in the background; look again once it has had time.
  const followUp = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(
    () => () => {
      clearTimeout(followUp.current);
    },
    [],
  );

  const onOutcome = useCallback(
    (outcome: LinkOutcome) => {
      setNotice(noticeFor(outcome));
      reload();
      if (outcome.kind !== 'failed') {
        clearTimeout(followUp.current);
        followUp.current = setTimeout(reload, SYNC_FOLLOW_UP_MS);
      }
    },
    [reload],
  );
  const link = useBankLink(onOutcome);

  async function refresh() {
    setRefreshing(true);
    try {
      const reply = await api('/api/sync', { body: {}, schema: refreshReplySchema });
      const m = refreshMessage(reply);
      setNotice({ tone: m.ok ? 'ok' : 'problem', text: m.text });
      reload();
    } catch (e) {
      setNotice({ tone: 'problem', text: e instanceof ApiError ? e.message : 'Refresh failed.' });
    } finally {
      setRefreshing(false);
    }
  }

  const { view, people } = useView();
  const allBanks = data.data?.banks ?? [];
  // One person's view lists the banks holding their accounts; Combined lists every bank.
  const theirs = new Set(
    (data.data?.accounts ?? []).filter((a) => a.user.owner === view).map((a) => a.itemId),
  );
  const banks = view === 'combined' ? allBanks : allBanks.filter((b) => theirs.has(b.id));
  const elsewhere = allBanks.length - banks.length;
  const name = viewName(view, people);
  const current = now();

  return (
    <Section id="banks-heading" title="Banks">
      <div role="status" aria-live="polite">
        {notice &&
          (notice.tone === 'ok' ? (
            <p className="text-pine">{notice.text}</p>
          ) : (
            <Problem>{notice.text}</Problem>
          ))}
      </div>

      {data.error && <Problem>{data.error}</Problem>}

      {data.loading && !data.data ? (
        <p className="text-ink-2">Loading your banks…</p>
      ) : allBanks.length === 0 ? (
        <p>No banks linked yet. Link one to start bringing in transactions.</p>
      ) : banks.length === 0 ? (
        <p>
          None of the linked banks hold {name}&apos;s accounts yet. Choose whose each account is on
          Accounts.
        </p>
      ) : (
        <GroupedList label="Linked banks">
          {banks.map((bank) => (
            <BankRow
              key={bank.id}
              bank={bank}
              now={current}
              linkBusy={link.busy}
              onReconnect={() => void link.start({ kind: 'reconnect', itemId: bank.id })}
              onAddAccounts={() => void link.start({ kind: 'add-accounts', itemId: bank.id })}
              onRemoved={(n) => {
                setNotice(n);
                reload();
              }}
            />
          ))}
        </GroupedList>
      )}
      {elsewhere > 0 && banks.length > 0 && (
        <p className="text-small text-ink-2">
          Showing the banks that hold {name}&apos;s accounts. {elsewhere}{' '}
          {elsewhere === 1 ? 'other bank shows' : 'other banks show'} in Combined.
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <Button disabled={link.busy} onClick={() => void link.start({ kind: 'new' })}>
          {link.busy ? 'Opening Plaid…' : 'Link a bank'}
        </Button>
        {banks.length > 0 && (
          <Button kind="quiet" disabled={refreshing} onClick={() => void refresh()}>
            {refreshing ? 'Refreshing…' : 'Refresh all banks'}
          </Button>
        )}
      </div>
    </Section>
  );
}
