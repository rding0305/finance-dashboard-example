/**
 * Regression Explorer math: parse a CSV or JSON table into numeric columns, then fit an Elastic
 * Net by coordinate descent. Pure and generic: nothing here knows about money, accounts or
 * shares, and nothing leaves the browser.
 *
 * The fit minimises, over standardized features z (mean 0, population std 1) and centered y:
 *
 *   (1 / 2n) · ‖y − ȳ − Zw‖²  +  alpha · l1Ratio · ‖w‖₁  +  (alpha · (1 − l1Ratio) / 2) · ‖w‖²
 *
 * (the scikit-learn parameterisation). Because every column of Z has (1/n)·Σz² = 1, one
 * coordinate's update has a closed form: w_j = S(ρ_j, alpha·l1Ratio) / (1 + alpha·(1 − l1Ratio)),
 * where ρ_j = (1/n)·Σ z_ij·(partial residual)_i and S is soft-thresholding. alpha = 0 is ordinary
 * least squares; l1Ratio = 0 is Ridge, 1 is Lasso.
 */

/** Biggest table the explorer takes, so live refitting stays responsive. */
export const MAX_ROWS = 10_000;
export const MAX_COLUMNS = 100;
/**
 * Most numbers (rows × numeric columns) one table may hold. The worst fit (near-collinear
 * features, no penalty) runs all 1000 passes on the main thread: about 1.3 s at 1,000,000 cells,
 * about 0.3 s at this cap.
 */
export const MAX_CELLS = 250_000;

export interface NumericColumn {
  name: string;
  /** One per row; null where the cell was empty or a missing marker (NA, null, …). */
  values: (number | null)[];
  missing: number;
}

export interface Dataset {
  /** The first non-numeric column, used to name rows; null when every column is numeric. */
  labelColumn: string | null;
  /** One per row: the label column's text, or the 1-based row number. */
  labels: string[];
  columns: NumericColumn[];
  /** Columns left out because some value wasn't a number (or every value was missing). */
  ignored: string[];
  /** The left-out columns' cells as text (blank and NA as null), e.g. for a period column. */
  text?: TextColumn[];
  rowCount: number;
}

export interface TextColumn {
  name: string;
  values: (string | null)[];
}

/** A cell as text for a text column; null when blank or a missing marker. */
function textOf(raw: unknown): string | null {
  const t =
    typeof raw === 'string'
      ? raw.trim()
      : typeof raw === 'number' || typeof raw === 'boolean'
        ? String(raw)
        : '';
  return MISSING.has(t.toLowerCase()) ? null : t;
}

export type ParseResult = { ok: true; dataset: Dataset } | { ok: false; error: string };

const MISSING = new Set(['', 'na', 'n/a', 'nan', 'null', 'none', '-', '—']);
/** 1,234.56 or $1,234.56 or -$12: thousands separators only in the right places. */
const GROUPED = /^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$/;

/** A cell as a number, null when missing, or undefined when it's text (not a number). */
export function readNumber(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  if (MISSING.has(text.toLowerCase())) return null;
  let body = text;
  if (GROUPED.test(body)) body = body.replace(/,/g, '');
  body = body.replace(/^(-?)\$/, '$1');
  // Number('') is 0 and Number('0x1f') is 31: only plain decimal or exponent notation counts.
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(body)) return undefined;
  const n = Number(body);
  return Number.isFinite(n) ? n : undefined;
}

const isBlank = (row: readonly string[] | undefined) => row?.length === 1 && row[0] === '';

/**
 * Splits CSV text into rows of cells (RFC 4180 quoting; CRLF or LF). A blank line comes back as
 * [''] (in a one-column file it's a missing value); blank lines at the end are dropped.
 */
export function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === '') {
      // `a, "1,200"`: a space before the opening quote is common in hand-written files.
      quoted = true;
      cell = '';
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') endRow();
    else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      endRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) endRow();
  while (rows.length > 0 && isBlank(rows[rows.length - 1])) rows.pop();
  return rows;
}

/** Unique, non-empty column names: blanks become "Column N", repeats get " (2)", " (3)". */
function uniqueNames(raw: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((r, i) => {
    const base = r.trim() || `Column ${String(i + 1)}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${String(count)})`;
  });
}

/** Builds the dataset from named columns of raw cells (shared by CSV and JSON). */
function build(names: readonly string[], cells: readonly (readonly unknown[])[]): ParseResult {
  const rowCount = cells.length;
  if (rowCount === 0) return { ok: false, error: 'The file has a header but no rows.' };
  if (rowCount > MAX_ROWS) {
    return {
      ok: false,
      error: `The file has ${rowCount.toLocaleString('en-US')} rows; the most this takes is ${MAX_ROWS.toLocaleString('en-US')}.`,
    };
  }
  if (names.length > MAX_COLUMNS) {
    return {
      ok: false,
      error: `The file has ${String(names.length)} columns; the most this takes is ${String(MAX_COLUMNS)}.`,
    };
  }
  const columns: NumericColumn[] = [];
  const ignored: string[] = [];
  const text: TextColumn[] = [];
  let labelIndex = -1;
  names.forEach((name, c) => {
    const values: (number | null)[] = [];
    let numeric = true;
    for (const row of cells) {
      const v = readNumber(row[c]);
      if (v === undefined) {
        numeric = false;
        break;
      }
      values.push(v);
    }
    const missing = values.filter((v) => v === null).length;
    if (numeric && missing < rowCount) columns.push({ name, values, missing });
    else {
      ignored.push(name);
      text.push({ name, values: cells.map((row) => textOf(row[c])) });
      if (!numeric && labelIndex === -1) labelIndex = c;
    }
  });
  if (rowCount * columns.length > MAX_CELLS) {
    return {
      ok: false,
      error: `The file has ${(rowCount * columns.length).toLocaleString('en-US')} numbers (rows × numeric columns); the most this takes is ${MAX_CELLS.toLocaleString('en-US')}, so refitting stays quick. Remove some rows or columns.`,
    };
  }
  if (columns.length === 0) {
    return { ok: false, error: 'No column in the file holds numbers.' };
  }
  const labels = cells.map((row, r) => {
    const raw = labelIndex === -1 ? undefined : row[labelIndex];
    const text =
      typeof raw === 'string'
        ? raw.trim()
        : typeof raw === 'number' || typeof raw === 'boolean'
          ? String(raw)
          : '';
    return text || String(r + 1);
  });
  return {
    ok: true,
    dataset: {
      labelColumn: labelIndex === -1 ? null : (names[labelIndex] ?? null),
      labels,
      columns,
      ignored,
      text,
      rowCount,
    },
  };
}

/** A CSV with a header row. */
export function parseCsv(text: string): ParseResult {
  const rows = splitCsv(text);
  while (rows.length > 0 && isBlank(rows[0])) rows.shift();
  const header = rows[0];
  if (!header) return { ok: false, error: 'The file is empty.' };
  // With several columns a blank line is just spacing; with one, it's a missing value.
  const body = header.length > 1 ? rows.slice(1).filter((r) => !isBlank(r)) : rows.slice(1);
  return build(uniqueNames(header), body);
}

