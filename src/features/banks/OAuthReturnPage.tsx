/**
 * /oauth-return: where a bank's own sign-in page sends you back (Plaid's OAuth redirect). Reopens
 * Plaid Link with the same link token and the address the bank returned to, so Link can finish
 * the connection, then reports the result here. Needed on phones, where the bank's page can't
 * open in a pop-up.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  usePlaidLink,
  type PlaidLinkOnExit,
  type PlaidLinkOnSuccess,
  type PlaidLinkOptionsWithLinkToken,
} from 'react-plaid-link';
import { useAppData } from '../../app/dataContext';
import { Page, Problem } from '../../app/ui';
import {
  clearPendingLink,
  completeLink,
  loadPendingLink,
  noticeFor,
  type Notice,
} from './linkFlow';

const BACK = (
  <Link to="/more" className="min-h-11 content-center self-start font-semibold text-cobalt">
    Go to your banks
  </Link>
);

export function OAuthReturnPage() {
  const { reload } = useAppData();
  // Read once: the session is cleared as soon as Link reports back.
  const [pending] = useState(() => loadPendingLink());
  const [notice, setNotice] = useState<Notice | 'cancelled'>(null);
  const opened = useRef(false);

  const onSuccess = useCallback<PlaidLinkOnSuccess>(
    (publicToken) => {
      clearPendingLink();
      if (!pending) return;
      void completeLink(pending.mode, publicToken).then((outcome) => {
        setNotice(noticeFor(outcome));
        reload();
      });
    },
    [pending, reload],
  );
  const onExit = useCallback<PlaidLinkOnExit>((error) => {
    clearPendingLink();
    setNotice(
      error
        ? { tone: 'problem', text: "The bank didn't finish connecting. Try again from More." }
        : 'cancelled',
    );
  }, []);

  const options: PlaidLinkOptionsWithLinkToken = {
    token: pending?.token ?? null,
    receivedRedirectUri: window.location.href,
    onSuccess,
    onExit,
  };
  const { open, ready, error } = usePlaidLink(options);

  useEffect(() => {
    if (pending && ready && !opened.current) {
      opened.current = true;
      open();
    }
  }, [pending, ready, open]);

  let body;
  if (!pending) {
    body = (
      <p>
        There&apos;s no bank connection in progress on this device, or it was started more than 30
        minutes ago. Start again from More.
      </p>
    );
  } else if (notice === 'cancelled') {
    body = <p>You closed Plaid before the bank was connected. Nothing was linked.</p>;
  } else if (notice) {
    body =
      notice.tone === 'ok' ? (
        <p className="text-pine">{notice.text}</p>
      ) : (
        <Problem>{notice.text}</Problem>
      );
  } else if (error) {
    body = (
      <Problem>Plaid couldn&apos;t open. Check your connection and try again from More.</Problem>
    );
  } else {
    body = <p className="text-ink-2">Finishing the connection with your bank…</p>;
  }

  return (
    <Page title="Connecting your bank">
      <div role="status" aria-live="polite">
        {body}
      </div>
      {(notice !== null || !pending || error) && BACK}
    </Page>
  );
}
