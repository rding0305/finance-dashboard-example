/** The session context and hook (kept apart from the provider for fast refresh). */
import { createContext, use } from 'react';

export type SessionState = 'checking' | 'signed-out' | 'signed-in';

export interface SessionValue {
  state: SessionState;
  signIn: (username: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  signOutEverywhere: () => Promise<void>;
}

export const SessionContext = createContext<SessionValue | null>(null);

export function useSession(): SessionValue {
  const value = use(SessionContext);
  if (!value) throw new Error('useSession needs a SessionProvider');
  return value;
}
