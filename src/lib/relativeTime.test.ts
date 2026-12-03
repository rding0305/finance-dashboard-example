import { describe, expect, it } from 'vitest';
import { describeLastSync, isStale } from './relativeTime.js';

// 2026-11-23 10:00 in New York (EST, UTC-5).
const NOW = new Date('2026-11-23T15:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('describeLastSync', () => {
  it.each([
    [null, 'Not synced yet'],
    [ago(20_000), 'Synced just now'],
    [ago(MIN), 'Synced 1 minute ago'],
    [ago(5 * MIN), 'Synced 5 minutes ago'],
    [ago(HOUR), 'Synced 1 hour ago'],
    [ago(9 * HOUR), 'Synced 9 hours ago'],
  ])('%s -> %s', (lastSyncAt, text) => {
    expect(describeLastSync(lastSyncAt, NOW)).toBe(text);
  });

  it('uses New York calendar days, not UTC ones', () => {
    // 11:30 pm New York on Nov 22 is already Nov 23 in UTC, but it was "yesterday" here.
    expect(describeLastSync('2026-11-23T04:30:00Z', NOW)).toBe('Synced yesterday');
  });

  it('shows a date for anything older than yesterday', () => {
    expect(describeLastSync('2026-11-20T15:00:00Z', NOW)).toBe('Synced Nov 20');
  });
});

describe('isStale', () => {
  it('is stale after 36 hours, or when never synced', () => {
    expect(isStale(ago(36 * HOUR - MIN), NOW)).toBe(false);
    expect(isStale(ago(36 * HOUR + MIN), NOW)).toBe(true);
    expect(isStale(null, NOW)).toBe(true);
  });
});
