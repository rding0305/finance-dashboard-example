import { describe, expect, it } from 'vitest';
import { parseDataset, type Dataset } from '../../lib/regression';
import {
  PANEL_FEATURES,
  PANEL_PERIOD,
  PANEL_TARGET,
  panelStarter,
  pastTargetNote,
} from './regressionStarter';

function dataset(header: string[], rows: (string | number)[][]): Dataset {
  const parsed = parseDataset('t.csv', [header, ...rows].map((r) => r.join(',')).join('\n'));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.dataset;
}

const PANEL_HEADER = ['Row', PANEL_PERIOD, 'Factor score', ...PANEL_FEATURES, PANEL_TARGET];
const panelRow = (i: number): (string | number)[] => [
  `T${String(i)}_2024-Q${String((i % 4) + 1)}`,
  `2024-Q${String((i % 4) + 1)}`,
  50 + i,
  ...PANEL_FEATURES.map((_, f) => (i * (f + 3)) % 7),
  i % 5,
];

describe('panelStarter', () => {
  it("sets the research report's setup on a historical panel", () => {
    const s = panelStarter(dataset(PANEL_HEADER, [0, 1, 2, 3, 4, 5, 6, 7].map(panelRow)));
    expect(s).not.toBeNull();
    expect(s?.target).toBe(PANEL_TARGET);
    // The ten features and nothing else: the app's own score is left out.
    expect(s?.features).toEqual([...PANEL_FEATURES]);
    expect(s?.advanced).toEqual({
      scaling: 'rank',
      group: PANEL_PERIOD,
      impute: true,
      huber: false,
      halfLife: null,
      nonNegative: false,
      cv: 'blocked',
      purgeGap: 1,
      metric: 'spearman',
      oneSe: true,
    });
    // Ridge-heavy, inside the grid the evaluation script searches.
    expect(s?.l1Ratio).toBeLessThanOrEqual(0.3);
  });

  it('keeps the features in the order of the data', () => {
    const reversed = ['Row', PANEL_PERIOD, PANEL_TARGET, ...[...PANEL_FEATURES].reverse()];
    const rows = [0, 1, 2, 3].map((i): (string | number)[] => [
      `T${String(i)}`,
      `2024-Q${String(i + 1)}`,
      i % 3,
      ...PANEL_FEATURES.map((_, f) => (i + f) % 5),
    ]);
    expect(panelStarter(dataset(reversed, rows))?.features).toEqual([...PANEL_FEATURES].reverse());
  });

  it('is not offered for other data, or a panel missing a feature, its period or its target', () => {
    expect(
      panelStarter(
        dataset(
          ['month', 'temp', 'bill'],
          [
            ['Jan', 30, 140],
            ['Feb', 35, 130],
          ],
        ),
      ),
    ).toBeNull();
    const without = (name: string) => {
      const at = PANEL_HEADER.indexOf(name);
      return dataset(
        PANEL_HEADER.filter((_, i) => i !== at),
        [0, 1, 2, 3].map((i) => panelRow(i).filter((_, c) => c !== at)),
      );
    };
    expect(panelStarter(without('CBOP'))).toBeNull();
    expect(panelStarter(without(PANEL_PERIOD))).toBeNull();
    expect(panelStarter(without(PANEL_TARGET))).toBeNull();
  });
});

describe('pastTargetNote', () => {
  it('says nothing for a target that is not a past return', () => {
    expect(pastTargetNote(PANEL_TARGET, ['Mom_12_1_Vol', 'BM'])).toBeNull();
    expect(pastTargetNote('bill', ['Total return 1 year (%)'])).toBeNull();
    expect(pastTargetNote('Earnings yield (%)', ['Return 12 to 1 months ago (%)'])).toBeNull();
  });

  it('names the features worked out from the same past prices', () => {
    const one = pastTargetNote('Total return 1 year (%)', [
      'Return 12 to 1 months ago (%)',
      'Earnings yield (%)',
    ]);
    expect(one).toContain(
      'Total return 1 year (%) is a return that has already happened, and Return 12 to 1 months ago (%) is worked out from the same past prices.',
    );
    expect(one).toContain('a high R² here says nothing about what comes next');
    expect(one).not.toContain('Earnings yield');
    const two = pastTargetNote('Return 12 to 1 months ago (%)', [
      'Volatility 1 year (%)',
      'Factor score',
      'Book-to-market',
    ]);
    expect(two).toContain('and Volatility 1 year (%), Factor score are worked out from');
  });

  it('still says a past return is the past when no feature shares its prices', () => {
    const note = pastTargetNote('Total return 1 year (%)', ['Earnings yield (%)', 'Close']);
    expect(note).toContain('not which will rise next');
    expect(note).toContain(PANEL_TARGET);
    expect(note).not.toContain('same past prices');
  });
});
