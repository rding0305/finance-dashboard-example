import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorFields, log } from './log.js';

function captured(spy: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  const line = spy.mock.calls[0]?.[0];
  if (typeof line !== 'string') throw new Error('nothing logged');
  return JSON.parse(line) as Record<string, unknown>;
}

describe('log', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes one JSON object per event', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    log.info('sync.done', { added: 3 });
    expect(captured(spy)).toMatchObject({ level: 'info', event: 'sync.done', added: 3 });
  });

  it('redacts fields whose names look sensitive', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    log.warn('x', { accessToken: 'access-sandbox-123', sessionCookie: 'c', apiKey: 'k' });
    const entry = captured(spy);
    expect(entry['accessToken']).toBe('[redacted]');
    expect(entry['sessionCookie']).toBe('[redacted]');
    expect(entry['apiKey']).toBe('[redacted]');
    expect(JSON.stringify(entry)).not.toContain('access-sandbox-123');
  });

  it('strips newlines so input cannot forge a second log line', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    log.error('login.failed', { username: 'bob\n{"level":"info","event":"login.ok"}' });
    expect(String(captured(spy)['username'])).not.toContain('\n');
  });

  it('summarizes errors without a stack', () => {
    const fields = errorFields(new TypeError('bad thing'));
    expect(fields).toEqual({ errorName: 'TypeError', errorMessage: 'bad thing' });
  });
});
