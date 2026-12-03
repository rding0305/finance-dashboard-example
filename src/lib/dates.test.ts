import { describe, expect, it } from 'vitest';
import {
  addMonths,
  daysInMonth,
  daysLeftInMonth,
  isIsoDate,
  isMonth,
  monthOf,
  todayIn,
} from './dates.js';
import { formatDay } from './dates.js';

describe('todayIn', () => {
  it('uses New York time, not UTC, late in the evening', () => {
    // 2026-12-01 04:59 UTC is 2026-11-30 11:59 PM EST.
    expect(todayIn(new Date('2026-12-01T04:59:00Z'))).toBe('2026-11-30');
  });

  it('rolls over at New York midnight', () => {
    expect(todayIn(new Date('2026-12-01T05:00:00Z'))).toBe('2026-12-01');
  });

  it('handles the day daylight saving time ends', () => {
    // 2026-11-01 04:30 UTC is 12:30 AM EDT on Nov 1.
    expect(todayIn(new Date('2026-11-01T04:30:00Z'))).toBe('2026-11-01');
  });
});

describe('monthOf', () => {
  it('returns the YYYY-MM part of a date', () => {
    expect(monthOf('2026-02-28')).toBe('2026-02');
  });
});

describe('daysInMonth', () => {
  it.each([
    ['2026-01', 31],
    ['2026-02', 28],
    ['2028-02', 29],
    ['2100-02', 28],
    ['2000-02', 29],
    ['2026-04', 30],
    // Date.UTC would treat these two-digit years as 1904 and 1900.
    ['0004-02', 29],
    ['0000-02', 29],
  ])('%s has %i days', (month, days) => {
    expect(daysInMonth(month)).toBe(days);
  });
});

describe('daysLeftInMonth', () => {
  it('counts today', () => {
    expect(daysLeftInMonth('2026-11-23')).toBe(8);
  });

  it('is 1 on the last day of the month', () => {
    expect(daysLeftInMonth('2026-11-30')).toBe(1);
    expect(daysLeftInMonth('2028-02-29')).toBe(1);
  });

  it('is the whole month on the first day', () => {
    expect(daysLeftInMonth('2026-02-01')).toBe(28);
  });
});

describe('addMonths', () => {
  it('moves forward across a year boundary', () => {
    expect(addMonths('2026-11', 2)).toBe('2027-01');
  });

  it('moves backward across a year boundary', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(addMonths('2026-03', -14)).toBe('2025-01');
  });
});

describe('isIsoDate and isMonth', () => {
  it('accepts real calendar dates only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-1-01')).toBe(false);
    expect(isIsoDate('2026-01-01T00:00')).toBe(false);
  });

  it('accepts YYYY-MM months only', () => {
    expect(isMonth('2026-11')).toBe(true);
    expect(isMonth('2026-00')).toBe(false);
    expect(isMonth('2026-13')).toBe(false);
    expect(isMonth('26-11')).toBe(false);
  });
});

describe('formatDay', () => {
  it('names the day without shifting it by time zone', () => {
    expect(formatDay('2026-11-20')).toBe('Friday, November 20');
    expect(formatDay('2026-01-01')).toBe('Thursday, January 1');
  });
});
