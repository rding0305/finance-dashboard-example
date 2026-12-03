/**
 * The line at the top of Month, Transactions and Accounts: when the data was last updated, a
 * Refresh button, what the last refresh found, and any bank that needs attention.
 */
import { Link } from 'react-router';
import { describeLastSync, isStale } from '../lib/relativeTime';
import { newestSync, useAppData } from './dataContext';
import { Button, Problem } from './ui';

export function SyncStatus({ now = () => new Date() }: { now?: () => Date }) {
  const { data, syncing, refresh, lastRefresh } = useAppData();
  if (!data || data.banks.length === 0) return null;

  const newest = newestSync(data);
  const iso = newest === null ? null : new Date(newest).toISOString();
  const updated = syncing
    ? 'Updating…'
    : describeLastSync(iso, now())
        .replace(/^Synced/, 'Updated')
        .replace('Not synced yet', 'Not updated yet');
  const needReconnect = data.banks.filter((b) => b.status === 'login_required');

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-2">
        <p className="text-small text-ink-2" aria-live="polite">
          {updated}
          {!syncing && iso !== null && isStale(iso, now()) && '. This may be out of date'}
          {!syncing && '.'}
        </p>
        <Button
          kind="quiet"
          className="text-small"
          disabled={syncing}
          onClick={() => void refresh()}
        >
          Refresh
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {lastRefresh &&
          !syncing &&
          (lastRefresh.ok ? (
            <p className="text-small text-pine">{lastRefresh.text}</p>
          ) : (
            <Problem>{lastRefresh.text}</Problem>
          ))}
      </div>
      {needReconnect.map((bank) => (
        <div key={bank.id} className="flex flex-wrap items-center gap-x-2">
          <Problem>{bank.name} needs you to sign in again before it can sync.</Problem>
          <Link to="/more" className="min-h-11 content-center font-semibold text-cobalt">
            Reconnect in More
          </Link>
        </div>
      ))}
    </div>
  );
}
