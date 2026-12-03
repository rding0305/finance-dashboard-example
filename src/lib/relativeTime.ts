/**
 * "Synced 5 minutes ago" style text for a bank's last sync, in New York time for calendar days.
 * Pure and tested; the screens only display what this returns.
 */
import { TIME_ZONE } from './config.js';

/** After this long without a successful sync, the data is called out as possibly out of date. */
export const STALE_AFTER_MS = 36 * 60 * 60 * 1000;

export function isStale(lastSyncAt: string | null, now: Date): boolean {
  return lastSyncAt === null || now.getTime() - Date.parse(lastSyncAt) > STALE_AFTER_MS;
}

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(d);
}

/** Describe when a bank last synced, as a short sentence. */
export function describeLastSync(lastSyncAt: string | null, now: Date): string {
  if (lastSyncAt === null) return 'Not synced yet';
  const then = new Date(lastSyncAt);
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return 'Synced just now';
  if (minutes < 60) return `Synced ${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  if (dayKey(then) === dayKey(now)) {
    const hours = Math.floor(minutes / 60);
    return `Synced ${hours} hour${hours === 1 ? '' : 's'} ago`;
  }
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (dayKey(then) === dayKey(yesterday)) return 'Synced yesterday';
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    month: 'short',
    day: 'numeric',
  }).format(then);
  return `Synced ${date}`;
}
