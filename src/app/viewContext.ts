/** The person switcher's shared state and hooks (kept apart from the provider for fast refresh). */
import { createContext, use, useMemo } from 'react';
import type { People } from '../lib/commonSchemas';
import { scopeData, type View } from '../lib/people';
import { useAppData, type AppData } from './dataContext';

export interface ViewState {
  /** Always "combined" until both names are set. */
  view: View;
  setView: (view: View) => void;
  people: People | null;
}

export const ViewContext = createContext<ViewState | null>(null);

export function useView(): ViewState {
  const value = use(ViewContext);
  if (!value) throw new Error('useView needs a ViewProvider');
  return value;
}

/** The app's data as the current view sees it: one person's accounts and transactions, or all. */
export function useScopedData(): AppData {
  const app = useAppData();
  const { view } = useView();
  const { data } = app;
  const scoped = useMemo(() => (data ? scopeData(data, view) : null), [data, view]);
  return { ...app, data: scoped };
}
