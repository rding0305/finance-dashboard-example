import { describe, expect, it } from 'vitest';
import {
  applyDerived,
  autoTuneElasticNet,
  coordinateDescent,
  cvFolds,
  derivedLabel,
  datasetFromRecords,
  fitRegression,
  MAX_CELLS,
  MAX_COLUMNS,
  MAX_DERIVED,
  MAX_DERIVED_LABEL,
  MAX_ROWS,
  parseCsv,
  parseDataset,
  parseJson,
  prepareModel,
  rankNormalize,
  readNumber,
  spearman,
  standardize,
  TUNE_ALPHAS,
  TUNE_L1_RATIOS,
  type Dataset,
  type DerivedOp,
  type Fold,
  type ModelOptions,
  type RegressionFit,
  type RegressionRequest,
  type TuneRequest,
} from './regression';

/** A dataset from plain row objects (through the JSON parser, as an upload would go). */
function table(rows: Record<string, number | string | null>[]): Dataset {
  const parsed = parseJson(JSON.stringify(rows));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.dataset;
}

function fit(data: Dataset, req: Partial<RegressionRequest> & { features: string[] }) {
  const result = fitRegression(data, { target: 'y', alpha: 0, l1Ratio: 0.5, ...req });
  if (!result.ok) throw new Error(result.error);
  return result.fit;
}

const weightOf = (f: RegressionFit, name: string) =>
  f.coefficients.find((c) => c.feature === name)?.weight ?? Number.NaN;

/** Deterministic noise in [-1, 1): reproducible without a seeded RNG. */
const noise = (i: number) => {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return 2 * (s - Math.floor(s)) - 1;
};

/** (1/n)·Σ z·(y − ȳ): the starting correlation coordinate descent works from. */
function rho(x: number[], y: number[]) {
  const { z } = standardize(x);
  const yMean = y.reduce((a, b) => a + b, 0) / y.length;
  return y.reduce((s, v, i) => s + (z[i] ?? 0) * (v - yMean), 0) / y.length;
}

describe('readNumber', () => {
  it('reads plain, signed, decimal and exponent numbers', () => {
    expect(readNumber('42')).toBe(42);
    expect(readNumber(' -3.5 ')).toBe(-3.5);
    expect(readNumber('.25')).toBe(0.25);
    expect(readNumber('1e3')).toBe(1000);
    expect(readNumber(7)).toBe(7);
  });

  it('reads dollar signs and correctly placed thousands separators', () => {
    expect(readNumber('$12')).toBe(12);
    expect(readNumber('1,234.50')).toBe(1234.5);
    expect(readNumber('-$1,234,567')).toBe(-1234567);
  });

  it('treats empty cells and missing markers as missing', () => {
    for (const m of ['', '  ', 'NA', 'n/a', 'NaN', 'null', 'None', '-']) {
      expect(readNumber(m)).toBeNull();
    }
    expect(readNumber(null)).toBeNull();
    expect(readNumber(undefined)).toBeNull();
    expect(readNumber(Number.NaN)).toBeNull();
  });

  it('rejects text that only looks numeric', () => {
    expect(readNumber('0x1f')).toBeUndefined();
    expect(readNumber('12abc')).toBeUndefined();
    expect(readNumber('1,23')).toBeUndefined();
    expect(readNumber('Infinity')).toBeUndefined();
    expect(readNumber(true)).toBeUndefined();
    expect(readNumber({})).toBeUndefined();
  });
});

describe('parseCsv', () => {
  it('keeps numeric columns, ignores text ones and names rows by the first text column', () => {
    const csv =
      String.fromCharCode(0xfeff) +
      'month,"electric, $",temp,notes\r\n' +
      'Jan,"$1,210.00",31,"cold, ""very"""\r\n' +
      'Feb,98.5,NA,\r\n' +
      '\r\n' +
      'Mar,,45,ok\r\n';
    const parsed = parseCsv(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const d = parsed.dataset;
    expect(d.rowCount).toBe(3);
    expect(d.labelColumn).toBe('month');
    expect(d.labels).toEqual(['Jan', 'Feb', 'Mar']);
    expect(d.ignored).toEqual(['month', 'notes']);
    expect(d.columns.map((c) => c.name)).toEqual(['electric, $', 'temp']);
    expect(d.columns[0]?.values).toEqual([1210, 98.5, null]);
    expect(d.columns[1]).toEqual({ name: 'temp', values: [31, null, 45], missing: 1 });
  });

  it('numbers rows when every column is numeric, and handles ragged rows as missing', () => {
    const parsed = parseCsv('a,b\n1,2\n3\n');
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.labelColumn).toBeNull();
    expect(parsed.dataset.labels).toEqual(['1', '2']);
    expect(parsed.dataset.columns[1]?.values).toEqual([2, null]);
  });

  it('reads a quoted cell after a space, with its commas kept inside', () => {
    const parsed = parseCsv('name, amount\nJan, "1,200"\n');
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.columns[0]?.values).toEqual([1200]);
  });

  it('skips blank lines between rows, but in a one-column file counts them as missing', () => {
    const wide = parseCsv('\na,b\n1,2\n\n3,4\n\n\n');
    if (!wide.ok) throw new Error(wide.error);
    expect(wide.dataset.rowCount).toBe(2);
    const narrow = parseCsv('y\n1\n\n3\n\n');
    if (!narrow.ok) throw new Error(narrow.error);
    expect(narrow.dataset.columns[0]?.values).toEqual([1, null, 3]);
    expect(narrow.dataset.labels).toEqual(['1', '2', '3']);
  });

  it('refuses a table with more numbers than it can refit quickly', () => {
    const cols = 30;
    const rows = Math.floor(MAX_CELLS / cols) + 1;
    const line = Array.from({ length: cols }, (_, i) => String(i)).join(',');
    const result = parseCsv(`${line}\n` + `${line}\n`.repeat(rows));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/the most this takes is 250,000/);
  });

  it('names blank and repeated headers uniquely', () => {
    const parsed = parseCsv('x,x,,x\n1,2,3,4\n');
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.columns.map((c) => c.name)).toEqual(['x', 'x (2)', 'Column 3', 'x (3)']);
  });

  it('ignores a column that is entirely missing', () => {
    const parsed = parseCsv('a,b\n1,\n2,NA\n');
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.dataset.ignored).toEqual(['b']);
    expect(parsed.dataset.labelColumn).toBeNull();
  });

  it('explains files it cannot use', () => {
    expect(parseCsv('')).toEqual({ ok: false, error: 'The file is empty.' });
    expect(parseCsv('a,b\n')).toEqual({ ok: false, error: 'The file has a header but no rows.' });
    expect(parseCsv('a\nx\ny\n')).toEqual({
      ok: false,
      error: 'No column in the file holds numbers.',
    });
    const big = 'a\n' + '1\n'.repeat(MAX_ROWS + 1);
    const tooBig = parseCsv(big);
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.error).toMatch(/the most this takes is 10,000/);
  });
});