/** A JSON array of flat objects; keys become columns in order of first appearance. */
export function parseJson(text: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "The file isn't valid JSON." };
  }
  if (!Array.isArray(data)) {
    return { ok: false, error: 'The JSON must be an array of objects, one per row.' };
  }
  if (data.length === 0) return { ok: false, error: 'The JSON array is empty.' };
  return datasetFromRecords(data as unknown[]);
}

/**
 * Rows as objects (parsed JSON, or a table built in memory): keys become columns in order of
 * first appearance, and every value goes through the same number reading as a file's cells.
 */
export function datasetFromRecords(data: readonly unknown[]): ParseResult {
  const keys: string[] = [];
  const keySet = new Set<string>();
  const objects: Record<string, unknown>[] = [];
  for (const item of data) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      return { ok: false, error: 'Every row must be an object of column names and values.' };
    }
    const obj = item as Record<string, unknown>;
    objects.push(obj);
    for (const k of Object.keys(obj)) {
      if (!keySet.has(k)) {
        keySet.add(k);
        keys.push(k);
      }
    }
  }
  if (keys.length > MAX_COLUMNS) {
    return {
      ok: false,
      error: `The file has ${String(keys.length)} columns; the most this takes is ${String(MAX_COLUMNS)}.`,
    };
  }
  // Nested objects and booleans aren't numbers: they make their column non-numeric.
  const cells = objects.map((o) =>
    keys.map((k) => {
      const v = Object.hasOwn(o, k) ? o[k] : undefined;
      return typeof v === 'object' && v !== null ? {} : v;
    }),
  );
  if (cells.length === 0) return { ok: false, error: 'There are no rows.' };
  return build(uniqueNames(keys), cells);
}

/** Picks the parser by extension, falling back on the first character. */
export function parseDataset(fileName: string, text: string): ParseResult {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.json')) return parseJson(text);
  if (lower.endsWith('.csv')) return parseCsv(text);
  const first = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trimStart()[0];
  return first === '[' || first === '{' ? parseJson(text) : parseCsv(text);
}

export interface Standardized {
  z: Float64Array;
  mean: number;
  /** Population standard deviation; 0 for a constant column (then every z is 0). */
  sd: number;
}

/** z-scores with the population standard deviation, so (1/n)·Σz² is exactly 1. */
export function standardize(values: ArrayLike<number>): Standardized {
  const n = values.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i] ?? 0;
  const mean = n === 0 ? 0 : sum / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += ((values[i] ?? 0) - mean) ** 2;
  const raw = n === 0 ? 0 : Math.sqrt(ss / n);
  // Floating-point noise on a constant column (e.g. 0.1 repeated) shouldn't count as spread.
  const sd = raw <= 1e-12 * Math.max(1, Math.abs(mean)) ? 0 : raw;
  const z = new Float64Array(n);
  if (sd > 0) for (let i = 0; i < n; i++) z[i] = ((values[i] ?? 0) - mean) / sd;
  return { z, mean, sd };
}

export interface ElasticNetOptions {
  /** Overall penalty strength, ≥ 0. 0 is ordinary least squares. */
  alpha: number;
  /** 0 = Ridge (L2 only), 1 = Lasso (L1 only). */
  l1Ratio: number;
  maxIter?: number;
  /** Stops when no weight moved more than this × Y's standard deviation in a full pass. */
  tol?: number;
}

export interface CoreFit {
  weights: Float64Array;
  iterations: number;
  converged: boolean;
}

/**
 * Coordinate descent on standardized columns (each with (1/n)·Σz² = 1, or all zeros) and a
 * centered target. Columns that are all zero keep weight 0.
 */
export function coordinateDescent(
  columns: readonly Float64Array[],
  yCentered: Float64Array,
  { alpha, l1Ratio, maxIter = 1000, tol = 1e-6 }: ElasticNetOptions,
): CoreFit {
  const n = yCentered.length;
  const p = columns.length;
  const weights = new Float64Array(p);
  const residual = Float64Array.from(yCentered);
  // Weights are in Y's units, so the stopping tolerance is too: scale it by Y's spread, or a
  // target measured in millionths would "converge" after one pass and one in millions never.
  let ss = 0;
  for (const v of yCentered) ss += v * v;
  const ySpread = n > 0 ? Math.sqrt(ss / n) : 0;
  const threshold = tol * (ySpread > 0 ? ySpread : 1);
  const l1 = alpha * l1Ratio;
  const denom = 1 + alpha * (1 - l1Ratio);
  const active = columns.map((col) => col.some((v) => v !== 0));
  let iterations = 0;
  let converged = false;
  while (iterations < maxIter) {
    iterations++;
    let maxDelta = 0;
    for (let j = 0; j < p; j++) {
      const col = columns[j];
      if (!col || !active[j]) continue;
      const old = weights[j] ?? 0;
      let dot = 0;
      for (let i = 0; i < n; i++) dot += (col[i] ?? 0) * (residual[i] ?? 0);
      const rho = dot / n + old;
      const soft = rho > l1 ? rho - l1 : rho < -l1 ? rho + l1 : 0;
      const next = soft / denom;
      const delta = next - old;
      if (delta !== 0) {
        for (let i = 0; i < n; i++) residual[i] = (residual[i] ?? 0) - delta * (col[i] ?? 0);
        weights[j] = next;
      }
      maxDelta = Math.max(maxDelta, Math.abs(delta));
    }
    if (maxDelta < threshold) {
      converged = true;
      break;
    }
  }
  return { weights, iterations, converged };
}

// ---------------------------------------------------------------------------------------------
// Model options: scaling, a period or group column, row weights, robustness, sign limits

/** 'standard' z-scores each feature; 'rank' maps it to ranks in [-1, 1] first (then z-scores). */
export type Scaling = 'standard' | 'rank';

export interface ModelOptions {
  scaling: Scaling;
  /**
   * A column naming each row's period or group (text or numbers). Ranks are taken within it,
   * time decay counts in it, and blocked folds split by it. Rows with it blank are left out.
   */
  group: string | null;
  /** Rank scaling only: a blank feature cell becomes 0 (the median rank) instead of dropping the row. */
  impute: boolean;
  /** Refit once with Huber weights from the first fit's residuals (2-pass IRLS). */
  huber: boolean;
  /**
   * Exponential time decay: a row this many rows (or periods, with a group column) before the
   * newest counts half as much. Later rows are taken as newer. Null: every row counts the same.
   */
  halfLife: number | null;
  /** Keeps every weight at 0 or above. */
  nonNegative: boolean;
}

export const DEFAULT_MODEL: ModelOptions = {
  scaling: 'standard',
  group: null,
  impute: false,
  huber: false,
  halfLife: null,
  nonNegative: false,
};

