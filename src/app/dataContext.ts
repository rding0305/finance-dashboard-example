/** The shared data context and hook (kept apart from the provider for fast refresh). */
import { createContext, use } from 'react';
import type { DataResponse } from '../lib/dataSchemas';

export interface RefreshOutcome {
  ok: boolean;
  text: string;
}

export interface AppData {
  data: DataResponse | null;
  error: string | null;
  loading: boolean;
  /** Load again with the same months (after an edit, a link, a removal). */
  reload: () => void;
  /** Make sure these months are loaded too (keeps them, plus the newest already loaded, 13 at most). */
  ensureMonths: (months: readonly string[]) => void;
  /** Sync every bank now. Resolves with what to tell the person. */
  refresh: () => Promise<RefreshOutcome>;
  /** True while a sync (on open, or from Refresh) is running. */
  syncing: boolean;
  /** The last refresh's message, until the next one. */
  lastRefresh: RefreshOutcome | null;
}

/** Sync on open when the newest successful sync is older than this. */
export const SYNC_ON_OPEN_AFTER_MS = 60 * 60 * 1000;

/** When any bank last synced successfully (ms), or null if none ever has. */
export function newestSync(data: DataResponse): number | null {
  const times = data.banks.flatMap((b) => (b.lastSyncAt ? [Date.parse(b.lastSyncAt)] : []));
  return times.length > 0 ? Math.max(...times) : null;
}

export const DataContext = createContext<AppData | null>(null);

export function useAppData(): AppData {
  const value = use(DataContext);
  if (!value) throw new Error('useAppData needs a DataProvider');
  return value;
}
