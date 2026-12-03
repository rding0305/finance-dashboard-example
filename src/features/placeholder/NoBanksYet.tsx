/** The empty state for any tab before a bank is linked: an invitation, not an empty dashboard. */
import { Link } from 'react-router';
import { Page } from '../../app/ui';

export function NoBanksYet({ title }: { title: string }) {
  return (
    <Page title={title}>
      <div className="flex flex-col gap-4">
        <p className="text-display font-semibold">Link a bank to get started.</p>
        <p className="text-ink-2">
          Transactions, balances and budgets fill in once a bank is linked.
        </p>
        <Link
          to="/more"
          className="inline-flex min-h-11 items-center self-start rounded-lg bg-cobalt px-4 font-semibold text-on-cobalt"
        >
          Go to Banks
        </Link>
      </div>
    </Page>
  );
}