/** Huber's tuning constant: 95% efficiency when the errors really are normal. */
export const HUBER_K = 1.345;
/** Turns a median absolute deviation into a standard deviation for normal errors. */
export const MAD_SCALE = 1.4826;

export interface RegressionRequest extends ElasticNetOptions {
  target: string;
  features: readonly string[];
  model?: Partial<ModelOptions>;
}

export interface Coefficient {
  feature: string;
  /** Weight on the z-scored feature: change in Y per one standard deviation of the feature. */
  weight: number;
  /** The same weight in the feature's own units (weight / sd); 0 for a constant column. */
  rawWeight: number;
  mean: number;
  sd: number;
  /** True when the feature didn't vary over the rows used, so it can't explain anything. */
  constant: boolean;
}

export interface FittedRow {
  rowLabel: string;
  /** The row's place in the data (0-based), so a table can show what the data says about it. */
  row?: number;
  actual: number;
  fitted: number;
  residual: number;
}

/** A row with every chosen feature but no target: not used to fit, but given a prediction. */
export interface UnlabeledPrediction {
  rowLabel: string;
  row?: number;
  fitted: number;
}

export interface RegressionFit {
  coefficients: Coefficient[];
  /** Intercept on standardized features (the weighted mean of Y when nothing else moves it). */
  intercept: number;
  /** Intercept in the features' own units (rank units under rank scaling). */
  rawIntercept: number;
  /** 1 − SS_res / SS_tot over the rows used, every row counted once; null when Y doesn't vary. */
  r2: number | null;
  /** Root mean squared error over the rows used, every row counted once. */
  rmse: number;
  rows: FittedRow[];
  /**
   * Rows with a blank target but every chosen feature filled in: left out of the fit, then given
   * the fitted model's value (the same weights, intercept and standardization as the fit).
   */
  unlabeledPredictions: UnlabeledPrediction[];
  rowsUsed: number;
  /** Rows left out entirely because a chosen feature (or the group) was blank there. */
  rowsDropped: number;
  /** Blank feature cells in the rows used that were set to 0 (rank scaling with impute). */
  imputed: number;
  /** The Huber pass: the residual scale it used and how many rows it gave less weight. */
  huber: { scale: number; downweighted: number } | null;
  iterations: number;
  converged: boolean;
}

export type RegressionResult = { ok: true; fit: RegressionFit } | { ok: false; error: string };

/** Average ranks (1-based; ties share the mean of their places). */
function averageRanks(values: ArrayLike<number>): Float64Array {
  const n = values.length;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => (values[a] ?? 0) - (values[b] ?? 0),
  );
  const ranks = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    const v = values[order[i] ?? 0] ?? 0;
    while (j + 1 < n && (values[order[j + 1] ?? 0] ?? 0) === v) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k] ?? 0] = rank;
    i = j + 1;
  }
  return ranks;
}

/**
 * Spearman's rank correlation: Pearson's correlation of the average ranks. Null with fewer than
 * 2 pairs or when either side doesn't vary.
 */
export function spearman(a: ArrayLike<number>, b: ArrayLike<number>): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 2) return null;
  const ra = averageRanks(Array.from({ length: n }, (_, i) => a[i] ?? 0));
  const rb = averageRanks(Array.from({ length: n }, (_, i) => b[i] ?? 0));
  const mean = (n + 1) / 2;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = (ra[i] ?? 0) - mean;
    const db = (rb[i] ?? 0) - mean;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
}

/**
 * Each value's rank among the others in its group (or among all, without groups), spread evenly
 * over [-1, 1]: lowest −1, highest 1, the median 0; ties share the average. A group of one is 0.
 * Blank values, and rows whose group is blank, stay blank.
 */
export function rankNormalize(
  values: readonly (number | null)[],
  groups: readonly (string | null)[] | null,
): (number | null)[] {
  const out: (number | null)[] = values.map(() => null);
  const buckets = new Map<string, number[]>();
  values.forEach((v, i) => {
    if (v === null) return;
    const g = groups ? groups[i] : '';
    if (g === null || g === undefined) return;
    const list = buckets.get(g);
    if (list) list.push(i);
    else buckets.set(g, [i]);
  });
  for (const rows of buckets.values()) {
    const ranks = averageRanks(rows.map((i) => values[i] ?? 0));
    const m = rows.length;
    rows.forEach((row, k) => {
      out[row] = m === 1 ? 0 : -1 + (2 * ((ranks[k] ?? 1) - 1)) / (m - 1);
    });
  }
  return out;
}

/** The group column's value for every row as text; null when there's no such column. */
function groupKeys(dataset: Dataset, name: string): (string | null)[] | null {
  const text = dataset.text?.find((t) => t.name === name);
  if (text) return text.values;
  const num = dataset.columns.find((c) => c.name === name);
  return num ? num.values.map((v) => (v === null ? null : String(v))) : null;
}

/**
 * Distinct group values in time order: by number when every one is a number, by date when every
 * one reads as a date ("2024-01", "October 2026"), else in the order they first appear (rows are
 * taken as being in time order, as for row-based decay).
 */
function periodOrder(keys: readonly string[]): string[] {
  const distinct = [...new Set(keys)];
  if (distinct.every((k) => k.trim() !== '' && Number.isFinite(Number(k)))) {
    return distinct.sort((a, b) => Number(a) - Number(b));
  }
  const dates = distinct.map((k) => Date.parse(k));
  if (dates.every((d) => Number.isFinite(d))) {
    return distinct
      .map((k, i) => ({ k, d: dates[i] ?? 0, i }))
      .sort((a, b) => a.d - b.d || a.i - b.i)
      .map((x) => x.k);
  }
  return distinct;
}

/** Rows and columns ready to fit, before a penalty is chosen. */
export interface ModelDesign {
  features: string[];
  model: ModelOptions;
  labels: readonly string[];
  /** Dataset rows the fit learns from, in order. */
  rows: number[];
  unlabeled: number[];
  dropped: number;
  imputed: number;
  /** Per feature, the (scaled-to-rank, when chosen) value of every dataset row; NaN if blank. */
  x: Float64Array[];
  /** The target, one per row used. */
  y: Float64Array;
  /** Time-decay weight per row used (all 1 when off). */
  decay: Float64Array;
  /** Period index per row used (0 = earliest), with a group column; else null. */
  period: Int32Array | null;
  periods: number;
  /** The full fit's Gram matrix, worked out once per design and reused for every penalty. */
  cache?: Gram;
}

export type DesignResult = { ok: true; design: ModelDesign } | { ok: false; error: string };

/**
 * Checks the target, features and options, scales the features (ranks, when chosen), and sorts
 * the rows into used, unlabeled (target blank) and left out (a feature or the group blank).
 */