describe('parseJson', () => {
  it('takes an array of objects, columns in order of first appearance', () => {
    const parsed = parseJson(
      JSON.stringify([
        { id: 'a', kwh: 10, ok: true },
        { id: 'b', kwh: '12.5', temp: 40, nested: { x: 1 } },
        { id: 'c', kwh: null, temp: 41 },
      ]),
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const d = parsed.dataset;
    expect(d.labelColumn).toBe('id');
    expect(d.labels).toEqual(['a', 'b', 'c']);
    expect(d.columns.map((c) => [c.name, c.values])).toEqual([
      ['kwh', [10, 12.5, null]],
      ['temp', [null, 40, 41]],
    ]);
    expect(d.ignored).toEqual(['id', 'ok', 'nested']);
  });

  it('refuses JSON that is not an array of objects', () => {
    expect(parseJson('{')).toEqual({ ok: false, error: "The file isn't valid JSON." });
    expect(parseJson('{"a":1}').ok).toBe(false);
    expect(parseJson('[1,2]').ok).toBe(false);
    expect(parseJson('[]')).toEqual({ ok: false, error: 'The JSON array is empty.' });
  });
});

describe('parseDataset', () => {
  it('picks the parser by extension, then by the first character', () => {
    expect(parseDataset('data.JSON', '[{"a":1}]').ok).toBe(true);
    expect(parseDataset('data.csv', 'a\n1\n').ok).toBe(true);
    expect(parseDataset('export', '  [{"a":1}]').ok).toBe(true);
    expect(parseDataset('export', 'a\n1\n').ok).toBe(true);
  });
});

describe('standardize', () => {
  it('gives mean 0 and population standard deviation 1', () => {
    const { z, mean, sd } = standardize([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(mean).toBe(5);
    expect(sd).toBe(2);
    expect(z.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 12);
    expect(z.reduce((a, b) => a + b * b, 0) / z.length).toBeCloseTo(1, 12);
  });

  it('returns all zeros for a constant column, even with floating-point noise', () => {
    const { z, sd } = standardize([0.1, 0.1, 0.1 + 1e-17, 0.1]);
    expect(sd).toBe(0);
    expect([...z]).toEqual([0, 0, 0, 0]);
  });
});

describe('fitRegression: exact recovery', () => {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const x1 = i;
    const x2 = (i * 7) % 11;
    const x3 = Math.cos(i);
    return { x1, x2, x3, y: 3 + 2 * x1 - 0.5 * x2 + 1.25 * x3 };
  });
  const data = table(rows);

  it('recovers the true coefficients and intercept with no penalty', () => {
    const f = fit(data, { features: ['x1', 'x2', 'x3'], alpha: 0 });
    expect(f.converged).toBe(true);
    const raw = Object.fromEntries(f.coefficients.map((c) => [c.feature, c.rawWeight]));
    expect(raw['x1']).toBeCloseTo(2, 5);
    expect(raw['x2']).toBeCloseTo(-0.5, 5);
    expect(raw['x3']).toBeCloseTo(1.25, 5);
    expect(f.rawIntercept).toBeCloseTo(3, 4);
    expect(f.r2).toBeCloseTo(1, 9);
    expect(f.rmse).toBeLessThan(1e-5);
    expect(f.rowsUsed).toBe(40);
    expect(f.rowsDropped).toBe(0);
  });

  it('reports standardized weights as raw weight times the feature’s spread', () => {
    const f = fit(data, { features: ['x1', 'x2', 'x3'], alpha: 0 });
    for (const c of f.coefficients) expect(c.weight).toBeCloseTo(c.rawWeight * c.sd, 10);
    expect(f.intercept).toBeCloseTo(rows.reduce((s, r) => s + r.y, 0) / rows.length, 10);
  });

  it('returns a row per observation with fitted plus residual equal to actual', () => {
    const f = fit(data, { features: ['x1', 'x2', 'x3'], alpha: 0.3 });
    expect(f.rows).toHaveLength(40);
    expect(f.rows[0]?.rowLabel).toBe('1');
    for (const r of f.rows) expect(r.fitted + r.residual).toBeCloseTo(r.actual, 10);
  });
});

describe('fitRegression: Ridge (l1Ratio = 0)', () => {
  const rows = Array.from({ length: 50 }, (_, i) => {
    const a = noise(i);
    const b = noise(i + 100);
    const c = noise(i + 200);
    return { a, b, c, y: 3 * a - 2 * b + 0.5 * c + 0.1 * noise(i + 300) };
  });
  const data = table(rows);

  it('matches the closed form w = ρ / (1 + alpha) for a single feature', () => {
    const r = rho(
      rows.map((x) => x.a),
      rows.map((x) => x.y),
    );
    for (const alpha of [0, 0.5, 1, 10]) {
      const f = fit(data, { features: ['a'], alpha, l1Ratio: 0 });
      expect(weightOf(f, 'a')).toBeCloseTo(r / (1 + alpha), 10);
    }
  });

  it('shrinks the weights toward zero as alpha grows, but never to exactly zero', () => {
    const norms = [0, 0.1, 1, 10, 100].map((alpha) => {
      const f = fit(data, { features: ['a', 'b', 'c'], alpha, l1Ratio: 0 });
      for (const c of f.coefficients) expect(c.weight).not.toBe(0);
      return Math.hypot(...f.coefficients.map((c) => c.weight));
    });
    for (let i = 1; i < norms.length; i++) expect(norms[i]).toBeLessThan(norms[i - 1] ?? 0);
  });

  it('fits worse (lower R²) with a heavier penalty', () => {
    const light = fit(data, { features: ['a', 'b', 'c'], alpha: 0.01, l1Ratio: 0 });
    const heavy = fit(data, { features: ['a', 'b', 'c'], alpha: 5, l1Ratio: 0 });
    expect(heavy.r2 ?? 1).toBeLessThan(light.r2 ?? 0);
  });
});

describe('fitRegression: Lasso (l1Ratio = 1)', () => {
  const rows = Array.from({ length: 60 }, (_, i) => {
    const signal = noise(i) * 5;
    return {
      signal,
      junk1: noise(i + 1000),
      junk2: noise(i + 2000),
      y: 4 * signal + 0.05 * noise(i + 3000),
    };
  });
  const data = table(rows);

  it('sets irrelevant features to exactly zero and soft-thresholds the relevant one', () => {
    const f = fit(data, { features: ['signal', 'junk1', 'junk2'], alpha: 0.5, l1Ratio: 1 });
    expect(weightOf(f, 'junk1')).toBe(0);
    expect(weightOf(f, 'junk2')).toBe(0);
    const r = rho(
      rows.map((x) => x.signal),
      rows.map((x) => x.y),
    );
    // With the others at zero, the one active weight is S(ρ, alpha) = ρ − alpha.
    expect(weightOf(f, 'signal')).toBeCloseTo(r - 0.5, 10);
  });

  it('zeroes every weight once alpha passes the largest correlation', () => {
    const r = rho(
      rows.map((x) => x.signal),
      rows.map((x) => x.y),
    );
    const f = fit(data, { features: ['signal', 'junk1', 'junk2'], alpha: r + 1, l1Ratio: 1 });
    expect(f.coefficients.every((c) => c.weight === 0)).toBe(true);
    expect(f.r2).toBeCloseTo(0, 12);
    for (const row of f.rows) expect(row.fitted).toBeCloseTo(f.intercept, 12);
  });

  it('keeps more features as l1Ratio moves toward Ridge at the same alpha', () => {
    const nonzero = (l1Ratio: number) =>
      fit(data, {
        features: ['signal', 'junk1', 'junk2'],
        alpha: 0.5,
        l1Ratio,
      }).coefficients.filter((c) => c.weight !== 0).length;
    expect(nonzero(1)).toBe(1);
    expect(nonzero(0)).toBe(3);
  });
});

describe('fitRegression: rows with a blank target', () => {
  const labeled = Array.from({ length: 30 }, (_, i) => {
    const a = noise(i) * 3;
    const b = noise(i + 40);
    return { name: `r${String(i)}`, a, b, y: 5 + 2 * a - 4 * b + 0.2 * noise(i + 80) };
  });
  const unlabeled = [
    { name: 'u1', a: 1.5, b: -0.25, y: null },
    { name: 'u2', a: -50, b: 9, y: null },
  ];

  it('leaves the fit exactly as it is without them', () => {
    for (const settings of [
      { alpha: 0, l1Ratio: 0.5 },
      { alpha: 0.3, l1Ratio: 0 },
      { alpha: 0.3, l1Ratio: 1 },
    ]) {
      const without = fit(table(labeled), { features: ['a', 'b'], ...settings });
      const withThem = fit(table([...labeled.slice(0, 10), ...unlabeled, ...labeled.slice(10)]), {
        features: ['a', 'b'],
        ...settings,
      });
      expect(withThem.coefficients).toEqual(without.coefficients);
      expect(withThem.intercept).toBe(without.intercept);
      expect(withThem.r2).toBe(without.r2);
      // Same rows and values; only their places in the two tables differ.
      const plain = (rows: RegressionFit['rows']) =>
        rows.map(({ rowLabel, actual, fitted, residual }) => ({
          rowLabel,
          actual,
          fitted,
          residual,
        }));
      expect(plain(withThem.rows)).toEqual(plain(without.rows));
      expect(withThem.rowsUsed).toBe(30);
      expect(without.unlabeledPredictions).toEqual([]);
    }
  });

  it('predicts each with the fitted weights, matching the formula in raw units', () => {
    const f = fit(table([...labeled, ...unlabeled]), { features: ['a', 'b'], alpha: 0.2 });
    expect(f.unlabeledPredictions.map((p) => p.rowLabel)).toEqual(['u1', 'u2']);
    for (const [i, u] of unlabeled.entries()) {
      const byRaw =
        f.rawIntercept +
        f.coefficients.reduce((sum, c) => sum + c.rawWeight * (c.feature === 'a' ? u.a : u.b), 0);
      expect(f.unlabeledPredictions[i]?.fitted).toBeCloseTo(byRaw, 10);
    }
  });

  it('recovers the true value for an unlabeled row of an exact linear relationship', () => {
    const exact = Array.from({ length: 20 }, (_, i) => ({
      x: i,
      w: (i * 7) % 5,
      y: 1 + 3 * i - 2 * ((i * 7) % 5),
    }));
    const f = fit(table([...exact, { x: 100, w: 3, y: null }]), { features: ['x', 'w'], alpha: 0 });
    expect(f.unlabeledPredictions[0]?.fitted).toBeCloseTo(1 + 300 - 6, 4);
  });

  it('gives a constant feature no say in a prediction, even where the unlabeled row differs', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ k: 5, x: i, y: 2 * i }));
    const f = fit(table([...rows, { k: 999, x: 4, y: null }]), { features: ['k', 'x'], alpha: 0 });
    expect(f.unlabeledPredictions[0]?.fitted).toBeCloseTo(8, 5);
  });
});

