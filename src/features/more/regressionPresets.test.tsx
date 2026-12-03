import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  makePreset,
  MAX_PRESETS,
  PRESETS_KEY,
  readPresets,
  withoutPreset,
  withPreset,
  writePresets,
  type Preset,
} from './regressionPresets';
import { DEFAULT_ADVANCED } from './regressionAdvanced';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

const NOW = new Date('2026-11-29T12:00:00.000Z');

function preset(name: string, overrides: Partial<Preset> = {}): Preset {
  return {
    name,
    source: { from: 'file', name: 'bills.csv' },
    derived: [],
    target: 'bill',
    features: ['temp'],
    alpha: 0.1,
    l1Ratio: 0.5,
    advanced: DEFAULT_ADVANCED,
    badges: [],
    savedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe('regression presets', () => {
  it('reads back what was written, newest first', () => {
    const list = withPreset([preset('Older')], preset('Newer', { alpha: 0 }));
    expect(writePresets(list)).toBe(true);
    expect(readPresets().map((p) => [p.name, p.alpha])).toEqual([
      ['Newer', 0],
      ['Older', 0.1],
    ]);
  });

  it('keeps calculated columns, and reads a setup saved before they existed as having none', () => {
    const ratio = { op: 'ratio' as const, a: 'bill', b: 'temp', label: 'bill per degree' };
    writePresets([preset('With', { derived: [ratio] })]);
    expect(readPresets()[0]?.derived).toEqual([ratio]);
    const old: Partial<Preset> = preset('Old');
    delete old.derived;
    delete old.advanced;
    delete old.badges;
    localStorage.setItem(PRESETS_KEY, JSON.stringify([old]));
    expect(readPresets()[0]?.derived).toEqual([]);
    // ...and before advanced settings and badges: the defaults and no badges.
    expect(readPresets()[0]?.advanced).toEqual(DEFAULT_ADVANCED);
    expect(readPresets()[0]?.badges).toEqual([]);
    localStorage.setItem(
      PRESETS_KEY,
      JSON.stringify([preset('Bad op', { derived: [{ ...ratio, op: 'eval' as 'ratio' }] })]),
    );
    expect(readPresets()).toEqual([]);
  });

  it('skips malformed entries and repeats, and treats unreadable storage as empty', () => {
    localStorage.setItem(
      PRESETS_KEY,
      JSON.stringify([
        preset('Good'),
        { ...preset('Bad alpha'), alpha: -1 },
        { ...preset('Bad source'), source: { from: 'web', url: 'https://x' } },
        preset('good'),
        'text',
      ]),
    );
    expect(readPresets().map((p) => p.name)).toEqual(['Good']);
    localStorage.setItem(PRESETS_KEY, '{not json');
    expect(readPresets()).toEqual([]);
    localStorage.setItem(PRESETS_KEY, '{"a":1}');
    expect(readPresets()).toEqual([]);
  });

  it('replaces a setup with the same name whatever its case, and keeps at most the limit', () => {
    let list = [preset('Bills'), preset('Other')];
    list = withPreset(list, preset('  bills ', { alpha: 3 }));
    expect(list.map((p) => [p.name, p.alpha])).toEqual([
      ['  bills ', 3],
      ['Other', 0.1],
    ]);
    expect(withoutPreset(list, 'BILLS').map((p) => p.name)).toEqual(['Other']);
    for (let i = 0; i < MAX_PRESETS + 5; i++) list = withPreset(list, preset(`p${String(i)}`));
    expect(list).toHaveLength(MAX_PRESETS);
    expect(list[0]?.name).toBe(`p${String(MAX_PRESETS + 4)}`);
  });

  it('says why a setup cannot be saved', () => {
    const base = {
      name: 'Bills',
      source: { from: 'file', name: 'bills.csv' } as const,
      derived: [],
      target: 'bill',
      features: ['temp'],
      alpha: 0.1,
      l1Ratio: 0.5,
      advanced: DEFAULT_ADVANCED,
      badges: [],
      now: NOW,
    };
    expect(makePreset(base)).toEqual({ ok: true, preset: preset('Bills') });
    expect(makePreset({ ...base, name: '   ' })).toEqual({
      ok: false,
      error: 'Type a name for this setup.',
    });
    expect(makePreset({ ...base, name: 'x'.repeat(61) })).toMatchObject({ ok: false });
    expect(makePreset({ ...base, alpha: Number.NaN })).toEqual({
      ok: false,
      error: 'Set alpha to a number of 0 or more first.',
    });
    expect(makePreset({ ...base, l1Ratio: 1.5 })).toEqual({
      ok: false,
      error: 'Set the L1 ratio between 0 and 1 first.',
    });
  });

  it('reports a save the browser refused, and reads nothing when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(writePresets([preset('Bills')])).toBe(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(readPresets()).toEqual([]);
  });
});
