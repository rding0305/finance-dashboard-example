/**
 * Loads /api/data once for the signed-in app and shares it with every tab. Also the safety net
 * for missed webhooks: when the app opens and the newest sync is over an hour old, it syncs in the
 * background and reloads.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { dataResponseSchema, type DataResponse } from '../lib/dataSchemas';
import { withMonthsToLoad } from '../lib/periods';
import { addMonths, monthOf, todayIn } from '../lib/dates';
import { refreshMessage, refreshReplySchema } from '../lib/refreshMessage';
import { api, ApiError } from './api';
import { DataContext, newestSync, SYNC_ON_OPEN_AFTER_MS, type RefreshOutcome } from './dataContext';

function defaultMonths(now: Date): string[] {
  const current = monthOf(todayIn(now));
  return [addMonths(current, -1), current];
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [months, setMonths] = useState<string[]>(() => defaultMonths(new Date()));
  const [data, setData] = useState<DataResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<RefreshOutcome | null>(null);
  const checkedOnOpen = useRef(false);

  /**
   * Once per app open: if the newest sync is over an hour old, sync quietly and reload. Says
   * nothing unless something changed or needs attention.
   */
  function syncOnOpen(loaded: DataResponse) {
    if (loaded.banks.length === 0) return;
    const newest = newestSync(loaded);
    if (newest !== null && Date.now() - newest < SYNC_ON_OPEN_AFTER_MS) return;
    setSyncing(true);
    api('/api/sync', { body: {}, schema: refreshReplySchema })
      .then((reply) => {
        if (reply.changed > 0 || reply.needsReconnect > 0 || reply.failed > 0) {
          setLastRefresh(refreshMessage(reply));
        }
        setVersion((v) => v + 1);
      })
      .catch(() => {
        // A recent refresh (429) or a hiccup: what's shown is still the latest saved data.
      })
      .finally(() => {
        setSyncing(false);
      });
  }

  useEffect(() => {
    let current = true;
    api(`/api/data?months=${months.join(',')}`, { schema: dataResponseSchema }).then(
      (next) => {
        if (!current) return;
        setData(next);
        setError(null);
        setLoading(false);
        if (!checkedOnOpen.current) {
          checkedOnOpen.current = true;
          syncOnOpen(next);
        }
      },
      (e: unknown) => {
        if (!current) return;
        setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [months, version]);

  const reload = useCallback(() => {
    setLoading(true);
    setVersion((v) => v + 1);
  }, []);

  const ensureMonths = useCallback(
    (wanted: readonly string[]) => {
      // Keep every month asked for (an older one included), then the newest already loaded.
      const next = withMonthsToLoad(months, wanted);
      if (next === months) return;
      setLoading(true);
      setMonths([...next]);
    },
    [months],
  );

  const refresh = useCallback(async (): Promise<RefreshOutcome> => {
    setSyncing(true);
    try {
      const reply = await api('/api/sync', { body: {}, schema: refreshReplySchema });
      const outcome = refreshMessage(reply);
      setLastRefresh(outcome);
      reload();
      return outcome;
    } catch (e) {
      const outcome = {
        ok: false,
        text: e instanceof ApiError ? e.message : 'Refresh failed. Try again.',
      };
      setLastRefresh(outcome);
      return outcome;
    } finally {
      setSyncing(false);
    }
  }, [reload]);

  const value = useMemo(
    () => ({ data, error, loading, reload, ensureMonths, refresh, syncing, lastRefresh }),
    [data, error, loading, reload, ensureMonths, refresh, syncing, lastRefresh],
  );
  return <DataContext value={value}>{children}</DataContext>;
}