describe('datasetFromRecords', () => {
  it('builds a dataset from row objects the same way as JSON', () => {
    const rows = [
      { Month: 'Jan 2026', Food: 120.5, Total: 300 },
      { Month: 'Feb 2026', Food: 99, Total: null },
    ];
    expect(datasetFromRecords(rows)).toEqual(parseJson(JSON.stringify(rows)));
    expect(datasetFromRecords([])).toEqual({ ok: false, error: 'There are no rows.' });
    expect(datasetFromRecords([1]).ok).toBe(false);
  });
});

describe('fitRegression: edge cases', () => {
  it('gives a constant column weight 0 and flags it, with no NaN anywhere', () => {
    const data = table(Array.from({ length: 10 }, (_, i) => ({ k: 5, x: i, y: 2 * i + 1 })));
    const f = fit(data, { features: ['k', 'x'], alpha: 0 });
    const k = f.coefficients.find((c) => c.feature === 'k');
    expect(k).toMatchObject({ weight: 0, rawWeight: 0, sd: 0, constant: true });
    expect(f.coefficients.find((c) => c.feature === 'x')?.rawWeight).toBeCloseTo(2, 6);
    expect(f.rawIntercept).toBeCloseTo(1, 5);
    const all = [f.r2, f.rmse, f.rawIntercept, ...f.rows.flatMap((r) => [r.fitted, r.residual])];
    expect(all.every((v) => v !== null && Number.isFinite(v))).toBe(true);
  });

  it('splits weight evenly between perfectly collinear features under Ridge', () => {
    const data = table(
      Array.from({ length: 20 }, (_, i) => ({ x: i, x2: 2 * i + 7, y: 3 * i + noise(i) })),
    );
    const f = fit(data, { features: ['x', 'x2'], alpha: 1, l1Ratio: 0 });
    expect(weightOf(f, 'x')).toBeCloseTo(weightOf(f, 'x2'), 4);
    expect(weightOf(f, 'x')).toBeGreaterThan(0);
  });

  it('still fits collinear features with no penalty (weights finite, fit exact)', () => {
    const data = table(Array.from({ length: 20 }, (_, i) => ({ x: i, x2: -i, y: 4 * i - 1 })));
    const f = fit(data, { features: ['x', 'x2'], alpha: 0, l1Ratio: 1 });
    expect(f.converged).toBe(true);
    expect(f.r2).toBeCloseTo(1, 9);
    expect(f.coefficients.every((c) => Number.isFinite(c.weight))).toBe(true);
  });

  it('fits on complete rows, predicts rows missing only the target, and drops the rest', () => {
    const data = table([
      { x: 1, z: 1, y: 2 },
      { x: 2, z: null, y: 4 },
      { x: 3, z: 3, y: null },
      { x: 4, z: 4, y: 8 },
      { x: 5, z: null, y: null },
      { x: 6, z: 6, y: 12 },
    ]);
    const xOnly = fit(data, { features: ['x'] });
    expect(xOnly.rowsUsed).toBe(4);
    expect(xOnly.unlabeledPredictions.map((p) => p.rowLabel)).toEqual(['3', '5']);
    expect(xOnly.rowsDropped).toBe(0);
    const both = fit(data, { features: ['x', 'z'] });
    expect(both.rowsUsed).toBe(3);
    expect(both.rows.map((r) => r.rowLabel)).toEqual(['1', '4', '6']);
    expect(both.unlabeledPredictions.map((p) => p.rowLabel)).toEqual(['3']);
    // Row 2 (z blank) and row 5 (z and y blank) can't be used or predicted.
    expect(both.rowsDropped).toBe(2);
  });

  it('reports R² as null when the target never varies', () => {
    const data = table(Array.from({ length: 5 }, (_, i) => ({ x: i, y: 7 })));
    const f = fit(data, { features: ['x'] });
    expect(f.r2).toBeNull();
    expect(f.rmse).toBe(0);
  });

  it('leaves the target out if it was also ticked as a feature', () => {
    const data = table(Array.from({ length: 5 }, (_, i) => ({ x: i, y: 2 * i })));
    const f = fit(data, { features: ['x', 'y'] });
    expect(f.coefficients.map((c) => c.feature)).toEqual(['x']);
  });

  it('gives the same standardized fit whatever units the target is in', () => {
    const rows = Array.from({ length: 30 }, (_, i) => {
      const a = noise(i);
      const b = 0.9 * a + 0.1 * noise(i + 50);
      return { a, b, y: 2 * a - b + 0.01 * noise(i + 99) };
    });
    const base = fit(table(rows), { features: ['a', 'b'], alpha: 0 });
    for (const scale of [1e-7, 1e7]) {
      const scaled = fit(table(rows.map((r) => ({ ...r, y: r.y * scale }))), {
        features: ['a', 'b'],
        alpha: 0,
      });
      expect(scaled.r2).toBeCloseTo(base.r2 ?? 0, 6);
      expect(weightOf(scaled, 'a') / scale).toBeCloseTo(weightOf(base, 'a'), 4);
      expect(scaled.converged).toBe(true);
    }
  });

  it('stops at maxIter and says it did not converge', () => {
    const data = table(Array.from({ length: 20 }, (_, i) => ({ x: i, x2: i + noise(i), y: i })));
    const f = fit(data, { features: ['x', 'x2'], alpha: 0, maxIter: 1 });
    expect(f.iterations).toBe(1);
    expect(f.converged).toBe(false);
  });

  it('refuses bad settings and selections with a reason', () => {
    const data = table([
      { x: 1, y: 1 },
      { x: 2, y: null },
    ]);
    const err = (req: Partial<RegressionRequest>) => {
      const r = fitRegression(data, {
        target: 'y',
        features: ['x'],
        alpha: 0,
        l1Ratio: 0.5,
        ...req,
      });
      return r.ok ? null : r.error;
    };
    expect(err({ alpha: -1 })).toMatch(/Alpha/);
    expect(err({ alpha: Number.NaN })).toMatch(/Alpha/);
    expect(err({ l1Ratio: 1.5 })).toMatch(/L1 ratio/);
    expect(err({ maxIter: 0 })).toMatch(/Max iterations/);
    expect(err({ tol: 0 })).toMatch(/tolerance/);
    expect(err({ target: 'nope' })).toBe('Pick a target column.');
    expect(err({ features: [] })).toBe('Pick at least one feature column.');
    expect(err({ features: ['ghost'] })).toMatch(/no numeric column called ghost/);
    expect(err({})).toMatch(/Fewer than 2 rows/);
  });
});

