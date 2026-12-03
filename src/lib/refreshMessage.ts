/** What to say after a refresh, from the counts /api/sync returns. */
import { z } from 'zod';

export const refreshReplySchema = z.object({
  ok: z.literal(true),
  changed: z.number().int().nonnegative(),
  needsReconnect: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
export type RefreshReply = z.infer<typeof refreshReplySchema>;

export function refreshMessage(r: RefreshReply): { ok: boolean; text: string } {
  const problems: string[] = [];
  if (r.needsReconnect > 0) {
    problems.push(
      r.needsReconnect === 1
        ? 'One bank needs you to reconnect it (see More).'
        : `${String(r.needsReconnect)} banks need you to reconnect them (see More).`,
    );
  }
  if (r.failed > 0) {
    problems.push(
      r.failed === 1
        ? "One bank couldn't sync. It tries again tonight."
        : `${String(r.failed)} banks couldn't sync. They try again tonight.`,
    );
  }
  const news =
    r.changed === 0
      ? 'Already up to date.'
      : r.changed === 1
        ? '1 transaction added or updated.'
        : `${String(r.changed)} transactions added or updated.`;
  return { ok: problems.length === 0, text: [news, ...problems].join(' ') };
}