export function prepareModel(
  dataset: Dataset,
  req: { target: string; features: readonly string[]; model?: Partial<ModelOptions> },
): DesignResult {
  const model: ModelOptions = { ...DEFAULT_MODEL, ...req.model };
  const byName = new Map(dataset.columns.map((c) => [c.name, c]));
  const target = byName.get(req.target);
  if (!target) return { ok: false, error: 'Pick a target column.' };
  const features = [...new Set(req.features)].filter((f) => f !== req.target);
  if (features.length === 0) return { ok: false, error: 'Pick at least one feature column.' };
  const featureCols: NumericColumn[] = [];
  for (const f of features) {
    const col = byName.get(f);
    if (!col) return { ok: false, error: `There's no numeric column called ${f}.` };
    featureCols.push(col);
  }
  if (model.halfLife !== null && !(Number.isFinite(model.halfLife) && model.halfLife > 0)) {
    return { ok: false, error: 'The half-life must be a number above 0.' };
  }
  let keys: (string | null)[] | null = null;
  if (model.group !== null) {
    keys = groupKeys(dataset, model.group);
    if (!keys) return { ok: false, error: `There's no column called ${model.group}.` };
  }

  const n = dataset.rowCount;
  const blankAt = featureCols.map(() => new Uint8Array(n));
  const x = featureCols.map((col, j) => {
    const scaled = model.scaling === 'rank' ? rankNormalize(col.values, keys) : col.values;
    const out = new Float64Array(n);
    for (let r = 0; r < n; r++) {
      const v = scaled[r] ?? null;
      if (v !== null) out[r] = v;
      else if (model.scaling === 'rank' && model.impute && (!keys || (keys[r] ?? null) !== null)) {
        out[r] = 0;
        (blankAt[j] ?? new Uint8Array(0))[r] = 1;
      } else out[r] = Number.NaN;
    }
    return out;
  });

  const rows: number[] = [];
  const unlabeled: number[] = [];
  for (let r = 0; r < n; r++) {
    if (keys && (keys[r] ?? null) === null) continue;
    if (x.some((col) => Number.isNaN(col[r] ?? Number.NaN))) continue;
    if (target.values[r] === null || target.values[r] === undefined) unlabeled.push(r);
    else rows.push(r);
  }
  let imputed = 0;
  for (const mask of blankAt) for (const r of rows) imputed += mask[r] ?? 0;

  let period: Int32Array | null = null;
  let periods = 0;
  if (keys) {
    const order = periodOrder(rows.map((r) => keys[r] ?? ''));
    const index = new Map(order.map((k, i) => [k, i]));
    period = Int32Array.from(rows, (r) => index.get(keys[r] ?? '') ?? 0);
    periods = order.length;
  }
  const decay = new Float64Array(rows.length).fill(1);
  if (model.halfLife !== null) {
    const h = model.halfLife;
    for (let i = 0; i < rows.length; i++) {
      // Rows: distance in the data, so rows left out between still count toward the age.
      const age = period
        ? periods - 1 - (period[i] ?? 0)
        : (rows[rows.length - 1] ?? 0) - (rows[i] ?? 0);
      decay[i] = 0.5 ** (age / h);
    }
  }
  return {
    ok: true,
    design: {
      features,
      model,
      labels: dataset.labels,
      rows,
      unlabeled,
      dropped: n - rows.length - unlabeled.length,
      imputed,
      x,
      y: Float64Array.from(rows, (r) => target.values[r] ?? 0),
      decay,
      period,
      periods,
    },
  };
}

/**
 * Weighted cross-products of [1, z] for one set of rows, where z is each feature standardized
 * with the rows' weighted mean and spread: G = Σ v·x̃·x̃ᵀ / n and c = Σ v·x̃·(y − ȳ) / n, with
 * the weights scaled to average 1. Each standardized feature then has G_jj = 1, as
 * coordinateDescent assumes; the intercept column lets a reweighted pass move the intercept.
 */
interface Gram {
  p: number;
  G: Float64Array;
  c: Float64Array;
  active: boolean[];
  means: Float64Array;
  sds: Float64Array;
  yMean: number;
  ySpread: number;
  /** Standardized columns and centered target for these rows, for residuals. */
  z: Float64Array[];
  yc: Float64Array;
  v: Float64Array;
}

function buildGram(cols: readonly Float64Array[], y: Float64Array, weights: Float64Array): Gram {
  const n = y.length;
  const p = cols.length;
  const P = p + 1;
  let wSum = 0;
  for (const w of weights) wSum += w;
  const v = Float64Array.from(weights, (w) => (wSum > 0 ? (w * n) / wSum : 1));
  let yMean = 0;
  for (let i = 0; i < n; i++) yMean += (v[i] ?? 0) * (y[i] ?? 0);
  yMean /= n;
  const yc = Float64Array.from(y, (val) => val - yMean);
  let yss = 0;
  for (let i = 0; i < n; i++) yss += (v[i] ?? 0) * (yc[i] ?? 0) ** 2;
  const means = new Float64Array(p);
  const sds = new Float64Array(p);
  const z = cols.map((col, j) => {
    let m = 0;
    for (let i = 0; i < n; i++) m += (v[i] ?? 0) * (col[i] ?? 0);
    m /= n;
    let ss = 0;
    for (let i = 0; i < n; i++) ss += (v[i] ?? 0) * ((col[i] ?? 0) - m) ** 2;
    const raw = Math.sqrt(ss / n);
    // Floating-point noise on a constant column shouldn't count as spread (as in standardize).
    const sd = raw <= 1e-12 * Math.max(1, Math.abs(m)) ? 0 : raw;
    means[j] = m;
    sds[j] = sd;
    const out = new Float64Array(n);
    if (sd > 0) for (let i = 0; i < n; i++) out[i] = ((col[i] ?? 0) - m) / sd;
    return out;
  });
  const active = [true, ...Array.from(sds, (sd) => sd > 0)];
  const G = new Float64Array(P * P);
  const c = new Float64Array(P);
  const column = (j: number) => (j === 0 ? null : z[j - 1]);
  for (let a = 0; a < P; a++) {
    if (!active[a]) continue;
    const za = column(a);
    let cy = 0;
    for (let i = 0; i < n; i++) cy += (v[i] ?? 0) * (za ? (za[i] ?? 0) : 1) * (yc[i] ?? 0);
    c[a] = cy / n;
    for (let b = a; b < P; b++) {
      if (!active[b]) continue;
      const zb = column(b);
      let dot = 0;
      for (let i = 0; i < n; i++) {
        dot += (v[i] ?? 0) * (za ? (za[i] ?? 0) : 1) * (zb ? (zb[i] ?? 0) : 1);
      }
      G[a * P + b] = dot / n;
      G[b * P + a] = dot / n;
    }
  }
  return { p, G, c, active, means, sds, yMean, ySpread: Math.sqrt(yss / n), z, yc, v };
}

/**
 * Coordinate descent on a Gram matrix over [intercept, features]: the intercept is never
 * penalized; each feature gets the elastic-net update w_j = S(ρ_j, α·l1) / (G_jj + α·(1 − l1)),
 * clamped at 0 when weights must not be negative. Warm-starts from w (and Gw = G·w), which it
 * updates in place. True when no weight moved more than the threshold in a full pass.
 */