describe('coordinateDescent', () => {
  it('leaves an all-zero column at weight 0 and converges in one pass on orthogonal data', () => {
    const z = standardize([1, -1, 1, -1]).z;
    const y = Float64Array.from([2, -2, 2, -2]);
    const out = coordinateDescent([new Float64Array(4), z], y, { alpha: 0, l1Ratio: 1 });
    expect([...out.weights]).toEqual([0, 2]);
    expect(out.converged).toBe(true);
    expect(out.iterations).toBe(2);
  });
});

describe('autoTuneElasticNet', () => {
  /** Seeded uniform numbers in [0, 1) (mulberry32), so every run sees the same data. */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
  }
  /** Standard normal draws (Box–Muller) from a seeded source. */
  function normal(seed: number) {
    const u = rng(seed);
    return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  }

  /** y = 3·x1 − 2·x2 + noise, plus columns of pure noise the target doesn't depend on. */
  function noisy(n: number, extra: number, noiseSd: number, seed = 7) {
    const draw = normal(seed);
    return Array.from({ length: n }, () => {
      const row: Record<string, number> = { x1: draw(), x2: draw() };
      for (let j = 0; j < extra; j++) row[`n${String(j)}`] = draw();
      row['y'] = 3 * (row['x1'] ?? 0) - 2 * (row['x2'] ?? 0) + noiseSd * draw();
      return row;
    });
  }

  function tune(data: Dataset, req: Partial<TuneRequest> & { features: string[] }) {
    const result = autoTuneElasticNet(data, { target: 'y', ...req });
    if (!result.ok) throw new Error(result.error);
    return result.tune;
  }

  /** Out-of-fold RMSE done the slow way: fitRegression on each fold's training rows. */
  function bruteForceCv(
    rows: Record<string, number>[],
    features: string[],
    folds: readonly Fold[],
    alpha: number,
    l1Ratio: number,
  ) {
    let sse = 0;
    for (const fold of folds) {
      const train = fold.train.map((i) => rows[i] ?? {});
      const model = fit(table(train), { features, alpha, l1Ratio, tol: 1e-10, maxIter: 100_000 });
      for (const i of fold.test) {
        const row = rows[i] ?? {};
        const predicted = model.coefficients.reduce(
          (sum, c) => sum + c.rawWeight * (row[c.feature] ?? 0),
          model.rawIntercept,
        );
        sse += ((row['y'] ?? 0) - predicted) ** 2;
      }
    }
    return Math.sqrt(sse / rows.length);
  }

  const features = (extra: number) => [
    'x1',
    'x2',
    ...Array.from({ length: extra }, (_, j) => `n${String(j)}`),
  ];

  it('picks some regularization on noisy data with many useless columns, and beats no penalty', () => {
    const rows = noisy(60, 15, 3);
    const t = tune(table(rows), { features: features(15) });
    expect(t.scheme).toBe('k-fold');
    expect(t.folds).toBe(5);
    expect(t.rowsUsed).toBe(60);
    expect(t.scores).toHaveLength(TUNE_L1_RATIOS.length * TUNE_ALPHAS.length);
    expect(t.converged).toBe(true);
    expect(t.alpha).toBeGreaterThan(0);
    const ols = t.scores.filter((s) => s.alpha === 0).map((s) => s.cvRmse);
    for (const r of ols) expect(t.cvRmse).toBeLessThan(r);
    expect(Math.min(...t.scores.map((s) => s.cvRmse))).toBe(t.cvRmse);

    // At the chosen penalty the two real drivers carry the biggest weights, with the right signs.
    const model = fit(table(rows), { features: features(15), alpha: t.alpha, l1Ratio: t.l1Ratio });
    const ranked = [...model.coefficients].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
    expect(
      ranked
        .slice(0, 2)
        .map((c) => c.feature)
        .sort(),
    ).toEqual(['x1', 'x2']);
    expect(weightOf(model, 'x1')).toBeGreaterThan(0);
    expect(weightOf(model, 'x2')).toBeLessThan(0);
    // Held-out error is honest: no better than the error on the rows the fit saw.
    expect(t.cvRmse).toBeGreaterThan(model.rmse);
  });

  it('leaves the penalty near zero when the target is an exact line', () => {
    const rows = noisy(40, 0, 0);
    const t = tune(table(rows), { features: features(0) });
    expect(t.alpha).toBeLessThanOrEqual(0.001);
    expect(t.cvRmse).toBeLessThan(0.01);
  });

  it('turns the penalty up when nothing explains the target', () => {
    const draw = normal(11);
    const rows = Array.from({ length: 50 }, () => ({ a: draw(), b: draw(), c: draw(), y: draw() }));
    const t = tune(table(rows), { features: ['a', 'b', 'c'] });
    expect(t.alpha).toBeGreaterThanOrEqual(1);
    const model = fit(table(rows), {
      features: ['a', 'b', 'c'],
      alpha: t.alpha,
      l1Ratio: t.l1Ratio,
    });
    for (const c of model.coefficients) expect(Math.abs(c.weight)).toBeLessThan(0.15);
  });

  it('matches fitting each fold the slow way, for 5 folds and for leave-one-out', () => {
    const many = noisy(23, 3, 1, 3);
    const few = noisy(9, 3, 1, 5);
    const pairs = [
      { alpha: 0.1, l1Ratio: 0.5 },
      { alpha: 1, l1Ratio: 0 },
      { alpha: 0.032, l1Ratio: 1 },
    ];
    for (const [rows, k, scheme] of [
      [many, 5, 'k-fold'],
      [few, 9, 'leave-one-out'],
    ] as const) {
      const t = tune(table(rows), { features: features(3), tol: 1e-10, maxIter: 100_000 });
      expect(t.scheme).toBe(scheme);
      expect(t.folds).toBe(k);
      for (const { alpha, l1Ratio } of pairs) {
        const score = t.scores.find((s) => s.alpha === alpha && s.l1Ratio === l1Ratio);
        const { folds } = cvFolds(rows.length, {
          mode: 'random',
          period: null,
          periods: 0,
          purgeGap: 0,
        });
        expect(score?.cvRmse).toBeCloseTo(
          bruteForceCv(rows, features(3), folds, alpha, l1Ratio),
          6,
        );
      }
    }
  });

  it('uses only rows with the target and every feature, and says when there are too few', () => {
    const rows = [
      { x: 1, y: 2 },
      { x: 2, y: null },
      { x: null, y: 5 },
      { x: 3, y: 6 },
    ];
    const err = autoTuneElasticNet(table(rows), { target: 'y', features: ['x'] });
    expect(err).toEqual({
      ok: false,
      error: 'Auto-tune needs at least 3 rows with the target and every chosen feature filled in.',
    });
    const t = tune(table([...rows, { x: 4, y: 8 }]), { features: ['x'] });
    expect(t.rowsUsed).toBe(3);
    expect(t.scheme).toBe('leave-one-out');
  });

  it('refuses a bad grid or a missing column', () => {
    const data = table(noisy(20, 0, 1));
    const err = (req: Partial<TuneRequest>) => {
      const r = autoTuneElasticNet(data, { target: 'y', features: ['x1', 'x2'], ...req });
      return r.ok ? null : r.error;
    };
    expect(err({ l1Ratios: [0.5, 2] })).toBe('Every L1 ratio to try must be between 0 and 1.');
    expect(err({ alphas: [] })).toBe('Every alpha to try must be a number of 0 or more.');
    expect(err({ alphas: [-1] })).toBe('Every alpha to try must be a number of 0 or more.');
    expect(err({ features: ['nope'] })).toBe("There's no numeric column called nope.");
    expect(err({ target: 'nope' })).toBe('Pick a target column.');
  });

  it('stays quick on the biggest tables the explorer takes', () => {
    for (const [n, p] of [
      [MAX_CELLS / MAX_COLUMNS, MAX_COLUMNS],
      [MAX_ROWS, MAX_CELLS / MAX_ROWS],
    ] as const) {
      const draw = normal(n + p);
      const rows = Array.from({ length: n }, () => {
        const row: Record<string, number> = {};
        for (let j = 0; j < p - 1; j++) row[`c${String(j)}`] = draw();
        row['y'] = (row['c0'] ?? 0) - (row['c1'] ?? 0) + draw();
        return row;
      });
      const data = datasetFromRecords(rows);
      if (!data.ok) throw new Error(data.error);
      expect(data.dataset.rowCount * data.dataset.columns.length).toBe(MAX_CELLS);
      const names = data.dataset.columns.map((c) => c.name).filter((c) => c !== 'y');
      const start = performance.now();
      const result = autoTuneElasticNet(data.dataset, { target: 'y', features: names });
      const ms = performance.now() - start;
      expect(result.ok).toBe(true);
      expect(ms).toBeLessThan(5000);
    }
  });
});

