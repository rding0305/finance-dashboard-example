/**
 * The backup reminder on More. Atlas's free tier keeps no backups, so the household's own
 * downloads are the only copy; after 30 days without one, More asks for a fresh one.
 */
export const BACKUP_DUE_AFTER_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface BackupStatus {
  due: boolean;
  /** A sentence for the screen. */
  text: string;
}

export function backupStatus(lastBackupAt: string | null, now: Date): BackupStatus {
  if (lastBackupAt === null) {
    return { due: true, text: "You haven't downloaded a backup yet." };
  }
  const days = Math.max(0, Math.floor((now.getTime() - Date.parse(lastBackupAt)) / DAY_MS));
  const ago = days === 0 ? 'today' : days === 1 ? 'yesterday' : `${String(days)} days ago`;
  return {
    due: days >= BACKUP_DUE_AFTER_DAYS,
    text: `Your last backup was ${ago}.`,
  };
}