function gramSolve(
  G: Float64Array,
  c: Float64Array,
  active: readonly boolean[],
  w: Float64Array,
  Gw: Float64Array,
  opts: {
    alpha: number;
    l1Ratio: number;
    nonNegative: boolean;
    maxIter: number;
    threshold: number;
  },
): { converged: boolean; iterations: number } {
  const P = c.length;
  const l1 = opts.alpha * opts.l1Ratio;
  const l2 = opts.alpha * (1 - opts.l1Ratio);
  for (let iter = 1; iter <= opts.maxIter; iter++) {
    let maxDelta = 0;
    for (let j = 0; j < P; j++) {
      const gjj = G[j * P + j] ?? 0;
      if (!active[j] || gjj <= 0) continue;
      const old = w[j] ?? 0;
      const rho = (c[j] ?? 0) - (Gw[j] ?? 0) + gjj * old;
      let next: number;
      if (j === 0) next = rho / gjj;
      else {
        const soft = rho > l1 ? rho - l1 : rho < -l1 ? rho + l1 : 0;
        next = soft / (gjj + l2);
        if (opts.nonNegative && next < 0) next = 0;
      }
      const delta = next - old;
      if (delta !== 0) {
        w[j] = next;
        for (let k = 0; k < P; k++) Gw[k] = (Gw[k] ?? 0) + delta * (G[k * P + j] ?? 0);
      }
      maxDelta = Math.max(maxDelta, Math.abs(delta));
    }
    if (maxDelta < opts.threshold) return { converged: true, iterations: iter };
  }
  return { converged: false, iterations: opts.maxIter };
}

function median(values: Float64Array): number {
  const sorted = Float64Array.from(values).sort();
  const n = sorted.length;
  if (n === 0) return 0;
  const mid = Math.floor(n / 2);
  return n % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/**
 * The Huber pass of 2-pass IRLS: residuals e from the first fit, robust scale
 * σ = 1.4826·MAD(e), and row weights min(1, 1.345·σ / |e|) on top of the rows' own. Only the rows
 * that lose weight change G and c, so the update costs p² per such row. Refits once from the
 * first fit. Null when σ is 0 (more than half the rows fit exactly): there's nothing to scale by.
 */
function huberPass(
  g: Gram,
  w: Float64Array,
  opts: {
    alpha: number;
    l1Ratio: number;
    nonNegative: boolean;
    maxIter: number;
    threshold: number;
  },
): {
  w: Float64Array;
  scale: number;
  downweighted: number;
  converged: boolean;
  iterations: number;
} | null {
  const n = g.yc.length;
  const P = g.p + 1;
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let fitted = w[0] ?? 0;
    for (let j = 0; j < g.p; j++) fitted += (w[j + 1] ?? 0) * (g.z[j]?.[i] ?? 0);
    e[i] = (g.yc[i] ?? 0) - fitted;
  }
  const mid = median(e);
  const scale = MAD_SCALE * median(e.map((r) => Math.abs(r - mid)));
  if (!(scale > 0)) return null;
  const G = Float64Array.from(g.G);
  const c = Float64Array.from(g.c);
  const xt = new Float64Array(P);
  let downweighted = 0;
  for (let i = 0; i < n; i++) {
    const abs = Math.abs(e[i] ?? 0);
    const h = abs > 0 ? Math.min(1, (HUBER_K * scale) / abs) : 1;
    if (h >= 1) continue;
    downweighted++;
    const d = ((g.v[i] ?? 0) * (h - 1)) / n;
    xt[0] = 1;
    for (let j = 0; j < g.p; j++) xt[j + 1] = g.z[j]?.[i] ?? 0;
    for (let a = 0; a < P; a++) {
      if (!g.active[a]) continue;
      const da = d * (xt[a] ?? 0);
      c[a] = (c[a] ?? 0) + da * (g.yc[i] ?? 0);
      for (let b = 0; b < P; b++) G[a * P + b] = (G[a * P + b] ?? 0) + da * (xt[b] ?? 0);
    }
  }
  const w2 = Float64Array.from(w);
  const Gw = new Float64Array(P);
  for (let a = 0; a < P; a++) {
    let s = 0;
    for (let b = 0; b < P; b++) s += (G[a * P + b] ?? 0) * (w2[b] ?? 0);
    Gw[a] = s;
  }
  const solved = gramSolve(G, c, g.active, w2, Gw, opts);
  return { w: w2, scale, downweighted, ...solved };
}

/** One fit on a Gram matrix: the elastic net, then the Huber pass when asked for. */
function solveOn(
  g: Gram,
  opts: {
    alpha: number;
    l1Ratio: number;
    nonNegative: boolean;
    huber: boolean;
    maxIter: number;
    tol: number;
  },
  warm?: { w: Float64Array; Gw: Float64Array },
) {
  const P = g.p + 1;
  const w = warm?.w ?? new Float64Array(P);
  const Gw = warm?.Gw ?? new Float64Array(P);
  const solveOpts = {
    alpha: opts.alpha,
    l1Ratio: opts.l1Ratio,
    nonNegative: opts.nonNegative,
    maxIter: opts.maxIter,
    threshold: opts.tol * (g.ySpread > 0 ? g.ySpread : 1),
  };
  const first = gramSolve(g.G, g.c, g.active, w, Gw, solveOpts);
  const second = opts.huber ? huberPass(g, w, solveOpts) : null;
  return {
    w: second ? second.w : w,
    huber: second ? { scale: second.scale, downweighted: second.downweighted } : null,
    converged: first.converged && (second?.converged ?? true),
    iterations: first.iterations + (second?.iterations ?? 0),
  };
}

/** A row's prediction from standardized weights, on the Gram's own scale. */
function predictRow(g: Gram, w: Float64Array, x: readonly Float64Array[], row: number): number {
  let fitted = g.yMean + (w[0] ?? 0);
  for (let j = 0; j < g.p; j++) {
    const sd = g.sds[j] ?? 0;
    if (sd > 0) fitted += (w[j + 1] ?? 0) * (((x[j]?.[row] ?? 0) - (g.means[j] ?? 0)) / sd);
  }
  return fitted;
}

function checkPenalty(o: ElasticNetOptions): string | null {
  const { alpha, l1Ratio, maxIter = 1000, tol = 1e-6 } = o;
  if (!Number.isFinite(alpha) || alpha < 0) return 'Alpha must be a number of 0 or more.';
  if (!Number.isFinite(l1Ratio) || l1Ratio < 0 || l1Ratio > 1) {
    return 'The L1 ratio must be between 0 and 1.';
  }
  if (!Number.isInteger(maxIter) || maxIter < 1) {
    return 'Max iterations must be a whole number of 1 or more.';
  }
  if (!Number.isFinite(tol) || tol <= 0) return 'The tolerance must be more than 0.';
  return null;
}