describe('applyDerived', () => {
  const base = table([
    { name: 'a', x: 10, z: 2, w: 1 },
    { name: 'b', x: 6, z: 0, w: -3 },
    { name: 'c', x: null, z: 4, w: 0 },
    { name: 'd', x: 9, z: 3, w: Math.E },
  ]);
  const values = (d: Dataset, name: string) => d.columns.find((c) => c.name === name)?.values;
  const spec = (op: DerivedOp, a: string, b: string | null, label = derivedLabel(op, a, b)) => ({
    op,
    a,
    b,
    label,
  });

  it('names columns "A / B", "A - B" and "ln(A)" unless told otherwise', () => {
    expect(derivedLabel('ratio', 'x', 'z')).toBe('x / z');
    expect(derivedLabel('difference', 'x', 'z')).toBe('x - z');
    expect(derivedLabel('log', 'x', null)).toBe('ln(x)');
  });

  it('divides, blank where B is 0 or either side is blank', () => {
    const { dataset, skipped } = applyDerived(base, [spec('ratio', 'x', 'z')]);
    expect(skipped).toEqual([]);
    expect(values(dataset, 'x / z')).toEqual([5, null, null, 3]);
    expect(dataset.columns.find((c) => c.name === 'x / z')?.missing).toBe(2);
  });

  it('subtracts, blank where either side is blank', () => {
    const { dataset } = applyDerived(base, [spec('difference', 'x', 'z', 'gap')]);
    expect(values(dataset, 'gap')).toEqual([8, 6, null, 6]);
  });

  it('takes the natural log, blank at 0 and below', () => {
    const { dataset } = applyDerived(base, [spec('log', 'w', null)]);
    const logged = values(dataset, 'ln(w)') ?? [];
    expect(logged.slice(0, 3)).toEqual([0, null, null]);
    expect(logged[3]).toBeCloseTo(1, 12);
  });

  it('blanks results that are not finite numbers', () => {
    const huge = table([
      { p: 1e308, q: 1e-308 },
      { p: -1e308, q: 1e308 },
      { p: 4, q: 2 },
    ]);
    const { dataset } = applyDerived(huge, [spec('ratio', 'p', 'q'), spec('difference', 'p', 'q')]);
    expect(values(dataset, 'p / q')).toEqual([null, -1, 2]);
    expect(values(dataset, 'p - q')).toEqual([1e308, null, 2]);
  });

  it('can build on an earlier calculated column, and leaves the data itself alone', () => {
    const { dataset } = applyDerived(base, [spec('ratio', 'x', 'z'), spec('log', 'x / z', null)]);
    expect(values(dataset, 'ln(x / z)')?.[0]).toBeCloseTo(Math.log(5), 12);
    expect(dataset.columns.map((c) => c.name)).toEqual(['x', 'z', 'w', 'x / z', 'ln(x / z)']);
    expect(base.columns.map((c) => c.name)).toEqual(['x', 'z', 'w']);
    expect(dataset.labels).toEqual(base.labels);
    expect(applyDerived(base, []).dataset).toBe(base);
  });

  it('skips what it cannot make, says why, and still makes the rest', () => {
    const { dataset, skipped } = applyDerived(base, [
      spec('ratio', 'x', 'z', 'x'),
      spec('ratio', 'x', 'z', 'name'),
      spec('difference', 'x', 'nope'),
      spec('difference', 'x', null, 'no b'),
      spec('log', 'z', null, '   '),
      spec('difference', 'z', 'z', 'zero'),
      spec('log', 'w', null, 'kept'),
      spec('ratio', 'w', 'x', 'x'.repeat(MAX_DERIVED_LABEL + 1)),
      { ...spec('log', 'z', null), label: 'all blank' },
    ]);
    expect(skipped).toEqual([
      { label: 'x', error: "There's already a column called x." },
      { label: 'name', error: "There's already a column called name." },
      { label: 'x - nope', error: "There's no numeric column called nope." },
      { label: 'no b', error: "There's no numeric column called (none picked)." },
      { label: 'ln(z)', error: 'Give the calculated column a name.' },
      {
        label: 'x'.repeat(MAX_DERIVED_LABEL + 1),
        error: `Keep the name to ${String(MAX_DERIVED_LABEL)} characters.`,
      },
    ]);
    // z − z is 0 everywhere: a real column, just constant. ln(z) has blanks but isn't all blank.
    expect(dataset.columns.map((c) => c.name)).toEqual([
      'x',
      'z',
      'w',
      'zero',
      'kept',
      'all blank',
    ]);
    const blank = applyDerived(table([{ v: -1 }, { v: 0 }]), [spec('log', 'v', null)]);
    expect(blank.skipped).toEqual([
      { label: 'ln(v)', error: 'ln(v) would be blank in every row.' },
    ]);
  });

  it('stops at the column, cell and count limits', () => {
    const wide = table([
      Object.fromEntries(Array.from({ length: MAX_COLUMNS }, (_, i) => [`c${String(i)}`, i + 1])),
    ]);
    expect(applyDerived(wide, [spec('log', 'c0', null)]).skipped[0]?.error).toBe(
      `The table already has ${String(MAX_COLUMNS)} numeric columns, the most it takes.`,
    );
    const many = Array.from({ length: MAX_DERIVED + 1 }, (_, i) =>
      spec('log', 'x', null, `l${String(i)}`),
    );
    const out = applyDerived(base, many);
    expect(out.dataset.columns).toHaveLength(3 + MAX_DERIVED);
    expect(out.skipped).toEqual([
      {
        label: `l${String(MAX_DERIVED)}`,
        error: `A table takes at most ${String(MAX_DERIVED)} calculated columns.`,
      },
    ]);
    const rows = MAX_CELLS / 2;
    const tall: Dataset = {
      labelColumn: null,
      labels: Array.from({ length: rows }, (_, i) => String(i + 1)),
      columns: ['p', 'q'].map((name) => ({
        name,
        values: Array.from({ length: rows }, (_, i) => i + 1),
        missing: 0,
      })),
      ignored: [],
      rowCount: rows,
    };
    expect(applyDerived(tall, [spec('ratio', 'p', 'q')]).skipped[0]?.error).toBe(
      `Another column would take the table past ${MAX_CELLS.toLocaleString('en-US')} numbers.`,
    );
  });

  it('feeds calculated columns to fitRegression and autoTuneElasticNet like any other', () => {
    // y = 4·ln(u) + 2·(p / q) exactly: linear only in the calculated columns.
    const rows = Array.from({ length: 30 }, (_, i) => {
      const u = 1 + ((i * 7) % 13);
      const p = 2 + ((i * 5) % 11);
      const q = 1 + ((i * 3) % 7);
      return { u, p, q, y: 4 * Math.log(u) + 2 * (p / q) };
    });
    const { dataset, skipped } = applyDerived(table(rows), [
      spec('log', 'u', null),
      spec('ratio', 'p', 'q', 'p per q'),
    ]);
    expect(skipped).toEqual([]);
    const model = fit(dataset, { features: ['ln(u)', 'p per q'], tol: 1e-12, maxIter: 100_000 });
    expect(model.r2).toBeCloseTo(1, 9);
    const raw = (f: string) => model.coefficients.find((c) => c.feature === f)?.rawWeight;
    expect(raw('ln(u)')).toBeCloseTo(4, 6);
    expect(raw('p per q')).toBeCloseTo(2, 6);
    // On the raw columns the same model can't be exact.
    expect(fit(table(rows), { features: ['u', 'p', 'q'] }).r2).toBeLessThan(0.99);

    const tuned = autoTuneElasticNet(dataset, { target: 'y', features: ['ln(u)', 'p per q'] });
    if (!tuned.ok) throw new Error(tuned.error);
    expect(tuned.tune.alpha).toBeLessThanOrEqual(0.001);
    expect(tuned.tune.cvRmse).toBeLessThan(0.01);

    // A calculated column can be the target too.
    const asTarget = fitRegression(dataset, {
      target: 'p per q',
      features: ['p', 'q'],
      alpha: 0,
      l1Ratio: 0,
    });
    expect(asTarget.ok).toBe(true);
  });
});

