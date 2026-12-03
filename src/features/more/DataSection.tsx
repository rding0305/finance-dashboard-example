/**
 * More > Your data: the encrypted backup (the only copy outside the free database, which keeps
 * no backups of its own), a reminder when the last one is over 30 days old, and the JSON export.
 */
import { useState } from 'react';
import { ApiError } from '../../app/api';
import { useAppData } from '../../app/dataContext';
import { downloadFile } from '../../app/download';
import { AlertIcon } from '../../app/icons';
import { Button, Problem, Section } from '../../app/ui';
import { backupStatus } from '../../lib/backupReminder';

type Kind = 'backup' | 'export';

export function DataSection() {
  const { data, reload } = useAppData();
  const [busy, setBusy] = useState<Kind | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  if (!data) return null;
  const status = backupStatus(data.lastBackupAt, new Date());

  async function download(kind: Kind) {
    setBusy(kind);
    setMessage(null);
    try {
      const name = await downloadFile(`/api/download/${kind}`);
      setMessage({
        ok: true,
        text:
          kind === 'backup'
            ? `Saved ${name}. Keep it somewhere safe, like your password manager or a private drive.`
            : `Saved ${name}.`,
      });
      if (kind === 'backup') reload();
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof ApiError ? e.message : 'The download failed. Try again.',
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section id="data-heading" title="Your data">
      {status.due ? (
        <p className="flex items-start gap-2 font-semibold">
          <AlertIcon className="mt-1 size-4 shrink-0 text-mulberry" />
          <span>{status.text} The database keeps no backups of its own, so download one now.</span>
        </p>
      ) : (
        <p>{status.text}</p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button
          kind={status.due ? 'primary' : 'quiet'}
          className="px-4"
          disabled={busy !== null}
          onClick={() => void download('backup')}
        >
          {busy === 'backup' ? 'Preparing backup…' : 'Download encrypted backup'}
        </Button>
        <Button
          kind="quiet"
          className="px-4"
          disabled={busy !== null}
          onClick={() => void download('export')}
        >
          {busy === 'export' ? 'Preparing export…' : 'Export as JSON'}
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {message &&
          (message.ok ? (
            <p className="text-pine">{message.text}</p>
          ) : (
            <Problem>{message.text}</Problem>
          ))}
      </div>
      <p className="text-small text-ink-2">
        The backup is everything exactly as stored, still encrypted. Restoring it needs DATA_KEY_V1
        and ID_HMAC_KEY from your password manager. The export is readable JSON for a spreadsheet or
        another app; it leaves out the keys to your bank connections.
      </p>
    </Section>
  );
}
