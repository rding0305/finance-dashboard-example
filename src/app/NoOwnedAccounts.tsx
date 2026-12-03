/**
 * Shown instead of a person's numbers when no account is marked as theirs yet: otherwise the
 * screen would say they spent $0, which reads as a fact rather than a missing setting.
 */
import { Link } from 'react-router';

export function NoOwnedAccounts({ name }: { name: string }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-lead font-semibold">No accounts are marked as {name}&apos;s yet.</p>
      <p>
        The switcher shows each person&apos;s own accounts, and new accounts start with no owner. On
        Accounts, choose whose each one is, or mark all of them in one tap.
      </p>
      <Link to="/accounts" className="min-h-11 self-start content-center font-semibold text-cobalt">
        Choose whose accounts are whose
      </Link>
    </div>
  );
}
