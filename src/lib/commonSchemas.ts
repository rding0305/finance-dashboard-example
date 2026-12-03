/** Primitive Zod schemas shared by the browser and the API. */
import { z } from 'zod';
import { isIsoDate, isMonth } from './dates.js';

/** Signed integer cents. A float here would mean dollars slipped through. */
export const centsSchema = z.number().int().refine(Number.isSafeInteger, 'Out of range');

export const isoDateSchema = z.string().refine(isIsoDate, 'Expected a YYYY-MM-DD date');

export const monthSchema = z.string().refine(isMonth, 'Expected a YYYY-MM month');

// Control characters other than tab and newline (which notes may legitimately contain).
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const DISALLOWED_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/;

/** A free-text note: trimmed, at most 500 characters, no control characters. */
export const notesSchema = z
  .string()
  .trim()
  .max(500)
  .refine((s) => !DISALLOWED_CONTROL.test(s), 'Contains control characters');

/**
 * Whose an account is, for the person switcher: one of the two people (p1, p2) or both (joint).
 * Names live in settings, so they never appear in code.
 */
export const OWNERS = ['p1', 'p2', 'joint'] as const;
export const ownerSchema = z.enum(OWNERS);
export type Owner = z.infer<typeof ownerSchema>;

const personName = z.string().trim().min(1).max(40);
/** The two people's names, as shown on the switcher. */
export const peopleSchema = z.object({ p1: personName, p2: personName });

/** Whose budget: one person's, or the joint one for shared spending. */
export const BUDGET_OWNERS = ['p1', 'p2', 'joint'] as const;
export type BudgetOwner = (typeof BUDGET_OWNERS)[number];
export type People = z.infer<typeof peopleSchema>;