describe('model options', () => {
  /** Seeded normal draws, so every run sees the same data. */
  function normals(seed: number) {
    let a = seed >>> 0;
    const u = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
  }
  const raw = (f: RegressionFit, name: string) =>
    f.coefficients.find((c) => c.feature === name)?.rawWeight ?? Number.NaN;

  it('keeps text columns, so one can name periods or groups', () => {
    const d = table([
      { when: '2024-01', x: 1, y: 2 },
      { when: 'NA', x: 2, y: 3 },
    ]);
    expect(d.text).toEqual([{ name: 'when', values: ['2024-01', null] }]);
  });

  it('rank-normalizes to [-1, 1], ties sharing the average, within each group', () => {
    expect(rankNormalize([10, 30, 20, 20], null)).toEqual([-1, 1, 0, 0]);
    expect(rankNormalize([5, null, 7], null)).toEqual([-1, null, 1]);
    expect(rankNormalize([3, 9, 1, 100, 50, 7], ['a', 'a', 'a', 'b', 'b', null])).toEqual([
      0,
      1,
      -1,
      1,
      -1,
      null,
    ]);
    expect(rankNormalize([4], null)).toEqual([0]);
  });

  it('computes Spearman correlation on ranks, ties included', () => {
    expect(spearman([1, 2, 3, 4], [10, 20, 30, 40])).toBe(1);
    expect(spearman([1, 2, 3, 4], [9, 4, 1, 0])).toBe(-1);
    expect(spearman([1, 2, 3, 4], [1, 8, 27, 1000])).toBe(1); // only order counts
    expect(spearman([1, 2, 2, 3], [1, 2, 3, 4])).toBeCloseTo(0.9487, 4);
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull();
    expect(spearman([1], [2])).toBeNull();
  });

  it('fits ranks the same however a feature is stretched, under rank scaling', () => {
    const draw = normals(3);
    const rows = Array.from({ length: 40 }, () => {
      const x = draw();
      return { x, ex: Math.exp(3 * x), y: x + 0.3 * draw() };
    });
    const onX = fit(table(rows), { features: ['x'], alpha: 0.1, model: { scaling: 'rank' } });
    const onExp = fit(table(rows), { features: ['ex'], alpha: 0.1, model: { scaling: 'rank' } });
    expect(onExp.r2).toBeCloseTo(onX.r2 ?? Number.NaN, 12);
    expect(onExp.coefficients[0]?.weight).toBeCloseTo(onX.coefficients[0]?.weight ?? 0, 12);
    // Without rank scaling the stretched feature fits worse.
    expect(fit(table(rows), { features: ['ex'], alpha: 0.1 }).r2).toBeLessThan((onX.r2 ?? 0) - 0.1);
  });

  it('ranks within the period column when one is chosen', () => {
    const rows = [
      { p: 'A', x: 1, y: 1 },
      { p: 'A', x: 2, y: 2 },
      { p: 'A', x: 3, y: 3 },
      { p: 'B', x: 100, y: 1 },
      { p: 'B', x: 200, y: 2 },
      { p: 'B', x: 300, y: 3 },
    ];
    const f = fit(table(rows), { features: ['x'], model: { scaling: 'rank', group: 'p' } });
    // Within each period x's ranks are −1, 0, 1, and so is y's order: an exact fit.
    expect(f.r2).toBeCloseTo(1, 9);
    expect(fit(table(rows), { features: ['x'] }).r2).toBeLessThan(0.5);
  });

  it('fills a blank feature with 0, the median rank, only when asked to', () => {
    const rows = [
      { x: 1, z: 5, y: 1 },
      { x: 2, z: null, y: 2 },
      { x: 3, z: 1, y: 3 },
      { x: 4, z: 3, y: 4 },
    ];
    const dropped = fit(table(rows), { features: ['x', 'z'], model: { scaling: 'rank' } });
    expect(dropped.rowsUsed).toBe(3);
    expect(dropped.imputed).toBe(0);
    const filled = fit(table(rows), {
      features: ['x', 'z'],
      model: { scaling: 'rank', impute: true },
    });
    expect(filled.rowsUsed).toBe(4);
    expect(filled.imputed).toBe(1);
    const prepared = prepareModel(table(rows), {
      target: 'y',
      features: ['z'],
      model: { scaling: 'rank', impute: true },
    });
    if (!prepared.ok) throw new Error(prepared.error);
    expect(Array.from(prepared.design.x[0] ?? [])).toEqual([1, 0, -1, 0]);
    // Standard scaling never fills: there's no median rank to use.
    expect(fit(table(rows), { features: ['x', 'z'], model: { impute: true } }).rowsUsed).toBe(3);
  });

  it('matches plain coordinate descent when no option is on', () => {
    const draw = normals(5);
    const rows = Array.from({ length: 30 }, () => {
      const a = draw();
      const b = draw();
      return { a, b, y: 2 * a - b + draw() };
    });
    const f = fit(table(rows), { features: ['a', 'b'], alpha: 0.3, l1Ratio: 0.4, tol: 1e-12 });
    const za = standardize(rows.map((r) => r.a));
    const zb = standardize(rows.map((r) => r.b));
    const yMean = rows.reduce((s, r) => s + r.y, 0) / rows.length;
    const core = coordinateDescent(
      [za.z, zb.z],
      Float64Array.from(rows, (r) => r.y - yMean),
      { alpha: 0.3, l1Ratio: 0.4, tol: 1e-12 },
    );
    expect(f.coefficients[0]?.weight).toBeCloseTo(core.weights[0] ?? 0, 9);
    expect(f.coefficients[1]?.weight).toBeCloseTo(core.weights[1] ?? 0, 9);
    expect(f.intercept).toBeCloseTo(yMean, 9);
  });

  it('shrugs off a massive target outlier with the Huber pass', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      x: i,
      y: 2 * i + 1 + 0.01 * Math.sin(i * 7),
    }));
    const outlier = rows[25];
    if (outlier) outlier.y = 10_000;
    const plain = fit(table(rows), { features: ['x'] });
    const robust = fit(table(rows), { features: ['x'], model: { huber: true } });
    expect(Math.abs(raw(plain, 'x') - 2)).toBeGreaterThan(5);
    // Two passes, not iterated to convergence: the outlier's pull shrinks about tenfold.
    expect(Math.abs(raw(robust, 'x') - 2)).toBeLessThan(0.15 * Math.abs(raw(plain, 'x') - 2));
    // A merely large outlier is all but gone after the second pass.
    const moderate = rows.map((r, i) => (i === 25 ? { ...r, y: 400 } : r));
    const m = fit(table(moderate), { features: ['x'], model: { huber: true } });
    const mPlain = fit(table(moderate), { features: ['x'] });
    expect(Math.abs(raw(m, 'x') - 2)).toBeLessThan(0.15 * Math.abs(raw(mPlain, 'x') - 2));
    expect(Math.abs(raw(m, 'x') - 2)).toBeLessThan(0.2);
    expect(robust.huber?.downweighted).toBeGreaterThanOrEqual(1);
    expect(robust.huber?.scale).toBeGreaterThan(0);
    expect(plain.huber).toBeNull();
    // The outlier is the one that lost the most weight: its residual is by far the largest.
    const worst = [...robust.rows].sort((a, b) => Math.abs(b.residual) - Math.abs(a.residual))[0];
    expect(worst?.rowLabel).toBe('26');
  });

  it('skips the Huber pass when residuals have no spread to scale by', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ x: i, y: 3 * i }));
    expect(fit(table(rows), { features: ['x'], model: { huber: true } }).huber).toBeNull();
  });

  it('keeps every weight at 0 or above when asked to', () => {
    const draw = normals(9);
    const rows = Array.from({ length: 50 }, () => {
      const a = draw();
      const b = draw();
      return { a, b, y: 3 * a - 2 * b + 0.1 * draw() };
    });
    const free = fit(table(rows), { features: ['a', 'b'] });
    const capped = fit(table(rows), { features: ['a', 'b'], model: { nonNegative: true } });
    expect(raw(free, 'b')).toBeLessThan(-1.5);
    expect(raw(capped, 'b')).toBe(0);
    expect(raw(capped, 'a')).toBeGreaterThan(2);
    for (const c of capped.coefficients) expect(c.weight).toBeGreaterThanOrEqual(0);
  });

  it('leans on recent rows, or recent periods, with a half-life', () => {
    // The slope is 1 for the first 30 rows and 3 for the last 30.
    const rows = Array.from({ length: 60 }, (_, i) => {
      const x = (i % 10) - 4.5;
      return { period: Math.floor(i / 10), x, y: (i < 30 ? 1 : 3) * x };
    });
    const flat = raw(fit(table(rows), { features: ['x'] }), 'x');
    const recent = raw(fit(table(rows), { features: ['x'], model: { halfLife: 5 } }), 'x');
    const byPeriod = raw(
      fit(table(rows), { features: ['x'], model: { halfLife: 0.5, group: 'period' } }),
      'x',
    );
    expect(flat).toBeCloseTo(2, 6);
    expect(recent).toBeGreaterThan(2.8);
    expect(byPeriod).toBeGreaterThan(2.9);
    const prepared = prepareModel(table(rows), {
      target: 'y',
      features: ['x'],
      model: { halfLife: 1, group: 'period' },
    });
    if (!prepared.ok) throw new Error(prepared.error);
    const { decay } = prepared.design;
    expect(decay[59]).toBe(1);
    expect(decay[49]).toBe(0.5); // one period older
    expect(decay[0]).toBe(0.5 ** 5);
  });

  it('orders periods by date when they read as dates, else as they first appear', () => {
    // Month names sort alphabetically as text; by date they run in time order.
    const months = ['October 2026', 'November 2026', 'December 2026', 'January 2027'];
    const byDate = months.map((m, i) => ({ when: m, x: i, y: i }));
    const d = prepareModel(table([...byDate].reverse()), {
      target: 'y',
      features: ['x'],
      model: { group: 'when' },
    });
    if (!d.ok) throw new Error(d.error);
    expect(Array.from(d.design.period ?? [])).toEqual([3, 2, 1, 0]);
    const labels = prepareModel(
      table([
        { g: 'beta', x: 1, y: 1 },
        { g: 'alpha', x: 2, y: 2 },
        { g: 'beta', x: 3, y: 3 },
      ]),
      { target: 'y', features: ['x'], model: { group: 'g' } },
    );
    if (!labels.ok) throw new Error(labels.error);
    expect(Array.from(labels.design.period ?? [])).toEqual([0, 1, 0]);
  });

  it('ages rows by their distance in the data, counting rows left out between', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ x: i >= 10 && i < 25 ? null : i, y: i }));
    const d = prepareModel(table(rows), { target: 'y', features: ['x'], model: { halfLife: 5 } });
    if (!d.ok) throw new Error(d.error);
    const { decay, rows: used } = d.design;
    expect(used[9]).toBe(9);
    // Row 9 is 20 rows before the newest (29): four half-lives.
    expect(decay[9]).toBeCloseTo(0.5 ** 4, 12);
  });

  it('refuses a bad half-life or a group column that is not there', () => {
    const data = table([
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ]);
    const err = (model: Partial<ModelOptions>) => {
      const r = fitRegression(data, { target: 'y', features: ['x'], alpha: 0, l1Ratio: 0, model });
      return r.ok ? null : r.error;
    };
    expect(err({ halfLife: 0 })).toBe('The half-life must be a number above 0.');
    expect(err({ halfLife: Number.NaN })).toBe('The half-life must be a number above 0.');
    expect(err({ group: 'when' })).toBe("There's no column called when.");
  });

  it('leaves out rows whose period is blank', () => {
    const f = fit(
      table([
        { p: 'a', x: 1, y: 1 },
        { p: null, x: 2, y: 2 },
        { p: 'b', x: 3, y: 4 },
        { p: 'b', x: 4, y: 3 },
      ]),
      { features: ['x'], model: { group: 'p' } },
    );
    expect(f.rowsUsed).toBe(3);
    expect(f.rowsDropped).toBe(1);
  });
});

