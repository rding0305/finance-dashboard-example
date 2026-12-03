/** Saving a household note, shared by Plans and by a "Not now" reason on Review. */
import { todayIn } from '../../lib/dates';
import { logInputSchema, type LogRecord } from '../../lib/log';
import { api } from '../../app/api';

/** Save one household note (new, or an edit of `id`). Throws ApiError on failure. */
export async function saveHouseholdNote(
  text: string,
  owner: '' | 'p1' | 'p2',
  existing?: { id: string; data: LogRecord },
): Promise<void> {
  const entry = logInputSchema.parse({
    type: 'household',
    date: existing?.data.date ?? todayIn(new Date()),
    text: text.trim(),
    ...(owner ? { owner } : {}),
  });
  await api('/api/edit/log-save', {
    body: existing ? { id: existing.id, entry } : { entry },
  });
}
