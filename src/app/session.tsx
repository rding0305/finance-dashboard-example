/**
 * Who is signed in: checked once on load (GET /api/auth/session), then updated by sign-in,
 * sign-out and any 401 from the API.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { api, setUnauthorizedHandler } from './api';
import { SessionContext, type SessionState } from './sessionContext';

const sessionReplySchema = z.object({ authenticated: z.literal(true) });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>('checking');

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setState('signed-out');
    });
    // Only the server's real reply counts; anything else (e.g. an HTML page) means signed out.
    api('/api/auth/session', { schema: sessionReplySchema }).then(
      () => {
        setState('signed-in');
      },
      () => {
        setState('signed-out');
      },
    );
    return () => {
      setUnauthorizedHandler(undefined);
    };
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    await api('/api/auth/login', { body: { username, password } });
    setState('signed-in');
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('/api/auth/logout', { body: {} });
    } finally {
      setState('signed-out');
    }
  }, []);

  const signOutEverywhere = useCallback(async () => {
    await api('/api/auth/logout-all', { body: {} });
    setState('signed-out');
  }, []);

  const value = useMemo(
    () => ({ state, signIn, signOut, signOutEverywhere }),
    [state, signIn, signOut, signOutEverywhere],
  );
  return <SessionContext value={value}>{children}</SessionContext>;
}