describe('cvFolds', () => {
  const tested = (folds: readonly Fold[]) => folds.flatMap((f) => f.test).sort((a, b) => a - b);

  it('tests every row exactly once in random folds, and is the same every time', () => {
    const a = cvFolds(23, { mode: 'random', period: null, periods: 0, purgeGap: 0 });
    expect(a.scheme).toBe('k-fold');
    expect(a.folds).toHaveLength(5);
    expect(tested(a.folds)).toEqual(Array.from({ length: 23 }, (_, i) => i));
    for (const f of a.folds) expect(f.train.length + f.test.length).toBe(23);
    expect(cvFolds(23, { mode: 'random', period: null, periods: 0, purgeGap: 0 })).toEqual(a);
    // Shuffled, not dealt in turn.
    expect(
      a.folds.some((f) => f.test.some((i, k) => k > 0 && i - (f.test[k - 1] ?? 0) !== 5)),
    ).toBe(true);
    expect(cvFolds(9, { mode: 'random', period: null, periods: 0, purgeGap: 0 }).scheme).toBe(
      'leave-one-out',
    );
  });

  it('splits rows, or periods, into contiguous blocks', () => {
    const rows = cvFolds(10, { mode: 'blocked', period: null, periods: 0, purgeGap: 2 });
    expect(rows.scheme).toBe('blocked');
    expect(rows.folds.map((f) => f.test)).toEqual([
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
      [8, 9],
    ]);
    // No period column: the purge gap doesn't apply.
    expect(rows.folds[1]?.train).toEqual([0, 1, 4, 5, 6, 7, 8, 9]);

    const period = Int32Array.from({ length: 20 }, (_, i) => Math.floor(i / 2)); // 10 periods
    const byPeriod = cvFolds(20, { mode: 'blocked', period, periods: 10, purgeGap: 0 });
    expect(byPeriod.folds[0]?.test).toEqual([0, 1, 2, 3]);
  });

  it('purges the periods next to each test block from training', () => {
    const period = Int32Array.from({ length: 10 }, (_, i) => i);
    const { folds } = cvFolds(10, { mode: 'blocked', period, periods: 10, purgeGap: 1 });
    // Block 2 tests periods 2–3, so periods 1 and 4 leave training.
    expect(folds[1]?.test).toEqual([2, 3]);
    expect(folds[1]?.train).toEqual([0, 5, 6, 7, 8, 9]);
    expect(folds[0]?.train).toEqual([3, 4, 5, 6, 7, 8, 9]);
    const wide = cvFolds(10, { mode: 'blocked', period, periods: 10, purgeGap: 3 });
    expect(wide.folds[2]?.train).toEqual([0, 9]);
  });

  it('drops folds left with too little to train on', () => {
    const period = Int32Array.from([0, 0, 1, 1]);
    const { folds } = cvFolds(4, { mode: 'blocked', period, periods: 2, purgeGap: 1 });
    expect(folds).toEqual([]);
  });
});

