import { describe, expect, it } from 'vitest';
import { refreshMessage } from './refreshMessage.js';

const reply = (changed: number, needsReconnect = 0, failed = 0) =>
  ({ ok: true, changed, needsReconnect, failed }) as const;

describe('refreshMessage', () => {
  it('says plainly when nothing changed', () => {
    expect(refreshMessage(reply(0))).toEqual({ ok: true, text: 'Already up to date.' });
  });

  it('counts changes, singular and plural', () => {
    expect(refreshMessage(reply(1)).text).toBe('1 transaction added or updated.');
    expect(refreshMessage(reply(12)).text).toBe('12 transactions added or updated.');
  });

  it('adds what needs attention and marks it as a problem', () => {
    expect(refreshMessage(reply(3, 1, 2))).toEqual({
      ok: false,
      text: "3 transactions added or updated. One bank needs you to reconnect it (see More). 2 banks couldn't sync. They try again tonight.",
    });
  });
});
