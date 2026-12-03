/** Adding several stocks at once: splitting a pasted list, and saying what happened. */
import { MAX_WATCH, tickerSchema } from '../../lib/shares';

/** Tickers from what was typed or pasted: split on commas, semicolons, spaces and new lines. */
export function splitTickers(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    if (!raw) continue;
    const t = tickerSchema.safeParse(raw);
    if (!t.success) invalid.push(raw);
    else if (!valid.includes(t.data)) valid.push(t.data);
  }
  return { valid, invalid };
}

export interface AddManyResult {
  added: number;
  already: number;
  waiting: number;
  notFound: string[];
  full: string[];
}

/** What happened to a pasted list, in plain sentences. */
export function addManyMessage(r: AddManyResult): string {
  const parts = [r.added === 1 ? 'Added 1 stock.' : `Added ${String(r.added)} stocks.`];
  if (r.already > 0) {
    parts.push(
      r.already === 1
        ? '1 was already on the list.'
        : `${String(r.already)} were already on the list.`,
    );
  }
  if (r.waiting > 0) {
    parts.push(
      `Prices for ${String(r.waiting)} come with a refresh after the price source's hourly limit resets (it allows 50 requests an hour).`,
    );
  }
  if (r.notFound.length > 0) {
    parts.push(
      `No prices found for ${r.notFound.join(', ')}, so ${r.notFound.length === 1 ? "it wasn't" : "they weren't"} added.`,
    );
  }
  if (r.full.length > 0) {
    parts.push(
      `The watchlist holds ${String(MAX_WATCH)} stocks, so ${r.full.join(', ')} didn't fit.`,
    );
  }
  return parts.join(' ');
}
