/**
 * Opens Plaid Link to link a new bank or reconnect one (update mode). The server creates the
 * link token; the browser only ever handles link and public tokens, never access tokens. Banks
 * that sign you in on their own site may return to /oauth-return instead (OAuthReturnPage).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  usePlaidLink,
  type PlaidLinkOnExit,
  type PlaidLinkOnSuccess,
  type PlaidLinkOptionsWithLinkToken,
} from 'react-plaid-link';
import { linkTokenResponseSchema } from '../../lib/plaidSchemas';
import { api } from '../../app/api';
import {
  clearPendingLink,
  completeLink,
  messageOf,
  savePendingLink,
  type LinkMode,
  type LinkOutcome,
} from './linkFlow';

export type { LinkMode, LinkOutcome } from './linkFlow';

export function useBankLink(onOutcome: (outcome: LinkOutcome) => void) {
  const [token, setToken] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const mode = useRef<LinkMode>({ kind: 'new' });

  const finish = useCallback(
    async (publicToken: string | null) => {
      onOutcome(await completeLink(mode.current, publicToken));
    },
    [onOutcome],
  );

  const onSuccess = useCallback<PlaidLinkOnSuccess>(
    (publicToken) => {
      setToken(null);
      clearPendingLink();
      void finish(publicToken);
    },
    [finish],
  );
  const onExit = useCallback<PlaidLinkOnExit>(() => {
    setToken(null);
    clearPendingLink();
  }, []);

  const options: PlaidLinkOptionsWithLinkToken = { token, onSuccess, onExit };
  const { open, ready, error } = usePlaidLink(options);
  // Plaid's script couldn't load (offline, blocked): report it instead of waiting forever.
  const loadFailed = token !== null && error !== null;

  useEffect(() => {
    if (token && ready) open();
  }, [token, ready, open]);

  useEffect(() => {
    if (loadFailed) {
      onOutcome({
        kind: 'failed',
        message: "Plaid couldn't open. Check your connection and try again.",
      });
    }
  }, [loadFailed, token, onOutcome]); // token: report again on each new attempt

  const start = useCallback(
    async (next: LinkMode) => {
      mode.current = next;
      setStarting(true);
      try {
        const r = await api(
          next.kind === 'new' ? '/api/plaid-link/create' : '/api/plaid-link/update',
          {
            body:
              next.kind === 'new'
                ? {}
                : { itemId: next.itemId, accountSelection: next.kind === 'add-accounts' },
            schema: linkTokenResponseSchema,
          },
        );
        // If the bank signs you in on its own site, /oauth-return resumes with this token.
        savePendingLink(r.linkToken, next);
        setToken(r.linkToken);
      } catch (e) {
        onOutcome({ kind: 'failed', message: messageOf(e) });
      } finally {
        setStarting(false);
      }
    },
    [onOutcome],
  );

  return { start, busy: starting || (token !== null && !loadFailed) };
}
