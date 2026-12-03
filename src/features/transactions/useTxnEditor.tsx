/**
 * Opening a transaction's edit sheet, shared by every place that lists transactions (the
 * Transactions subtab and the lists under each budget line). There is one sheet, one save
 * (POST /api/edit/txn) and one reload of the shared data afterwards, so a note or category changed
 * in one place is the same change everywhere. Focus returns to whatever opened the sheet.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { DataResponse } from '../../lib/dataSchemas';
import type { TxnRow } from '../../lib/txnFilter';
import { EditSheet } from './EditSheet';

export function useTxnEditor(
  data: DataResponse | null,
  onSaved: () => void,
): { open: (row: TxnRow, opener: HTMLElement) => void; sheet: ReactNode } {
  const [editing, setEditing] = useState<TxnRow | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const close = useCallback(() => {
    setEditing(null);
    opener.current?.focus();
  }, []);
  const open = useCallback((row: TxnRow, from: HTMLElement) => {
    opener.current = from;
    setEditing(row);
  }, []);
  const sheet =
    editing && data ? (
      <EditSheet row={editing} data={data} onClose={close} onSaved={onSaved} />
    ) : null;
  return { open, sheet };
}