/** Fits a prepared design at one penalty. Reuses the design's Gram matrix across calls. */
export function fitDesign(design: ModelDesign, opts: ElasticNetOptions): RegressionResult {
  const problem = checkPenalty(opts);
  if (problem) return { ok: false, error: problem };
  const { alpha, l1Ratio, maxIter = 1000, tol = 1e-6 } = opts;
  const n = design.rows.length;
  if (n < 2) {
    return {
      ok: false,
      error:
        'Fewer than 2 rows have the target and every chosen feature filled in, so there is nothing to fit.',
    };
  }
  const g = (design.cache ??= buildGram(
    design.x.map((col) => Float64Array.from(design.rows, (r) => col[r] ?? 0)),
    design.y,
    design.decay,
  ));
  const fit = solveOn(g, {
    alpha,
    l1Ratio,
    nonNegative: design.model.nonNegative,
    huber: design.model.huber,
    maxIter,
    tol,
  });
  const w = fit.w;

  const coefficients: Coefficient[] = design.features.map((feature, j) => {
    const sd = g.sds[j] ?? 0;
    const weight = w[j + 1] ?? 0;
    return {
      feature,
      weight,
      rawWeight: sd > 0 ? weight / sd : 0,
      mean: g.means[j] ?? 0,
      sd,
      constant: sd === 0,
    };
  });
  const intercept = g.yMean + (w[0] ?? 0);
  const rawIntercept = coefficients.reduce((b, c) => b - c.rawWeight * c.mean, intercept);

  let yMean = 0;
  for (const v of design.y) yMean += v;
  yMean /= n;
  let ssRes = 0;
  let ssTot = 0;
  const rows: FittedRow[] = design.rows.map((r, i) => {
    const actual = design.y[i] ?? 0;
    const fitted = predictRow(g, w, design.x, r);
    const residual = actual - fitted;
    ssRes += residual * residual;
    ssTot += (actual - yMean) ** 2;
    return { rowLabel: design.labels[r] ?? String(r + 1), row: r, actual, fitted, residual };
  });
  const unlabeledPredictions: UnlabeledPrediction[] = design.unlabeled.map((r) => ({
    rowLabel: design.labels[r] ?? String(r + 1),
    row: r,
    fitted: predictRow(g, w, design.x, r),
  }));

  return {
    ok: true,
    fit: {
      coefficients,
      intercept,
      rawIntercept,
      r2: ssTot === 0 ? null : 1 - ssRes / ssTot,
      rmse: Math.sqrt(ssRes / n),
      rows,
      unlabeledPredictions,
      rowsUsed: n,
      rowsDropped: design.dropped,
      imputed: design.imputed,
      huber: fit.huber,
      iterations: fit.iterations,
      converged: fit.converged,
    },
  };
}

/**
 * Fits Y on the rows where Y and every chosen feature are filled in. Rows missing only Y get a
 * prediction from that fit; rows missing a feature are left out (unless rank scaling fills them).
 */
export function fitRegression(dataset: Dataset, req: RegressionRequest): RegressionResult {
  const problem = checkPenalty(req);
  if (problem) return { ok: false, error: problem };
  const prepared = prepareModel(dataset, req);
  if (!prepared.ok) return prepared;
  return fitDesign(prepared.design, req);
}

// ---------------------------------------------------------------------------------------------
// Auto-tune: cross-validation over a grid of alpha and L1 ratio

/** The L1 ratios auto-tune tries: Ridge, mostly-Ridge mixes, an even mix, Lasso. */
export const TUNE_L1_RATIOS: readonly number[] = [0, 0.05, 0.15, 0.3, 0.5, 1];

/** The alphas auto-tune tries: 0, then 0.001 to 1,000 at four a decade (2 significant digits). */
export const TUNE_ALPHAS: readonly number[] = [
  0,
  ...Array.from({ length: 25 }, (_, i) => Number((10 ** (-3 + i / 4)).toPrecision(2))),
];

/** Folds for k-fold and blocked cross-validation. */
export const TUNE_FOLDS = 5;

/** Below this many usable rows, random folds become leave-one-out. */
export const LEAVE_ONE_OUT_BELOW = 15;

/** Most periods left out on each side of a blocked test fold. */
export const MAX_PURGE_GAP = 3;

/** 'random': rows shuffled (the same way every time) into folds. 'blocked': contiguous runs. */
export type CvMode = 'random' | 'blocked';
/** Pick the pair with the lowest RMSE, or the highest mean Spearman correlation across folds. */
export type TuneMetric = 'rmse' | 'spearman';

export interface Fold {
  /** Positions in the design's used rows. */
  train: number[];
  test: number[];
}

/** Seeded uniform numbers in [0, 1) (mulberry32), so random folds are the same every time. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The folds for n rows. Random: under 15 rows, leave-one-out; otherwise the rows are shuffled
 * with a fixed seed and dealt into 5 folds. Blocked: 5 contiguous runs of rows in order, or of
 * periods when a group column gives them; with periods, a purge gap of g leaves the g periods on
 * each side of the test run out of training, so neighbours can't leak into it. Folds with fewer
 * than 2 training rows or no test rows are dropped.
 */
export function cvFolds(
  n: number,
  opts: { mode: CvMode; period: Int32Array | null; periods: number; purgeGap: number },
): { folds: Fold[]; scheme: 'k-fold' | 'leave-one-out' | 'blocked' } {
  const all = Array.from({ length: n }, (_, i) => i);
  const keep = (folds: Fold[]) => folds.filter((f) => f.train.length >= 2 && f.test.length > 0);
  if (opts.mode === 'random') {
    if (n < LEAVE_ONE_OUT_BELOW) {
      return {
        scheme: 'leave-one-out',
        folds: keep(all.map((i) => ({ test: [i], train: all.filter((j) => j !== i) }))),
      };
    }
    const rand = seeded(0x5eed);
    const order = [...all];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j] ?? 0, order[i] ?? 0];
    }
    const foldOf = new Int32Array(n);
    order.forEach((row, k) => (foldOf[row] = k % TUNE_FOLDS));
    return {
      scheme: 'k-fold',
      folds: keep(
        Array.from({ length: TUNE_FOLDS }, (_, f) => ({
          test: all.filter((i) => foldOf[i] === f),
          train: all.filter((i) => foldOf[i] !== f),
        })),
      ),
    };
  }
  const units = opts.period ? opts.periods : n;
  const unitOf = (i: number) => (opts.period ? (opts.period[i] ?? 0) : i);
  const k = Math.min(TUNE_FOLDS, units);
  const gap = opts.period ? opts.purgeGap : 0;
  const folds: Fold[] = [];
  for (let b = 0; b < k; b++) {
    const lo = Math.floor((b * units) / k);
    const hi = Math.floor(((b + 1) * units) / k);
    const test: number[] = [];
    const train: number[] = [];
    for (const i of all) {
      const u = unitOf(i);
      if (u >= lo && u < hi) test.push(i);
      else if (u < lo - gap || u >= hi + gap) train.push(i);
    }
    folds.push({ test, train });
  }
  return { scheme: 'blocked', folds: keep(folds) };
}

