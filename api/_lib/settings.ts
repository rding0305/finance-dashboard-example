/**
 * The one household settings record: the session epoch, the category list, the threshold for
 * flagging a large charge at a new merchant, the order each pool of savings (each person's and
 * the joint one) fills its goals and promotions, and the monthly saving target.
 * Older records without the newer fields read with defaults; fields no longer used are dropped.
 */
import { z } from 'zod';
import { categorySchema, DEFAULT_CATEGORIES, type Category } from '../../src/lib/categories.js';
import { ownerSchema, peopleSchema, type Owner, type People } from '../../src/lib/commonSchemas.js';
import { recordIdSchema } from '../../src/lib/plaidSchemas.js';
import type { RecordStore } from './store.js';

/** Fixed record id: there is exactly one settings record. */
export const SETTINGS_ID = 'settings';

export const DEFAULT_UNUSUAL_THRESHOLD_CENTS = 20000;

export const settingsRecordSchema = z.object({
  sessionEpoch: z.number().int().nonnegative(),
  categories: z.array(categorySchema).min(1).max(100).optional(),
  unusualThresholdCents: z.number().int().min(100).max(100_000_000).optional(),
  /** Deleted categories and where their charges go, so later syncs follow the deletion. */
  retiredCategories: z.record(z.string(), z.string()).optional(),
  /** The two people's names for the switcher; unset until someone enters them. */
  people: peopleSchema.optional(),
  /** Per pool (p1, p2, joint): goal and promotion ids, top first (Plans); see rankForSavings. */
  savingsOrders: z.partialRecord(ownerSchema, z.array(recordIdSchema).max(500)).optional(),
  /** The one ranking from before savings were split by whose they are: each pool starts from it. */
  savingsOrder: z.array(recordIdSchema).max(500).optional(),
  /** What the household means to keep each month (docs/BUDGET_SPEC.md); unset until chosen. */
  savingTargetCents: z.number().int().min(100).max(1_000_000_000).optional(),
});
export type SettingsRecord = z.infer<typeof settingsRecordSchema>;

export interface Settings {
  sessionEpoch: number;
  categories: Category[];
  unusualThresholdCents: number;
  retiredCategories: Record<string, string>;
  people: People | null;
  savingsOrders: Record<Owner, string[]>;
  savingTargetCents: number | null;
}

export async function readSettings(store: RecordStore): Promise<Settings> {
  const saved = await store.get('settings', SETTINGS_ID, settingsRecordSchema);
  return {
    sessionEpoch: saved?.sessionEpoch ?? 0,
    categories: saved?.categories ?? [...DEFAULT_CATEGORIES],
    unusualThresholdCents: saved?.unusualThresholdCents ?? DEFAULT_UNUSUAL_THRESHOLD_CENTS,
    retiredCategories: saved?.retiredCategories ?? {},
    people: saved?.people ?? null,
    savingsOrders: {
      joint: saved?.savingsOrders?.joint ?? saved?.savingsOrder ?? [],
      p1: saved?.savingsOrders?.p1 ?? saved?.savingsOrder ?? [],
      p2: saved?.savingsOrders?.p2 ?? saved?.savingsOrder ?? [],
    },
    savingTargetCents: saved?.savingTargetCents ?? null,
  };
}

export async function writeSettings(store: RecordStore, settings: Settings): Promise<void> {
  const { people, savingTargetCents, ...rest } = settings;
  const data: SettingsRecord = settingsRecordSchema.parse({
    ...rest,
    ...(people ? { people } : {}),
    ...(savingTargetCents === null ? {} : { savingTargetCents }),
  });
  await store.put('settings', { id: SETTINGS_ID, data });
}

/** End every session by moving the epoch forward. Returns the new epoch. */
export async function bumpSessionEpoch(store: RecordStore): Promise<number> {
  const settings = await readSettings(store);
  const sessionEpoch = settings.sessionEpoch + 1;
  await writeSettings(store, { ...settings, sessionEpoch });
  return sessionEpoch;
}

/**
 * When the last encrypted backup finished downloading, for the 30-day reminder. Its own record
 * (not a field on the settings record) so recording a backup never rewrites the session epoch: a
 * read-modify-write racing "Sign out on every device" could otherwise undo it.
 */
export const BACKUP_STATUS_ID = 'backup-status';
export const backupStatusRecordSchema = z.strictObject({ lastBackupAt: z.iso.datetime() });

export async function readLastBackupAt(store: RecordStore): Promise<string | null> {
  const saved = await store.get('settings', BACKUP_STATUS_ID, backupStatusRecordSchema);
  return saved?.lastBackupAt ?? null;
}

export async function recordBackup(store: RecordStore, at: Date): Promise<void> {
  await store.put('settings', { id: BACKUP_STATUS_ID, data: { lastBackupAt: at.toISOString() } });
}
