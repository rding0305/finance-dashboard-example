/**
 * Calendar dates are plain strings: "YYYY-MM-DD" for days and "YYYY-MM" for months.
 * Plaid's transaction dates are already plain dates, so they are never shifted by time zone.
 * Only "today" depends on the clock, and it is computed in the household's time zone.
 */
import { TIME_ZONE } from './config.js';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;

const todayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Today's date in the given time zone (the household's by default). */
export function todayIn(now: Date, timeZone: string = TIME_ZONE): string {
  let f = todayFormatters.get(timeZone);
  if (!f) {
    // en-CA formats as YYYY-MM-DD.
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    todayFormatters.set(timeZone, f);
  }
  return f.format(now);
}

/** The "YYYY-MM" month a "YYYY-MM-DD" date falls in. */
export function monthOf(date: string): string {
  return date.slice(0, 7);
}

function parseMonth(month: string): { year: number; month: number } {
  const m = MONTH.exec(month);
  if (!m) throw new RangeError(`Not a YYYY-MM month: ${month}`);
  return { year: Number(m[1]), month: Number(m[2]) };
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Number of days in a "YYYY-MM" month, leap years included. Pure arithmetic: Date.UTC would map
 * years 0–99 to 1900–1999.
 */
export function daysInMonth(month: string): number {
  const { year, month: m } = parseMonth(month);
  if (m < 1 || m > 12) throw new RangeError(`Not a YYYY-MM month: ${month}`);
  return m === 2 && isLeapYear(year) ? 29 : (MONTH_DAYS[m - 1] ?? 31);
}

/** Days remaining in the month of `today`, counting today itself. */
export function daysLeftInMonth(today: string): number {
  const day = Number(today.slice(8, 10));
  return daysInMonth(monthOf(today)) - day + 1;
}

/** Shift a "YYYY-MM" month by n months (n may be negative). */
export function addMonths(month: string, n: number): string {
  const { year, month: m } = parseMonth(month);
  const index = year * 12 + (m - 1) + n;
  const newYear = Math.floor(index / 12);
  const newMonth = (index % 12) + 1;
  return `${String(newYear).padStart(4, '0')}-${String(newMonth).padStart(2, '0')}`;
}

/** True for a real calendar date in "YYYY-MM-DD" form. */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= daysInMonth(`${m[1] ?? ''}-${m[2] ?? ''}`);
}

/** True for a "YYYY-MM" month. */
export function isMonth(value: string): boolean {
  const m = MONTH.exec(value);
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}

const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'long',
  month: 'long',
  day: 'numeric',
});

/** A plain "YYYY-MM-DD" as "Friday, November 20" (formatted at noon UTC so no zone moves it). */
export function formatDay(date: string): string {
  return DAY_FORMAT.format(new Date(`${date}T12:00:00Z`));
}
