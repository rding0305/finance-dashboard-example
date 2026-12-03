/**
 * Splitting one charge across categories. The person types positive amounts; parts are stored
 * with the transaction's sign. A split is valid only when the parts add up to the total exactly,
 * to the cent.
 */
export interface SplitDraftPart {
  category: string;
  /** Typed amount as positive cents, or null while the field is empty or invalid. */
  cents: number | null;
}

/** What's left to assign (positive cents) for a charge of `totalCents` (signed). */
export function leftToAssign(totalCents: number, parts: readonly SplitDraftPart[]): number {
  const assigned = parts.reduce((sum, p) => sum + (p.cents ?? 0), 0);
  return Math.abs(totalCents) - assigned;
}

/** A problem to show, or null when the split can be saved. */
export function splitProblem(totalCents: number, parts: readonly SplitDraftPart[]): string | null {
  if (parts.length < 2) return 'A split needs at least two parts.';
  if (parts.some((p) => p.cents === null || p.cents <= 0)) {
    return 'Enter an amount above $0 for every part.';
  }
  const left = leftToAssign(totalCents, parts);
  if (left !== 0)
    return left > 0
      ? 'Some of the amount is still unassigned.'
      : 'The parts add up to more than the charge.';
  return null;
}

/** The parts to store, carrying the transaction's sign. Call only when splitProblem is null. */
export function toStoredSplit(
  totalCents: number,
  parts: readonly SplitDraftPart[],
): { category: string; cents: number }[] {
  const sign = totalCents < 0 ? -1 : 1;
  return parts.map((p) => ({ category: p.category, cents: sign * (p.cents ?? 0) }));
}
