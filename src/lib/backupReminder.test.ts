import { describe, expect, it } from 'vitest';
import { backupStatus } from './backupReminder.js';

const now = new Date('2026-11-23T15:00:00Z');

describe('backupStatus', () => {
  it('asks for a first backup', () => {
    expect(backupStatus(null, now)).toEqual({
      due: true,
      text: "You haven't downloaded a backup yet.",
    });
  });

  it('is quiet for 29 days, then due from day 30', () => {
    expect(backupStatus('2026-11-23T09:00:00Z', now)).toEqual({
      due: false,
      text: 'Your last backup was today.',
    });
    expect(backupStatus('2026-11-22T12:00:00Z', now).text).toBe('Your last backup was yesterday.');
    expect(backupStatus('2026-10-25T16:00:00Z', now)).toEqual({
      due: false,
      text: 'Your last backup was 28 days ago.',
    });
    expect(backupStatus('2026-10-24T15:00:00Z', now)).toEqual({
      due: true,
      text: 'Your last backup was 30 days ago.',
    });
  });

  it('treats a clock slightly ahead as today, not negative days', () => {
    expect(backupStatus('2026-11-23T15:05:00Z', now).text).toBe('Your last backup was today.');
  });
});
