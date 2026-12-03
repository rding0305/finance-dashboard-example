import { afterEach, describe, expect, it } from 'vitest';
import { clearPendingLink, loadPendingLink, savePendingLink } from './linkFlow';

const T = 1_800_000_000_000;

afterEach(() => {
  localStorage.clear();
});

describe('pending Link session', () => {
  it('round-trips the token and what the link was for', () => {
    savePendingLink('link-production-abc-123', { kind: 'reconnect', itemId: 'bankA' }, T);
    expect(loadPendingLink(T + 1000)).toEqual({
      token: 'link-production-abc-123',
      mode: { kind: 'reconnect', itemId: 'bankA' },
      savedAt: T,
    });
  });

  it('forgets a session older than 30 minutes, from the future, or cleared', () => {
    savePendingLink('link-sandbox-abc', { kind: 'new' }, T);
    expect(loadPendingLink(T + 30 * 60 * 1000)).not.toBeNull();
    expect(loadPendingLink(T + 30 * 60 * 1000 + 1)).toBeNull();
    expect(loadPendingLink(T - 1)).toBeNull();
    clearPendingLink();
    expect(loadPendingLink(T)).toBeNull();
  });

  it('ignores anything that is not a pending session', () => {
    localStorage.setItem('plaid-link-pending', 'not json');
    expect(loadPendingLink(T)).toBeNull();
    localStorage.setItem(
      'plaid-link-pending',
      JSON.stringify({ token: 'access-sandbox-stolen', mode: { kind: 'new' }, savedAt: T }),
    );
    expect(loadPendingLink(T)).toBeNull();
  });
});