export interface TuneScore {
  alpha: number;
  l1Ratio: number;
  /** Root mean squared error over every held-out row, each predicted by a fit that didn't see it. */
  cvRmse: number;
  /** Standard error of the folds' RMSEs; null with fewer than 2 folds. */
  rmseSe: number | null;
  /**
   * Mean Spearman correlation of predicted and actual over the folds' held-out rows (pooled over
   * every row for leave-one-out). Null when a fold has under 3 rows or a side doesn't vary.
   */
  spearman: number | null;
  spearmanSe: number | null;
  /** Rank ICIR: mean Spearman over its standard deviation across folds; null when undefined. */
  icir: number | null;
}

export interface TuneResult extends TuneScore {
  scheme: 'k-fold' | 'leave-one-out' | 'blocked';
  folds: number;
  purgeGap: number;
  rowsUsed: number;
  metric: TuneMetric;
  /** The 1-SE rule was asked for. */
  oneSe: boolean;
  /** The pair with the best score, before the 1-SE rule moved to a larger alpha. */
  best: { alpha: number; l1Ratio: number };
  /** Every pair tried, in the order tried. */
  scores: TuneScore[];
  /** False when any fit in the search stopped at the pass limit before settling. */
  converged: boolean;
}

export type TuneOutcome = { ok: true; tune: TuneResult } | { ok: false; error: string };

export interface TuneRequest {
  target: string;
  features: readonly string[];
  model?: Partial<ModelOptions>;
  l1Ratios?: readonly number[];
  alphas?: readonly number[];
  cv?: CvMode;
  purgeGap?: number;
  metric?: TuneMetric;
  oneSe?: boolean;
  maxIter?: number;
  tol?: number;
}

const sampleSd = (xs: readonly number[]) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};

/**
 * Picks alpha and the L1 ratio by cross-validation. Every pair in the grid is fitted on each
 * fold's training rows (standardized, ranked and weighted from those rows alone, Huber pass and
 * sign limit included) and scored on its held-out rows. The best pair has the lowest pooled RMSE,
 * or the highest mean Spearman correlation; a tie goes to the larger alpha, then the earlier L1
 * ratio. With the 1-SE rule, the largest alpha at the best pair's L1 ratio whose score is within
 * one standard error of the best is chosen instead.
 */
