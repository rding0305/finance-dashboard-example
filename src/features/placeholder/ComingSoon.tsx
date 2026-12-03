/**
 * Tabs whose screens come in later plan steps. With no bank linked, the page invites linking
 * one; the sentence is the page's one large element, as in the approved direction.
 */
import { Link } from 'react-router';
import { Page } from '../../app/ui';
import { useAppData } from '../../app/dataContext';

export function ComingSoon({ title, later }: { title: string; later: string }) {
  const { data } = useAppData();
  const hasBanks = (data?.banks.length ?? 0) > 0;
  return (
    <Page title={title}>
      {data && !hasBanks ? (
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
      ) : (
        <p className="text-ink-2">{later}</p>
      )}
    </Page>
  );
}