describe('autoTuneElasticNet: metrics, 1-SE and blocked folds', () => {
  function rows(n: number, seed: number) {
    let a = seed >>> 0;
    const u = () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    return Array.from({ length: n }, (_, i) => {
      const x1 = u() * 2 - 1;
      const x2 = u() * 2 - 1;
      const n1 = u() * 2 - 1;
      return {
        period: Math.floor(i / 6),
        x1,
        x2,
        n1,
        y: Math.exp(2 * x1) - x2 + 0.5 * (u() - 0.5),
      };
    });
  }
  const features = ['x1', 'x2', 'n1'];
  const tune = (req: Partial<TuneRequest>, data = table(rows(60, 4))) => {
    const out = autoTuneElasticNet(data, { target: 'y', features, ...req });
    if (!out.ok) throw new Error(out.error);
    return out.tune;
  };

  it('tries the ridge-heavy grid', () => {
    expect(TUNE_L1_RATIOS).toEqual([0, 0.05, 0.15, 0.3, 0.5, 1]);
    expect(tune({}).scores).toHaveLength(6 * 26);
  });

  it('tunes by mean Spearman across folds and reports the rank ICIR', () => {
    const t = tune({ metric: 'spearman' });
    expect(t.metric).toBe('spearman');
    expect(t.spearman).toBeGreaterThan(0.7);
    expect(t.icir).toBeGreaterThan(0);
    const valid = t.scores.filter((s) => s.spearman !== null);
    expect(Math.max(...valid.map((s) => s.spearman ?? -1))).toBe(t.spearman);
    // A huge penalty predicts the same for every row, which can't be ranked.
    expect(t.scores.find((s) => s.alpha === 1000 && s.l1Ratio === 1)?.spearman).toBeNull();
    // The ICIR is mean over standard deviation, and the SE is the deviation over √folds.
    const s = t.scores.find((x) => x.alpha === t.alpha && x.l1Ratio === t.l1Ratio);
    if (s?.spearman && s.icir && s.spearmanSe) {
      expect(s.spearman / s.icir / Math.sqrt(t.folds)).toBeCloseTo(s.spearmanSe, 12);
    }
  });

  it('with the 1-SE rule, picks the largest alpha within one standard error at the best L1 ratio', () => {
    for (const metric of ['rmse', 'spearman'] as const) {
      const plain = tune({ metric });
      const parsimonious = tune({ metric, oneSe: true });
      expect(parsimonious.best).toEqual({ alpha: plain.alpha, l1Ratio: plain.l1Ratio });
      expect(parsimonious.l1Ratio).toBe(plain.l1Ratio);
      expect(parsimonious.alpha).toBeGreaterThanOrEqual(plain.alpha);
      const best = plain.scores.find((s) => s.alpha === plain.alpha && s.l1Ratio === plain.l1Ratio);
      if (metric === 'rmse') {
        expect(parsimonious.cvRmse).toBeLessThanOrEqual(plain.cvRmse + (best?.rmseSe ?? 0) + 1e-12);
      } else {
        expect(parsimonious.spearman ?? -1).toBeGreaterThanOrEqual(
          (plain.spearman ?? 0) - (best?.spearmanSe ?? 0) - 1e-12,
        );
      }
      // No larger alpha at that L1 ratio is still within the band.
      const larger = parsimonious.scores.filter(
        (s) => s.l1Ratio === plain.l1Ratio && s.alpha > parsimonious.alpha,
      );
      for (const s of larger) {
        if (metric === 'rmse') expect(s.cvRmse).toBeGreaterThan(plain.cvRmse + (best?.rmseSe ?? 0));
        else
          expect(s.spearman ?? -Infinity).toBeLessThan(
            (plain.spearman ?? 0) - (best?.spearmanSe ?? 0),
          );
      }
    }
  });

  it('runs blocked folds by period with a purge gap', () => {
    const t = tune({ cv: 'blocked', purgeGap: 1, model: { group: 'period' } });
    expect(t.scheme).toBe('blocked');
    expect(t.folds).toBe(5);
    expect(t.purgeGap).toBe(1);
    const noGroup = tune({ cv: 'blocked', purgeGap: 2 });
    expect(noGroup.purgeGap).toBe(0);
    const tooFew = autoTuneElasticNet(table(rows(12, 4)), {
      target: 'y',
      features,
      cv: 'blocked',
      purgeGap: 3,
      model: { group: 'period' },
    });
    expect(tooFew.ok).toBe(false);
    expect(autoTuneElasticNet(table(rows(30, 4)), { target: 'y', features, purgeGap: 4 })).toEqual({
      ok: false,
      error: 'The purge gap must be a whole number from 0 to 3.',
    });
  });

  it('tunes with the model options on: rank scaling, Huber and non-negative weights', () => {
    const t = tune({ model: { scaling: 'rank', huber: true, nonNegative: true } });
    expect(Number.isFinite(t.cvRmse)).toBe(true);
    expect(t.converged).toBe(true);
  });

  it('breaks a tie toward the larger alpha, then the earlier L1 ratio', () => {
    // A target that never varies: every pair predicts it exactly.
    const flat = table(Array.from({ length: 20 }, (_, i) => ({ x: i, y: 5 })));
    const t = autoTuneElasticNet(flat, { target: 'y', features: ['x'] });
    if (!t.ok) throw new Error(t.error);
    expect(t.tune.alpha).toBe(Math.max(...TUNE_ALPHAS));
    expect(t.tune.l1Ratio).toBe(TUNE_L1_RATIOS[0]);
  });

  it('says when Spearman cannot be scored', () => {
    const tiny = table(rows(8, 2));
    const out = autoTuneElasticNet(tiny, {
      target: 'y',
      features,
      cv: 'blocked',
      metric: 'spearman',
    });
    expect(out).toMatchObject({ ok: false });
    if (!out.ok) expect(out.error).toMatch(/^Spearman correlation needs at least 3 held-out rows/);
  });

  it('stays quick with Huber and rank scaling on a big table', () => {
    let a = 77;
    const u = () => {
      a = (a * 1103515245 + 12345) % 2_147_483_648;
      return a / 2_147_483_648;
    };
    const big = Array.from({ length: 2500 }, () => {
      const row: Record<string, number> = {};
      for (let j = 0; j < 19; j++) row[`c${String(j)}`] = u();
      row['y'] = (row['c0'] ?? 0) - (row['c1'] ?? 0) + u();
      return row;
    });
    const names = Array.from({ length: 19 }, (_, j) => `c${String(j)}`);
    const start = performance.now();
    const out = autoTuneElasticNet(table(big), {
      target: 'y',
      features: names,
      model: { scaling: 'rank', huber: true },
    });
    expect(out.ok).toBe(true);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
