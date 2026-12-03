/** The target-allocation buckets and the stocks held apart from them, kept in this browser. */
import { allocationSchema, type AllocationSetup, type Bucket } from '../../lib/allocation';

export const ALLOCATION_KEY = 'shares-allocation';

/** The setup saved in this browser; empty when there is none or storage can't be read. */
export function readAllocation(): AllocationSetup {
  try {
    const raw = window.localStorage.getItem(ALLOCATION_KEY);
    if (!raw) return { buckets: [], apart: [] };
    const parsed = allocationSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { buckets: [], apart: [] };
  } catch {
    return { buckets: [], apart: [] };
  }
}

/** The buckets alone. */
export function readAllocationSetup(): Bucket[] {
  return readAllocation().buckets;
}

export function writeSetup(buckets: readonly Bucket[], apart: readonly string[] = []): boolean {
  try {
    window.localStorage.setItem(ALLOCATION_KEY, JSON.stringify({ buckets, apart }));
    return true;
  } catch {
    return false;
  }
}
