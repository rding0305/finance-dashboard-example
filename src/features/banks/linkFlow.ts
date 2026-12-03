/**
 * The parts of linking a bank shared by More > Banks and the OAuth return page: finishing a link
 * with the server, the words shown afterwards, and remembering a Link session across the trip to
 * the bank's own sign-in page.
 */
import { z } from 'zod';
import { exchangeResponseSchema } from '../../lib/plaidSchemas';
import { api, ApiError } from '../../app/api';

export type LinkMode =
  | { kind: 'new' }
  | { kind: 'reconnect'; itemId: string }
  | { kind: 'add-accounts'; itemId: string };

export type LinkOutcome =
  | { kind: 'linked'; name: string; duplicate: boolean }
  | { kind: 'reconnected' }
  | { kind: 'failed'; message: string };

export type Notice = { tone: 'ok' | 'problem'; text: string } | null;

export const messageOf = (e: unknown) =>
  e instanceof ApiError ? e.message : 'The bank connection failed. Try again.';

/** Tell the server a link succeeded: exchange the public token, or mark a bank reconnected. */
export async function completeLink(
  mode: LinkMode,
  publicToken: string | null,
): Promise<LinkOutcome> {
  try {
    if (mode.kind === 'new') {
      if (publicToken === null) {
        return { kind: 'failed', message: "Plaid didn't finish linking. Try again." };
      }
      const r = await api('/api/plaid-link/exchange', {
        body: { publicToken },
        schema: exchangeResponseSchema,
      });
      return { kind: 'linked', name: r.institutionName, duplicate: r.duplicate };
    }
    await api('/api/plaid-link/reconnected', { body: { itemId: mode.itemId } });
    return { kind: 'reconnected' };
  } catch (e) {
    return { kind: 'failed', message: messageOf(e) };
  }
}

export function noticeFor(outcome: LinkOutcome): Notice {
  switch (outcome.kind) {
    case 'linked':
      return outcome.duplicate
        ? {
            tone: 'problem',
            text: `Some of these ${outcome.name} accounts were already linked. If the same login was linked twice, remove one of them.`,
          }
        : {
            tone: 'ok',
            text: `${outcome.name} is linked. Transactions appear within a few minutes.`,
          };
    case 'reconnected':
      return { tone: 'ok', text: 'Reconnected. Syncing now.' };
    case 'failed':
      return { tone: 'problem', text: outcome.message };
  }
}

/**
 * A Link session in progress. When a bank signs you in on its own site, the browser leaves this
 * app and comes back to /oauth-return, which needs the same link token to finish (Plaid's rule).
 * Kept in localStorage, since the bank may send you back in a new tab, for 30 minutes at most.
 * A link token can only open Link; it can't read any data.
 */
const PENDING_KEY = 'plaid-link-pending';
const PENDING_MAX_AGE_MS = 30 * 60 * 1000;

const pendingSchema = z.object({
  token: z.string().regex(/^link-(sandbox|production)-[A-Za-z0-9-]+$/),
  mode: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('new') }),
    z.object({ kind: z.literal('reconnect'), itemId: z.string().min(1) }),
    z.object({ kind: z.literal('add-accounts'), itemId: z.string().min(1) }),
  ]),
  savedAt: z.number(),
});
export type PendingLink = z.infer<typeof pendingSchema>;

export function savePendingLink(token: string, mode: LinkMode, now = Date.now()): void {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ token, mode, savedAt: now }));
  } catch {
    // Private mode or storage blocked: Link still works whenever the bank uses a pop-up.
  }
}

/** The pending session, or null if there is none, it is malformed, or it is over 30 minutes old. */
export function loadPendingLink(now = Date.now()): PendingLink | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (raw === null) return null;
    const parsed = pendingSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    const age = now - parsed.data.savedAt;
    return age >= 0 && age <= PENDING_MAX_AGE_MS ? parsed.data : null;
  } catch {
    return null;
  }
}

export function clearPendingLink(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing to clear.
  }
}
