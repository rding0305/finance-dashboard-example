/**
 * The Log: things that explain the numbers, in your own words (a raise, a big purchase, a move),
 * kept on one timeline with the transactions you've added notes to. Reports read it as context.
 * Household notes live here too but off the timeline: things that are always true, which every
 * report reads whatever its dates.
 */
import { z } from 'zod';
import { centsSchema, isoDateSchema, notesSchema, ownerSchema } from './commonSchemas.js';

export const LOG_TYPES = {
  note: 'Note',
  income: 'Income change',
  purchase: 'Big purchase',
  life: 'Life event',
  goal: 'Goal change',
  /** Always true, not tied to a date: how you do things ("we pay cards in full"). Kept on Plans. */
  household: 'Household note',
} as const;
export type LogType = keyof typeof LOG_TYPES;
/** The kinds the Log's own form offers: household notes are added on Plans. */
export const TIMELINE_LOG_TYPES = (Object.keys(LOG_TYPES) as LogType[]).filter(
  (t) => t !== 'household',
);

/** A log entry as the browser sends it; the server adds createdAt. */
export const logInputSchema = z.object({
  type: z.enum(Object.keys(LOG_TYPES) as [LogType, ...LogType[]]),
  date: isoDateSchema,
  /** What happened, in your words. */
  text: notesSchema.refine((t) => t.length > 0, 'Write what happened'),
  /** An amount, when there is one (a raise per year, a purchase's price). */
  amountCents: centsSchema.refine((c) => c >= 0 && c <= 100_000_000_00, 'Out of range').optional(),
  owner: ownerSchema.optional(),
});
export type LogInput = z.infer<typeof logInputSchema>;

export const logRecordSchema = logInputSchema.extend({ createdAt: z.iso.datetime() });
export type LogRecord = z.infer<typeof logRecordSchema>;