export function autoTuneElasticNet(dataset: Dataset, req: TuneRequest): TuneOutcome {
  const {
    l1Ratios = TUNE_L1_RATIOS,
    alphas = TUNE_ALPHAS,
    cv = 'random',
    purgeGap = 0,
    metric = 'rmse',
    oneSe = false,
    maxIter = 1000,
    tol = 1e-6,
  } = req;
  if (l1Ratios.length === 0 || l1Ratios.some((r) => !Number.isFinite(r) || r < 0 || r > 1)) {
    return { ok: false, error: 'Every L1 ratio to try must be between 0 and 1.' };
  }
  if (alphas.length === 0 || alphas.some((a) => !Number.isFinite(a) || a < 0)) {
    return { ok: false, error: 'Every alpha to try must be a number of 0 or more.' };
  }
  if (!Number.isInteger(maxIter) || maxIter < 1) {
    return { ok: false, error: 'Max iterations must be a whole number of 1 or more.' };
  }
  if (!Number.isFinite(tol) || tol <= 0) {
    return { ok: false, error: 'The tolerance must be more than 0.' };
  }
  if (!Number.isInteger(purgeGap) || purgeGap < 0 || purgeGap > MAX_PURGE_GAP) {
    return {
      ok: false,
      error: `The purge gap must be a whole number from 0 to ${String(MAX_PURGE_GAP)}.`,
    };
  }
  const prepared = prepareModel(dataset, req);
  if (!prepared.ok) return prepared;
  const design = prepared.design;
  const n = design.rows.length;
  if (n < 3) {
    return {
      ok: false,
      error: 'Auto-tune needs at least 3 rows with the target and every chosen feature filled in.',
    };
  }
  const { folds, scheme } = cvFolds(n, {
    mode: cv,
    period: design.period,
    periods: design.periods,
    purgeGap,
  });
  if (folds.length < 2) {
    return {
      ok: false,
      error:
        'This split leaves fewer than 2 folds with rows to train on and test, so there is nothing to compare. Try random folds or a smaller purge gap.',
    };
  }

  const p = design.features.length;
  const P = p + 1;
  const order = alphas.map((a, i) => ({ a, i })).sort((x, y) => y.a - x.a || x.i - y.i);
  const k = folds.length;
  const A = alphas.length;
  // Per pair (l1, alpha) and fold: squared error, held-out rows, Spearman.
  const sse = l1Ratios.map(() => Array.from({ length: A }, () => new Float64Array(k)));
  const rho = l1Ratios.map(() =>
    Array.from({ length: A }, () => new Float64Array(k).fill(Number.NaN)),
  );
  const pooled =
    scheme === 'leave-one-out'
      ? l1Ratios.map(() => Array.from({ length: A }, () => new Float64Array(n)))
      : null;
  const testRows = folds.map((f) => f.test.length);
  let converged = true;

  folds.forEach((fold, f) => {
    const g = buildGram(
      design.x.map((col) => Float64Array.from(fold.train, (i) => col[design.rows[i] ?? 0] ?? 0)),
      Float64Array.from(fold.train, (i) => design.y[i] ?? 0),
      Float64Array.from(fold.train, (i) => design.decay[i] ?? 1),
    );
    const actual = Float64Array.from(fold.test, (i) => design.y[i] ?? 0);
    const predicted = new Float64Array(fold.test.length);
    l1Ratios.forEach((l1Ratio, li) => {
      const warm = { w: new Float64Array(P), Gw: new Float64Array(P) };
      for (const { a, i: ai } of order) {
        const fit = solveOn(
          g,
          {
            alpha: a,
            l1Ratio,
            nonNegative: design.model.nonNegative,
            huber: design.model.huber,
            maxIter,
            tol,
          },
          warm,
        );
        if (!fit.converged) converged = false;
        let e = 0;
        fold.test.forEach((i, t) => {
          const yhat = predictRow(g, fit.w, design.x, design.rows[i] ?? 0);
          predicted[t] = yhat;
          e += ((actual[t] ?? 0) - yhat) ** 2;
          if (pooled) (pooled[li]?.[ai] ?? new Float64Array(0))[i] = yhat;
        });
        (sse[li]?.[ai] ?? new Float64Array(0))[f] = e;
        if (fold.test.length >= 3) {
          (rho[li]?.[ai] ?? new Float64Array(0))[f] = spearman(predicted, actual) ?? Number.NaN;
        }
      }
    });
  });

  const scores: TuneScore[] = [];
  l1Ratios.forEach((l1Ratio, li) => {
    for (const { a, i: ai } of order) {
      const errs = sse[li]?.[ai] ?? new Float64Array(0);
      let total = 0;
      let rows = 0;
      const foldRmse: number[] = [];
      errs.forEach((e, f) => {
        total += e;
        rows += testRows[f] ?? 0;
        foldRmse.push(Math.sqrt(e / (testRows[f] ?? 1)));
      });
      const rhos = Array.from(rho[li]?.[ai] ?? []);
      let sp: number | null = null;
      let spSe: number | null = null;
      let icir: number | null = null;
      if (pooled) {
        sp = spearman(pooled[li]?.[ai] ?? new Float64Array(0), design.y);
      } else if (rhos.every((r) => !Number.isNaN(r))) {
        sp = rhos.reduce((s, r) => s + r, 0) / rhos.length;
        const sd = sampleSd(rhos);
        spSe = sd / Math.sqrt(rhos.length);
        icir = sd > 0 ? sp / sd : null;
      }
      scores.push({
        alpha: a,
        l1Ratio,
        cvRmse: Math.sqrt(total / rows),
        rmseSe: k >= 2 ? sampleSd(foldRmse) / Math.sqrt(k) : null,
        spearman: sp,
        spearmanSe: spSe,
        icir,
      });
    }
  });

  const value = (s: TuneScore) => (metric === 'rmse' ? -s.cvRmse : s.spearman);
  let best: TuneScore | null = null;
  for (const s of scores) {
    const v = value(s);
    if (v === null) continue;
    if (!best) {
      best = s;
      continue;
    }
    const b = value(best) ?? -Infinity;
    const eps = 1e-12 * Math.max(1, Math.abs(b));
    // Higher wins; within rounding noise, the larger alpha (simpler model) wins.
    if (v > b + eps || (Math.abs(v - b) <= eps && s.alpha > best.alpha)) best = s;
  }
  if (!best) {
    return {
      ok: false,
      error:
        'Spearman correlation needs at least 3 held-out rows in every fold and predictions that vary. Tune by lowest RMSE instead, or use more rows.',
    };
  }
  let chosen: TuneScore = best;
  const se = metric === 'rmse' ? best.rmseSe : best.spearmanSe;
  if (oneSe && se !== null) {
    const floor = (value(best) ?? 0) - se;
    for (const s of scores) {
      const v = value(s);
      if (s.l1Ratio === best.l1Ratio && v !== null && v >= floor && s.alpha > chosen.alpha) {
        chosen = s;
      }
    }
  }
  return {
    ok: true,
    tune: {
      ...chosen,
      scheme,
      folds: k,
      purgeGap: scheme === 'blocked' && design.period ? purgeGap : 0,
      rowsUsed: n,
      metric,
      oneSe,
      best: { alpha: best.alpha, l1Ratio: best.l1Ratio },
      scores,
      converged,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Calculated columns: new numeric columns made from others by a fixed set of operations

/** Ratio is A ÷ B, difference A − B, log the natural log of A. Nothing else: no expressions. */
export const DERIVED_OPS = ['ratio', 'difference', 'log'] as const;
export type DerivedOp = (typeof DERIVED_OPS)[number];

/** Most calculated columns one table can have. */
export const MAX_DERIVED = 20;
/** Longest name a calculated column can have. */
export const MAX_DERIVED_LABEL = 100;

export interface DerivedSpec {
  op: DerivedOp;
  /** Column A, by name: a column of the data or an earlier calculated column. */
  a: string;
  /** Column B for a ratio or difference; null for a log. */
  b: string | null;
  /** The new column's name. */
  label: string;
}

/** The name a calculated column gets unless it's given another: "A / B", "A - B", "ln(A)". */
export function derivedLabel(op: DerivedOp, a: string, b: string | null): string {
  if (op === 'log') return `ln(${a})`;
  return `${a} ${op === 'ratio' ? '/' : '-'} ${b ?? ''}`;
}

/** One cell of a calculated column: null where an input is blank or the result isn't a number. */
function derivedValue(op: DerivedOp, a: number | null, b: number | null): number | null {
  if (a === null) return null;
  let v: number;
  if (op === 'log') {
    if (a <= 0) return null;
    v = Math.log(a);
  } else {
    if (b === null) return null;
    if (op === 'ratio' && b === 0) return null;
    v = op === 'ratio' ? a / b : a - b;
  }
  return Number.isFinite(v) ? v : null;
}

export interface DerivedOutcome {
  /** The table with every calculated column that could be made, after the data's own. */
  dataset: Dataset;
  /** The ones that couldn't be made, in order, and why. */
  skipped: { label: string; error: string }[];
}

/**
 * Adds calculated columns in order, each one able to use the ones before it. A column that can't
 * be made (a missing input, a name that's taken, blank in every row, past a limit) is skipped and
 * reported; the rest still go in. The data's own columns, labels and rows are never changed.
 */
export function applyDerived(dataset: Dataset, specs: readonly DerivedSpec[]): DerivedOutcome {
  if (specs.length === 0) return { dataset, skipped: [] };
  const columns = [...dataset.columns];
  const byName = new Map(columns.map((c) => [c.name, c]));
  const taken = new Set([...byName.keys(), ...dataset.ignored]);
  const skipped: DerivedOutcome['skipped'] = [];

  /** The new column, or why it can't be made. */
  function make(spec: DerivedSpec, label: string, index: number): NumericColumn | string {
    if (index >= MAX_DERIVED) {
      return `A table takes at most ${String(MAX_DERIVED)} calculated columns.`;
    }
    if (!label) return 'Give the calculated column a name.';
    if (label.length > MAX_DERIVED_LABEL) {
      return `Keep the name to ${String(MAX_DERIVED_LABEL)} characters.`;
    }
    if (taken.has(label)) return `There's already a column called ${label}.`;
    const a = byName.get(spec.a);
    if (!a) return `There's no numeric column called ${spec.a}.`;
    let b: NumericColumn | undefined;
    if (spec.op !== 'log') {
      b = spec.b === null ? undefined : byName.get(spec.b);
      if (!b) return `There's no numeric column called ${spec.b ?? '(none picked)'}.`;
    }
    if (columns.length >= MAX_COLUMNS) {
      return `The table already has ${String(MAX_COLUMNS)} numeric columns, the most it takes.`;
    }
    if (dataset.rowCount * (columns.length + 1) > MAX_CELLS) {
      return `Another column would take the table past ${MAX_CELLS.toLocaleString('en-US')} numbers.`;
    }
    const values = a.values.map((v, r) => derivedValue(spec.op, v, b?.values[r] ?? null));
    const missing = values.filter((v) => v === null).length;
    if (missing === dataset.rowCount) return `${label} would be blank in every row.`;
    return { name: label, values, missing };
  }

  specs.forEach((spec, i) => {
    const label = spec.label.trim();
    const made = make(spec, label, i);
    if (typeof made === 'string') {
      skipped.push({ label: label || derivedLabel(spec.op, spec.a, spec.b), error: made });
      return;
    }
    columns.push(made);
    byName.set(label, made);
    taken.add(label);
  });
  return { dataset: { ...dataset, columns }, skipped };
}
