import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOLDS_KEY, MAX_HOLD_NOTE, readHolds, withHold, writeHolds } from './holds';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('hold flags', () => {
  it('turns a stock on with a note, off again, and reads back what was saved', () => {
    let holds = withHold({}, 'BNKA', true, 'LTCG lock');
    holds = withHold(holds, 'NVDA', true);
    expect(holds).toEqual({ BNKA: { note: 'LTCG lock' }, NVDA: { note: '' } });
    holds = withHold(holds, 'NVDA', false);
    expect(holds).toEqual({ BNKA: { note: 'LTCG lock' } });
    expect(writeHolds(holds)).toBe(true);
    expect(readHolds()).toEqual(holds);
    expect(withHold({}, 'BNKA', true, 'x'.repeat(100))['BNKA']?.note).toHaveLength(MAX_HOLD_NOTE);
  });

  it('treats malformed or blocked storage as no flags', () => {
    localStorage.setItem(HOLDS_KEY, '{"bnka": {"note": 1}}');
    expect(readHolds()).toEqual({});
    localStorage.setItem(HOLDS_KEY, 'nope');
    expect(readHolds()).toEqual({});
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(writeHolds({ BNKA: { note: '' } })).toBe(false);
  });
});
