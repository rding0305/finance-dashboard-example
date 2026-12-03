/**
 * Holds whose money the screens show: one of the two people, or Combined. Remembered on this
 * device only (each phone keeps its own choice). Until both names are set in More > People the
 * view is always Combined and the switcher is hidden.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { isView, type View } from '../lib/people';
import { useAppData } from './dataContext';
import { ViewContext, type ViewState } from './viewContext';

const STORAGE_KEY = 'household-view';

function readStored(): View {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isView(value) ? value : 'combined';
  } catch {
    return 'combined';
  }
}

export function ViewProvider({ children }: { children: ReactNode }) {
  const { data } = useAppData();
  const people = data?.people ?? null;
  const [chosen, setChosen] = useState<View>(readStored);

  const setView = useCallback((next: View) => {
    setChosen(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Private mode or storage blocked: the choice lasts until the page reloads.
    }
  }, []);

  const value = useMemo<ViewState>(
    () => ({ view: people ? chosen : 'combined', setView, people }),
    [people, chosen, setView],
  );
  return <ViewContext value={value}>{children}</ViewContext>;
}
