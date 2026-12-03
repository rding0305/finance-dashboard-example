/**
 * Hold flags: stocks you hold that you've decided to keep whatever the factor score says, each
 * with an optional short note ("LTCG lock", "Core conviction"). Kept in this browser by ticker.
 * A flag only shows while you still hold shares of the stock; it never changes the score, the
 * rank or the labels by rank (docs/SHARES_SPEC.md, decision 6).
 */
import { z } from 'zod';

export const HOLDS_KEY = 'shares-holds';
export const MAX_HOLD_NOTE = 60;

const holdsSchema = z.record(
  z.string().regex(/^[A-Z][A-Z0-9.-]{0,9}$/),
  z.object({ note: z.string().max(MAX_HOLD_NOTE) }),
);
export type Holds = z.infer<typeof holdsSchema>;

/** The flags saved in this browser; none when there are none or storage can't be read. */
export function readHolds(): Holds {
  try {
    const raw = window.localStorage.getItem(HOLDS_KEY);
    if (!raw) return {};
    const parsed = holdsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** Saves the flags; false when the browser wouldn't. */
export function writeHolds(holds: Holds): boolean {
  try {
    window.localStorage.setItem(HOLDS_KEY, JSON.stringify(holds));
    return true;
  } catch {
    return false;
  }
}

/** The flags with one stock's turned on (with its note) or off. */
export function withHold(holds: Holds, ticker: string, on: boolean, note = ''): Holds {
  const rest = Object.fromEntries(Object.entries(holds).filter(([t]) => t !== ticker));
  return on ? { ...rest, [ticker]: { note: note.slice(0, MAX_HOLD_NOTE) } } : rest;
}
