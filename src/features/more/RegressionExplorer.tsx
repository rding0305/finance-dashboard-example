/**
 * More > Regression Explorer: fit a regularized linear regression (Elastic Net) to any numeric
 * CSV or JSON table, or to a table built from data the app already has loaded (monthly spending
 * by category, or the watchlist table). Files are read in this browser and never uploaded or
 * saved; changing the target, features, alpha or L1 ratio refits at once. Rows with a blank
 * target are predicted from the fit. Auto-tune picks alpha and the L1 ratio by cross-validation;
 * a setup (data name, columns, penalty) can be saved on this device, never the data. Calculated
 * columns (ratio, difference, log; picked from lists, never typed as code) join the table's own.
 * Saved snapshots keep past runs (scores, weights, rows) on this device to compare later.
 * Advanced settings (rank scaling within a period column, filling blanks, a Huber pass, time
 * decay, non-negative weights; and how auto-tune splits and scores) sit in a closed panel.
 * Badge rules label rows in the row table (top or bottom N%, or a cutoff, on fitted or residual);
 * a snapshot keeps them, and can be compared with the one before it.
 * Once data is loaded the order is Data, Saved setups, Fit (what's being predicted, the scores,
 * the two penalty settings and auto-tune, then the plot and weights), Model (columns and
 * advanced settings) and Rows.
 * Generic on purpose: no column is special to it, but for two things kept in
 * regressionStarter.ts: a starter setup offered when the data is the historical panel, and a
 * note when the target is a past return.
 */
import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from 'react';
import { useScopedData, useView } from '../../app/viewContext';
import { Button, Page, Problem, Section } from '../../app/ui';
import { monthlySpendingTable, watchlistTable } from '../../lib/appTables';
import { categoryIndex } from '../../lib/categories';
import { factorScores } from '../../lib/factorScore';
import { readFactorSettings } from '../shares/factorSettings';
import { readHolds } from '../shares/holds';
import { sharesLeft } from '../../lib/shares';
import { addMonths, monthOf, todayIn } from '../../lib/dates';
import { viewName } from '../../lib/people';
import { monthsBetween } from '../../lib/periods';
import {
  applyDerived,
  autoTuneElasticNet,
  datasetFromRecords,
  derivedLabel,
  fitDesign,
  MAX_PURGE_GAP,
  prepareModel,
  LEAVE_ONE_OUT_BELOW,
  MAX_DERIVED_LABEL,
  parseDataset,
  type Coefficient,
  type Dataset,
  type DerivedOp,
  type DerivedSpec,
  type FittedRow,
  type TuneOutcome,
  type TuneResult,
  type CvMode,
  type Scaling,
  type TuneMetric,
  type UnlabeledPrediction,
} from '../../lib/regression';
import { ALPHA_TOP, alphaAt, alphaPosition, formatNumber, parseDecimal } from './regressionFormat';
import {
  hasPreset,
  makePreset,
  MAX_PRESET_NAME,
  readPresets,
  withoutPreset,
  withPreset,
  writePresets,
  type Preset,
} from './regressionPresets';
import {
  changedCount,
  DEFAULT_ADVANCED,
  modelOptions,
  modelText,
  sameAdvanced,
  type Advanced,
} from './regressionAdvanced';
import { PANEL_HELD_OUT, PANEL_TARGET, panelStarter, pastTargetNote } from './regressionStarter';
import {
  DEFAULT_ROW_SORT,
  filterOptions,
  filterRows,
  firstDirectionDesc,
  orderRows,
  type RowFilter,
  type RowSort,
  type RowSortKey,
  type TableRow,
} from './regressionRows';
import {
  badgeRuleProblem,
  badgesFor,
  fittedRanks,
  MAX_BADGE_LABEL,
  MAX_BADGE_RULES,
  ruleText,
  type Badge,
  type BadgeRule,
} from './regressionBadges';
import {
  compareSnapshots,
  makeSnapshot,
  MAX_SNAPSHOT_LABEL,
  MAX_SNAPSHOTS,
  readSnapshots,
  snapshotRows,
  withoutSnapshot,
  withSnapshot,
  writeSnapshots,
  type Snapshot,
} from './regressionSnapshots';

/** Biggest file read; the row and column limits in regression.ts apply after parsing. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const field = 'min-h-11 rounded-lg border border-ink-2 bg-surface px-3 text-ink';

interface Loaded {
  /** The file's name, or which app table it is. */
  source: string;
  from: 'file' | 'app';
  /** The app table's id, when it's one. */
  table?: string;
  /** The person view an app table was built for, so a stale one is rebuilt. */
  builtFor?: string;
  /** Columns left unticked as features at first (a flag to look at, not to fit on). */
  untick?: string[];
  /** Short tags per data row, shown beside its name in the row tables (e.g. Held). */
  rowTags?: string[][];
  dataset: Dataset;
}

/** A line of feedback: done (green) or a problem. */
interface Status {
  problem: boolean;
  text: string;
}

/** A unique id; crypto.randomUUID only exists in secure contexts and newer browsers. */
function newId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Everything auto-tune ran with, so a result is shown only while it still applies. */
const tuneKeyOf = (a: Advanced) => JSON.stringify({ ...a, halfLife: String(a.halfLife) });

export function RegressionExplorer() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  const [features, setFeatures] = useState<readonly string[]>([]);
  const [alphaText, setAlphaText] = useState('0.1');
  const [l1Text, setL1Text] = useState('0.5');
  const tables = useAppTables();
  const [presets, setPresets] = useState<Preset[]>(() => readPresets());
  const [presetStatus, setPresetStatus] = useState<Status | null>(null);
  const [tuning, setTuning] = useState(false);
  /** The last auto-tune and what it ran on; shown only while all of that still matches. */
  const [tuned, setTuned] = useState<{
    dataset: Dataset;
    target: string;
    features: readonly string[];
    key: string;
    outcome: TuneOutcome;
  } | null>(null);
  /** Advanced settings; the half-life is edited as text and read from it. */
  const [advanced, setAdvanced] = useState<Advanced>(DEFAULT_ADVANCED);
  const [halfLifeText, setHalfLifeText] = useState('');
  const halfLife = halfLifeText.trim() === '' ? null : parseDecimal(halfLifeText);
  const settings = useMemo(() => ({ ...advanced, halfLife }), [advanced, halfLife]);
  const model = useMemo(() => modelOptions(settings), [settings]);
  const tuneKey = tuneKeyOf(settings);
  const [snapshots, setSnapshots] = useState<Snapshot[]>(() => readSnapshots());
  const [snapshotStatus, setSnapshotStatus] = useState<Status | null>(null);
  /** The saved setup last loaded or saved for this data: a snapshot's name starts with it. */
  const [activePreset, setActivePreset] = useState<Preset | null>(null);
  /** The calculated-column control's last message; cleared when other data or a setup loads. */
  const [calcStatus, setCalcStatus] = useState<Status | null>(null);
  /** Badge rules for the row table; kept when other data loads (they name no column). */
  const [badgeRules, setBadgeRules] = useState<BadgeRule[]>([]);
  /** Calculated columns, in order; cleared when other data is loaded. */
  const [derived, setDerived] = useState<readonly DerivedSpec[]>([]);
  // The table the model sees: the loaded data plus the calculated columns that could be made.
  const applied = useMemo(
    () => (loaded ? applyDerived(loaded.dataset, derived) : null),
    [loaded, derived],
  );
  const dataset = applied?.dataset ?? null;
  const ids = useId();
  // Only the latest pick counts: a slow read of an earlier file mustn't replace a later one.
  const pick = useRef(0);

  async function choose(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // so choosing the same file again reloads it
    if (!file) return;
    const thisPick = ++pick.current;
    if (file.size > MAX_FILE_BYTES) {
      setFileError('That file is over 10 MB. Choose a smaller one.');
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      if (thisPick === pick.current) {
        setFileError("That file couldn't be read. Try choosing it again.");
      }
      return;
    }
    if (thisPick !== pick.current) return;
    const parsed = parseDataset(file.name, text);
    if (!parsed.ok) {
      setFileError(parsed.error);
      return;
    }
    show({ source: file.name, from: 'file', dataset: parsed.dataset });
  }

  /** Show a new table: the last numeric column is the starting target, the rest its features. */
  function show(next: Loaded) {
    ++pick.current; // a file still being read no longer counts
    const names = next.dataset.columns.map((c) => c.name);
    const y = names[names.length - 1] ?? '';
    setFileError(null);
    setPresetStatus(null);
    setSnapshotStatus(null);
    setActivePreset(null);
    setCalcStatus(null);
    setDerived([]);
    // Another table's columns: its period column may not exist here.
    setAdvanced((a) => (a.group === null ? a : { ...a, group: null }));
    setLoaded(next);
    setTarget(y);
    setFeatures(names.filter((n) => n !== y && !(next.untick ?? []).includes(n)));
  }

  /** Runs the cross-validated search and sets alpha and the L1 ratio to the best pair. */
  function runTune(on: {
    dataset: Dataset;
    target: string;
    features: readonly string[];
    settings: Advanced;
  }) {
    if (tuning) return;
    const snapshot = {
      dataset: on.dataset,
      target: on.target,
      features: on.features,
      key: tuneKeyOf(on.settings),
    };
    const options = {
      model: modelOptions(on.settings),
      cv: on.settings.cv,
      purgeGap: on.settings.purgeGap,
      metric: on.settings.metric,
      oneSe: on.settings.oneSe,
    };
    setTuning(true);
    // A beat for "Auto-tuning…" to show before the search takes the main thread.
    window.setTimeout(() => {
      const outcome = autoTuneElasticNet(snapshot.dataset, {
        target: snapshot.target,
        features: snapshot.features,
        ...options,
      });
      setTuning(false);
      setTuned({ ...snapshot, outcome });
      if (outcome.ok) {
        setAlphaText(String(outcome.tune.alpha));
        setL1Text(String(outcome.tune.l1Ratio));
      }
    }, 0);
  }

  function autoTune() {
    if (dataset) runTune({ dataset, target, features, settings });
  }

  // Offered only when the data is the historical panel (regressionStarter.ts).
  const starter = dataset ? panelStarter(dataset) : null;
  const starterInUse =
    starter !== null &&
    target === starter.target &&
    sameList(features, starter.features) &&
    sameAdvanced(settings, starter.advanced);

  /** Sets the panel's starter setup, then auto-tunes it. */
  function applyStarter() {
    if (!dataset || !starter || tuning) return;
    setTarget(starter.target);
    setFeatures(starter.features);
    setAdvanced(starter.advanced);
    setHalfLifeText('');
    setAlphaText(String(starter.alpha));
    setL1Text(String(starter.l1Ratio));
    setActivePreset(null);
    setPresetStatus(null);
    runTune({
      dataset,
      target: starter.target,
      features: starter.features,
      settings: starter.advanced,
    });
  }

  function savePreset(name: string): boolean {
    if (!loaded) return false;
    const source: Preset['source'] =
      loaded.from === 'app' && loaded.table
        ? { from: 'app', table: loaded.table }
        : { from: 'file', name: loaded.source };
    const made = makePreset({
      name,
      source,
      target,
      features,
      derived,
      alpha,
      l1Ratio,
      advanced: settings,
      badges: badgeRules,
      now: new Date(),
    });
    if (!made.ok) {
      setPresetStatus({ problem: true, text: made.error });
      return false;
    }
    const replaced = hasPreset(presets, made.preset.name);
    const next = withPreset(presets, made.preset);
    if (!writePresets(next)) {
      setPresetStatus({
        problem: true,
        text: "This browser wouldn't save it: its storage is blocked or full.",
      });
      return false;
    }
    setPresets(next);
    setActivePreset(made.preset);
    setPresetStatus({
      problem: false,
      text: `${replaced ? 'Replaced' : 'Saved'} "${made.preset.name}".`,
    });
    return true;
  }

  function deletePreset(preset: Preset) {
    const next = withoutPreset(presets, preset.name);
    if (!writePresets(next)) {
      setPresetStatus({
        problem: true,
        text: "This browser wouldn't change its saved setups: its storage is blocked.",
      });
      return;
    }
    setPresets(next);
    if (activePreset && hasPreset([activePreset], preset.name)) setActivePreset(null);
    setPresetStatus({ problem: false, text: `Deleted "${preset.name}".` });
  }

  /**
   * Puts a saved setup back: rebuilds its app table if that's not what's showing, or applies it
   * to the file already chosen. Features no longer in the data are left out, and said so.
   */
  function loadPreset(preset: Preset) {
    let base = loaded?.dataset ?? null;
    if (preset.source.from === 'app') {
      const current =
        loaded?.from === 'app' &&
        loaded.table === preset.source.table &&
        loaded.builtFor === tables.view;
      if (!current) {
        const built = tables.build(preset.source.table);
        if (!built.ok) {
          setPresetStatus({ problem: true, text: built.error });
          return;
        }
        show(built.loaded);
        base = built.loaded.dataset;
      }
    }
    if (!base) {
      setPresetStatus({
        problem: true,
        text: `Choose ${presetSourceText(preset.source)} first, then load "${preset.name}".`,
      });
      return;
    }
    // The setup's calculated columns go back on first, so its target and features can use them.
    const remade = applyDerived(base, preset.derived);
    const names = remade.dataset.columns.map((c) => c.name);
    const notMade = remade.skipped.length
      ? ` Calculated columns not made: ${remade.skipped.map((k) => `${k.label} (${k.error})`).join('; ')}`
      : '';
    if (!names.includes(preset.target)) {
      setPresetStatus({
        problem: true,
        text:
          preset.source.from === 'app'
            ? `${presetSourceText(preset.source)} has no ${preset.target} column now, so "${preset.name}" can't be loaded.${notMade}`
            : `This data has no ${preset.target} column. Choose ${preset.source.name}, then load "${preset.name}" again.`,
      });
      return;
    }
    setDerived(preset.derived);
    const missing = preset.features.filter((f) => !names.includes(f));
    setTarget(preset.target);
    setFeatures(names.filter((n) => n !== preset.target && preset.features.includes(n)));
    setAlphaText(String(preset.alpha));
    setL1Text(String(preset.l1Ratio));
    const groupHere =
      preset.advanced.group === null ||
      names.includes(preset.advanced.group) ||
      (base.text ?? []).some((t) => t.name === preset.advanced.group);
    setAdvanced(groupHere ? preset.advanced : { ...preset.advanced, group: null });
    setHalfLifeText(preset.advanced.halfLife === null ? '' : String(preset.advanced.halfLife));
    setBadgeRules(preset.badges.map((b) => ({ ...b })));
    setActivePreset(preset);
    setCalcStatus(null);
    setPresetStatus({
      problem: false,
      text: `Loaded "${preset.name}".${missing.length > 0 ? ` Not in this data, so left out: ${missing.join(', ')}.` : ''}${
        groupHere
          ? ''
          : ` There's no ${preset.advanced.group ?? ''} column here, so no period column is used.`
      }${notMade}`,
    });
  }

  const alpha = parseDecimal(alphaText);
  const l1Ratio = parseDecimal(l1Text);
  // Dragging a slider stays smooth on big files: the fit catches up instead of blocking input.
  const deferredAlpha = useDeferredValue(alpha);
  const deferredL1 = useDeferredValue(l1Ratio);
  // Scaling, row choice and weights depend on the data and settings, not the penalty: worked out
  // once (with the Gram matrix) and reused while alpha and the L1 ratio move.
  const design = useMemo(
    () => (dataset ? prepareModel(dataset, { target, features, model }) : null),
    [dataset, target, features, model],
  );
  const result = useMemo(
    () =>
      design === null
        ? null
        : design.ok
          ? fitDesign(design.design, { alpha: deferredAlpha, l1Ratio: deferredL1 })
          : design,
    [design, deferredAlpha, deferredL1],
  );

  const columns = dataset?.columns.map((c) => c.name) ?? [];
  const targetNote = pastTargetNote(target, features);
  const rowBadges = useMemo(
    () => (result?.ok ? badgesFor(result.fit.rows, badgeRules) : []),
    [result, badgeRules],
  );

  /** Adds a calculated column; null when it went in, else why it couldn't. */
  function addDerived(spec: DerivedSpec): string | null {
    if (!loaded) return 'Load data first.';
    const next = [...derived, spec];
    const out = applyDerived(loaded.dataset, next);
    if (out.skipped.length > (applied?.skipped.length ?? 0)) {
      return out.skipped[out.skipped.length - 1]?.error ?? "That column couldn't be made.";
    }
    setDerived(next);
    return null;
  }

  /**
   * Removes the calculated column at this place in the list, and any made from it. Only columns
   * that were actually made leave the target and features: one that couldn't be made (say, its
   * name is one of the data's own columns) takes nothing else with it.
   */
  function removeDerived(index: number) {
    const own = new Set(loaded?.dataset.columns.map((c) => c.name) ?? []);
    const made = new Set((dataset?.columns ?? []).map((c) => c.name).filter((n) => !own.has(n)));
    const gone = new Set<string>();
    const kept = derived.filter((d, i) => {
      const drop = i === index || gone.has(d.a) || (d.b !== null && gone.has(d.b));
      if (drop && made.has(d.label)) gone.add(d.label);
      return !drop;
    });
    setDerived(kept);
    if (gone.has(target)) {
      const next = [...own].pop() ?? '';
      setTarget(next);
      setFeatures(features.filter((f) => !gone.has(f) && f !== next));
    } else {
      setFeatures(features.filter((f) => !gone.has(f)));
    }
  }

  const tunedHere =
    tuned?.dataset === dataset &&
    tuned.target === target &&
    sameList(tuned.features, features) &&
    tuned.key === tuneKey
      ? tuned.outcome
      : null;
  // The cross-validated error belongs to one pair: shown only while that pair is the one set.
  const cv =
    tunedHere?.ok && tunedHere.tune.alpha === deferredAlpha && tunedHere.tune.l1Ratio === deferredL1
      ? tunedHere.tune
      : null;
  const cvSpearman = cv?.spearman ?? null;
  const tuneStatus: Status | null = !tunedHere
    ? null
    : !tunedHere.ok
      ? { problem: true, text: tunedHere.error }
      : { problem: false, text: tuneText(tunedHere.tune) };

  // The setup in use only while the settings on screen are still that setup's.
  const presetInUse =
    activePreset?.target === target &&
    sameList(activePreset.features, features) &&
    activePreset.alpha === alpha &&
    activePreset.l1Ratio === l1Ratio &&
    JSON.stringify(activePreset.derived) === JSON.stringify(derived) &&
    sameAdvanced(activePreset.advanced, settings) &&
    JSON.stringify(activePreset.badges) === JSON.stringify(badgeRules)
      ? activePreset
      : null;

  /** The name a snapshot gets unless it's given one: the setup or data, and today's date. */
  const snapshotDefault =
    `${presetInUse?.name ?? loaded?.source ?? 'Run'}, ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`.slice(
      0,
      MAX_SNAPSHOT_LABEL,
    );

  /** Keeps the run on screen as a snapshot; true when it was saved. */
  function saveSnapshot(name: string): boolean {
    if (!result?.ok || !loaded) return false;
    const { fit } = result;
    const made = makeSnapshot({
      id: newId(),
      label: name.trim() || snapshotDefault,
      source: loaded.source,
      target,
      alpha: deferredAlpha,
      l1Ratio: deferredL1,
      r2: fit.r2,
      rmse: fit.rmse,
      cvRmse: cv?.cvRmse ?? null,
      spearman: cv?.spearman ?? null,
      settings: modelText(settings),
      rawIntercept: fit.rawIntercept,
      weights: fit.coefficients,
      labelColumn: loaded.dataset.labelColumn,
      rows: fit.rows,
      badgeRules,
      now: new Date(),
    });
    if (!made.ok) {
      setSnapshotStatus({ problem: true, text: made.error });
      return false;
    }
    const { snapshots: next, dropped } = withSnapshot(snapshots, made.snapshot);
    if (!writeSnapshots(next)) {
      setSnapshotStatus({
        problem: true,
        text: "This browser wouldn't save it: its storage is blocked or full. Deleting older snapshots may make room.",
      });
      return false;
    }
    setSnapshots(next);
    setSnapshotStatus({
      problem: false,
      text: `Saved snapshot "${made.snapshot.label}".${
        dropped.length > 0
          ? ` The oldest, ${dropped.map((d) => `"${d.label}"`).join(', ')}, was dropped to keep ${String(MAX_SNAPSHOTS)}.`
          : ''
      }`,
    });
    return true;
  }

  /** Deletes a snapshot; the message to show. */
  function deleteSnapshot(snapshot: Snapshot): Status {
    const next = withoutSnapshot(snapshots, snapshot.id);
    if (!writeSnapshots(next)) {
      return {
        problem: true,
        text: "This browser wouldn't change its snapshots: its storage is blocked.",
      };
    }
    setSnapshots(next);
    return { problem: false, text: `Deleted snapshot "${snapshot.label}".` };
  }

  return (
    <Page title="Regression Explorer">
      <p className="text-ink-2">
        Fit a regularized linear regression to any table of numbers, like monthly bills against
        temperature. Files are read in this browser only and never uploaded. Nothing is kept unless
        you save a setup or a snapshot, and those stay in this browser on this device.
      </p>

      <Section id={`${ids}-data`} title="Data">
        <div className="flex flex-col gap-1">
          <label
            htmlFor={`${ids}-file`}
            className="inline-flex min-h-11 cursor-pointer items-center self-start rounded-lg bg-cobalt px-4 font-semibold text-on-cobalt has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-cobalt"
          >
            {loaded ? 'Choose another file' : 'Choose a CSV or JSON file'}
            <input
              id={`${ids}-file`}
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="sr-only"
              aria-describedby={`${ids}-file-help`}
              onChange={(e) => void choose(e)}
            />
          </label>
          <p id={`${ids}-file-help`} className="text-small text-ink-2">
            CSV with a header row, or a JSON array of objects. Columns that aren't numbers are left
            out; blank cells and NA count as missing.
          </p>
        </div>
        <AppDataLoader
          id={`${ids}-app`}
          tables={tables}
          onLoad={show}
          onError={(message) => {
            setFileError(message);
          }}
        />
        <div role="status" aria-live="polite">
          {fileError ? (
            <Problem>
              {fileError}
              {loaded && ` Still showing ${loaded.source}.`}
            </Problem>
          ) : (
            loaded && <DatasetSummary loaded={loaded} />
          )}
        </div>
      </Section>

      {(loaded !== null || presets.length > 0) && (
        <SavedSetups
          id={`${ids}-setups`}
          presets={presets}
          canSave={loaded !== null}
          onSave={savePreset}
          onLoad={loadPreset}
          onDelete={deletePreset}
          status={presetStatus}
          starter={
            starter && (
              <PanelStarter
                id={`${ids}-starter`}
                busy={tuning}
                inUse={starterInUse}
                onUse={applyStarter}
              />
            )
          }
        />
      )}

      {result && (
        <Section id={`${ids}-fit`} title="Fit">
          {!result.ok ? (
            <Problem>{result.error}</Problem>
          ) : (
            <>
              <p>
                Predicting <span className="font-semibold break-words">{target}</span> from{' '}
                {result.fit.coefficients.length}{' '}
                {result.fit.coefficients.length === 1 ? 'feature' : 'features'}.
              </p>
              {targetNote && <p className="text-small text-ink-2">{targetNote}</p>}
              <p className="tabular">
                <span className="font-semibold">
                  R² {result.fit.r2 === null ? '—' : result.fit.r2.toFixed(3)}
                </span>
                , RMSE <span className="font-semibold">{formatNumber(result.fit.rmse)}</span>
                {cv && (
                  <>
                    , cross-validated RMSE{' '}
                    <span className="font-semibold">{formatNumber(cv.cvRmse)}</span>
                  </>
                )}
                {cvSpearman !== null && (
                  <>
                    , out-of-fold Spearman ρ{' '}
                    <span className="font-semibold">{cvSpearman.toFixed(3)}</span>
                  </>
                )}{' '}
                at alpha {formatNumber(deferredAlpha)}, L1 ratio {formatNumber(deferredL1)}.
                <span className="text-ink-2">
                  {' '}
                  {result.fit.rowsUsed.toLocaleString('en-US')} rows used
                  {result.fit.unlabeledPredictions.length > 0 &&
                    `; ${result.fit.unlabeledPredictions.length.toLocaleString('en-US')} with a blank ${target} predicted`}
                  {result.fit.rowsDropped > 0 &&
                    `; ${result.fit.rowsDropped.toLocaleString('en-US')} left out for a blank feature${model.group === null ? '' : ' or period'}`}
                  {result.fit.imputed > 0 &&
                    `; ${result.fit.imputed.toLocaleString('en-US')} blank feature ${result.fit.imputed === 1 ? 'cell' : 'cells'} set to 0`}
                  {result.fit.huber &&
                    `; the Huber pass gave ${result.fit.huber.downweighted.toLocaleString('en-US')} ${result.fit.huber.downweighted === 1 ? 'row' : 'rows'} less weight`}
                  .
                  {result.fit.r2 === null &&
                    ` ${target} is the same in every row, so R² is undefined.`}
                </span>
              </p>
            </>
          )}
          <PenaltyControl
            id={`${ids}-alpha`}
            label="Alpha (penalty strength)"
            help="0 is no penalty (ordinary least squares). Larger values pull weights toward zero."
            text={alphaText}
            onText={setAlphaText}
            slider={{
              min: 0,
              max: ALPHA_TOP,
              step: 1,
              value: Number.isFinite(alpha) ? alphaPosition(alpha) : 0,
              toText: (p) => String(alphaAt(p)),
              valueText: Number.isFinite(alpha) ? `alpha ${formatNumber(alpha)}` : 'alpha not set',
            }}
          />
          <PenaltyControl
            id={`${ids}-l1`}
            label="L1 ratio"
            help="0 is Ridge (shrinks every weight), 1 is Lasso (can drop features to exactly zero)."
            text={l1Text}
            onText={setL1Text}
            slider={{
              min: 0,
              max: 1,
              step: 0.05,
              value: Number.isFinite(l1Ratio) ? Math.min(1, Math.max(0, l1Ratio)) : 0,
              toText: (v) => String(Number(v.toFixed(2))),
              valueText: Number.isFinite(l1Ratio)
                ? `L1 ratio ${formatNumber(l1Ratio)}`
                : 'L1 ratio not set',
            }}
          />
          <AutoTune id={`${ids}-tune`} busy={tuning} outcome={tuneStatus} onRun={autoTune} />
          {result.ok && (
            <>
              <SnapshotSaver
                id={`${ids}-snap`}
                placeholder={snapshotDefault}
                status={snapshotStatus}
                onSave={saveSnapshot}
              />
              {!result.fit.converged && (
                <Problem>
                  The fit stopped after {result.fit.iterations.toLocaleString('en-US')} passes
                  without settling, so the numbers are approximate. A larger alpha usually helps.
                </Problem>
              )}
              <FitScatter rows={result.fit.rows} target={target} />
              <CoefficientTable
                coefficients={result.fit.coefficients}
                target={target}
                rank={model.scaling === 'rank'}
              />
              {result.fit.unlabeledPredictions.length > 0 && (
                <UnlabeledTable
                  predictions={result.fit.unlabeledPredictions}
                  target={target}
                  labelColumn={loaded?.dataset.labelColumn ?? null}
                  tags={loaded?.rowTags}
                />
              )}
            </>
          )}
        </Section>
      )}

      {loaded && (
        <Section id={`${ids}-model`} title="Model">
          <CalculatedColumns
            id={`${ids}-calc`}
            columns={columns}
            derived={derived}
            skipped={applied?.skipped ?? []}
            status={calcStatus}
            onStatus={setCalcStatus}
            onAdd={addDerived}
            onRemove={removeDerived}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor={`${ids}-target`} className="font-semibold">
              Predict (target)
            </label>
            <select
              id={`${ids}-target`}
              className={field}
              value={target}
              onChange={(e) => {
                const next = e.target.value;
                setFeatures(features.filter((f) => f !== next));
                setTarget(next);
              }}
            >
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <fieldset className="flex flex-col">
            <legend className="mb-1 font-semibold">From (features)</legend>
            <div className="flex flex-col rounded-xl bg-surface px-4 py-1">
              {columns
                .filter((c) => c !== target)
                .map((c) => (
                  <label key={c} className="flex min-h-11 items-center gap-3">
                    <input
                      type="checkbox"
                      className="size-5 shrink-0 accent-cobalt"
                      checked={features.includes(c)}
                      onChange={(e) => {
                        setFeatures(
                          e.target.checked
                            ? columns.filter((n) => n === c || features.includes(n))
                            : features.filter((f) => f !== c),
                        );
                      }}
                    />
                    <span className="min-w-0 break-words">{c}</span>
                  </label>
                ))}
            </div>
          </fieldset>

          <AdvancedPanel
            id={`${ids}-adv`}
            settings={advanced}
            halfLifeText={halfLifeText}
            groupOptions={[
              ...(dataset?.text ?? []).map((t) => t.name),
              ...columns.filter((c) => c !== target),
            ]}
            onChange={setAdvanced}
            onHalfLife={setHalfLifeText}
            changed={changedCount(settings)}
          />
        </Section>
      )}

      {result?.ok && (
        <Section id={`${ids}-rows`} title="Rows">
          <BadgeRules rules={badgeRules} onChange={setBadgeRules} />
          <RowTable
            rows={result.fit.rows}
            labelColumn={loaded?.dataset.labelColumn ?? null}
            badges={rowBadges}
            badgeLabels={badgeRules.map((r) => r.label)}
            tags={loaded?.rowTags}
            rememberKey={ROWS_OPEN_KEY}
          />
        </Section>
      )}

      {snapshots.length > 0 && <SavedSnapshots snapshots={snapshots} onDelete={deleteSnapshot} />}
    </Page>
  );
}

/** Save snapshot: an optional name and the button, by the fit's summary line. */
function SnapshotSaver({
  id,
  placeholder,
  status,
  onSave,
}: {
  id: string;
  placeholder: string;
  status: Status | null;
  onSave: (name: string) => boolean;
}) {
  const [name, setName] = useState('');
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (onSave(name)) setName('');
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <input
          className={`${field} min-w-0 flex-1`}
          aria-label="Snapshot name"
          aria-describedby={`${id}-help`}
          maxLength={MAX_SNAPSHOT_LABEL}
          placeholder={placeholder}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <Button kind="quiet" type="submit">
          Save snapshot
        </Button>
      </div>
      <p id={`${id}-help`} className="text-small text-ink-2">
        Keeps this run's settings, scores, weights and every row's actual and fitted values in this
        browser on this device, to compare later. Up to {MAX_SNAPSHOTS}; past that, the oldest goes.
      </p>
      <div role="status" aria-live="polite">
        {status &&
          (status.problem ? (
            <Problem>{status.text}</Problem>
          ) : (
            <p className="text-pine">{status.text}</p>
          ))}
      </div>
    </form>
  );
}

const savedAtText = (iso: string) =>
  new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/** One snapshot's scores and settings in a sentence or two. */
function snapshotSummary(s: Snapshot): string {
  const n = s.weights.length;
  return `R² ${s.r2 === null ? '—' : s.r2.toFixed(3)}, RMSE ${formatNumber(s.rmse)}${
    s.cvRmse === null ? '' : `, cross-validated RMSE ${formatNumber(s.cvRmse)}`
  }${
    s.spearman === null ? '' : `, out-of-fold Spearman ρ ${s.spearman.toFixed(3)}`
  } at alpha ${formatNumber(s.alpha)}, L1 ratio ${formatNumber(s.l1Ratio)}. ${s.target} from ${String(n)} ${
    n === 1 ? 'feature' : 'features'
  } on ${s.source}, ${s.rows.labels.length.toLocaleString('en-US')} rows.${
    s.settings ? ` ${s.settings}` : ''
  } Saved ${savedAtText(s.savedAt)}.`;
}

/**
 * Saved snapshots, newest first, in a closed disclosure at the bottom of the page. Each can be
 * opened to its weights and its sortable row table, or deleted.
 */
function SavedSnapshots({
  snapshots,
  onDelete,
}: {
  snapshots: readonly Snapshot[];
  onDelete: (snapshot: Snapshot) => Status;
}) {
  const id = useId();
  const [viewing, setViewing] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  return (
    <details className="flex flex-col gap-3">
      <summary className="min-h-11 cursor-pointer content-center text-lead font-semibold">
        Saved snapshots ({snapshots.length})
      </summary>
      <div className="flex flex-col gap-3">
        <div role="status" aria-live="polite">
          {status &&
            (status.problem ? (
              <Problem>{status.text}</Problem>
            ) : (
              <p className="text-pine">{status.text}</p>
            ))}
        </div>
        <ul aria-label="Saved snapshots" className="divide-y divide-hairline rounded-xl bg-surface">
          {snapshots.map((s, place) => {
            const open = viewing === s.id;
            const panel = `${id}-${s.id}`;
            // Newest first: the one before this run is the next one of the same data and target.
            const previous = snapshots
              .slice(place + 1)
              .find((t) => t.source === s.source && t.target === s.target);
            const diffOpen = comparing === s.id && previous !== undefined;
            return (
              <li key={s.id} className="flex flex-col gap-3 px-4 py-2">
                <div className="flex flex-wrap items-center gap-x-3">
                  <span className="flex min-w-0 flex-1 flex-col py-1">
                    <span className="font-semibold break-words">{s.label}</span>
                    <span className="text-small break-words text-ink-2">{snapshotSummary(s)}</span>
                  </span>
                  <span className="flex shrink-0 items-center">
                    <Button
                      kind="quiet"
                      aria-label={`${open ? 'Hide' : 'View'} ${s.label}`}
                      aria-expanded={open}
                      aria-controls={panel}
                      onClick={() => {
                        setViewing(open ? null : s.id);
                      }}
                    >
                      {open ? 'Hide' : 'View'}
                    </Button>
                    {previous && (
                      <Button
                        kind="quiet"
                        aria-label={`Compare ${s.label} with previous`}
                        aria-pressed={diffOpen}
                        onClick={() => {
                          setComparing(diffOpen ? null : s.id);
                        }}
                      >
                        {diffOpen ? 'Hide changes' : 'Compare with previous'}
                      </Button>
                    )}
                    <Button
                      kind="subtle"
                      aria-label={`Delete ${s.label}`}
                      onClick={() => {
                        if (open) setViewing(null);
                        if (comparing === s.id) setComparing(null);
                        setStatus(onDelete(s));
                      }}
                    >
                      Delete
                    </Button>
                  </span>
                </div>
                {diffOpen && <SnapshotCompare later={s} earlier={previous} />}
                {open && (
                  <div id={panel} className="flex flex-col gap-4 pb-2">
                    <CoefficientTable
                      coefficients={s.weights}
                      target={s.target}
                      rank={s.settings.startsWith('Ranks in')}
                    />
                    <SnapshotRowTable snapshot={s} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </details>
  );
}

/** Tables the app can build from what it has already loaded. */
const APP_TABLES = [
  {
    id: 'monthly-spending',
    label: 'Monthly spending by category',
    help: 'The last 12 full months: one row per month, one column per category, in dollars, for the person chosen at the top.',
  },
  {
    id: 'watchlist',
    label: 'Watchlist table',
    help: "One row per stock on the Shares watchlist, in its order: its sector (text, from the SEC industry code: pick it as the group to rank within sectors), close, where the close sits in its 52-week range (low 0%, high 100%), total returns, dividend yield, price-to-earnings, the factor score (unticked), and the More numbers figures (12-to-1-month return, volatility, drawdown, earnings yield, book-to-market, FCF yield, gross profitability, asset growth). Blank where there's no figure.",
  },
] as const;
type AppTableId = (typeof APP_TABLES)[number]['id'];

const appTable = (id: string) => APP_TABLES.find((t) => t.id === id);

/**
 * Builds app tables from /api/data already in the browser, to hand over like a file. The months
 * monthly spending needs are loaded when the page opens (as Insights does), so a table is built
 * the moment it's asked for. The watchlist and its quotes come with /api/data as they are.
 * Nothing new is sent anywhere.
 */
function useAppTables() {
  const { data, error, ensureMonths } = useScopedData();
  const { view, people } = useView();
  const months = useMemo(() => {
    const thisMonth = monthOf(todayIn(new Date()));
    return monthsBetween(addMonths(thisMonth, -12), addMonths(thisMonth, -1));
  }, []);
  const monthsReady = data !== null && months.every((m) => data.months.includes(m));

  useEffect(() => {
    ensureMonths(months);
  }, [ensureMonths, months]);

  const ready = (id: AppTableId) => (id === 'watchlist' ? data !== null : monthsReady);

  function build(id: string): { ok: true; loaded: Loaded } | { ok: false; error: string } {
    const table = appTable(id);
    if (!table) return { ok: false, error: 'That table is no longer offered.' };
    if (!data || !ready(table.id)) {
      return { ok: false, error: "The app's data is still loading. Try again in a moment." };
    }
    if (table.id === 'watchlist') {
      if (data.watchlist.length === 0) {
        return { ok: false, error: 'The watchlist is empty. Add stocks on the Shares tab first.' };
      }
      const quotes = new Map(data.quotes.map((q) => [q.ticker, q]));
      if (!data.watchlist.some((w) => quotes.has(w.data.ticker))) {
        return { ok: false, error: 'No stock on the watchlist has prices yet.' };
      }
      const held = new Set(
        data.lots.filter((l) => sharesLeft(l.data) > 0).map((l) => l.data.ticker),
      );
      // Hold flags from Shares (this browser): a tag only, never a change to any figure.
      const holds = readHolds();
      // The same score as on Shares: this browser's weights, across the whole watchlist.
      const { byTicker } = factorScores(
        data.watchlist.map((w) => ({
          ticker: w.data.ticker,
          figures: quotes.get(w.data.ticker) ?? null,
        })),
        readFactorSettings(),
      );
      const parsed = datasetFromRecords(watchlistTable(data.watchlist, quotes, held, byTicker));
      if (!parsed.ok) return parsed;
      return {
        ok: true,
        loaded: {
          source: 'the watchlist table',
          from: 'app',
          table: table.id,
          builtFor: view,
          untick: ['Held', 'Factor score'],
          rowTags: data.watchlist.map((w) =>
            held.has(w.data.ticker) ? ['Held', ...(holds[w.data.ticker] ? ['Hold'] : [])] : [],
          ),
          dataset: parsed.dataset,
        },
      };
    }
    const rows = monthlySpendingTable(
      data.transactions.map((t) => t.data),
      months,
      categoryIndex(data.categories),
    );
    const parsed = datasetFromRecords(rows);
    if (!parsed.ok) return parsed;
    if (parsed.dataset.columns.length < 2) {
      return { ok: false, error: 'There was no spending in the last 12 full months to load.' };
    }
    return {
      ok: true,
      loaded: {
        source: `monthly spending by category (${viewName(view, people)})`,
        from: 'app',
        table: table.id,
        builtFor: view,
        dataset: parsed.dataset,
      },
    };
  }

  return { ready, build, error, view };
}
type AppTables = ReturnType<typeof useAppTables>;

/** "Load from app data": pick a table the app can build and load it. */
function AppDataLoader({
  id,
  tables,
  onLoad,
  onError,
}: {
  id: string;
  tables: AppTables;
  onLoad: (loaded: Loaded) => void;
  onError: (message: string) => void;
}) {
  const [choice, setChoice] = useState<AppTableId>(APP_TABLES[0].id);
  const table = appTable(choice) ?? APP_TABLES[0];
  const ready = tables.ready(choice);

  function load() {
    const built = tables.build(choice);
    if (built.ok) onLoad(built.loaded);
    else onError(built.error);
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        Load from app data
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <select
          id={id}
          className={`${field} min-w-0 flex-1`}
          aria-describedby={`${id}-help`}
          value={choice}
          onChange={(e) => {
            const next = appTable(e.target.value);
            if (next) setChoice(next.id);
          }}
        >
          {APP_TABLES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        <Button kind="quiet" disabled={!ready} onClick={load}>
          {ready || tables.error ? 'Load' : choice === 'watchlist' ? 'Loading…' : 'Loading months…'}
        </Button>
      </div>
      <p id={`${id}-help`} className="text-small text-ink-2">
        {table.help}
      </p>
      {tables.error && !ready && <Problem>{tables.error}</Problem>}
    </div>
  );
}

/** What a saved setup's data is, in words. */
function presetSourceText(source: Preset['source']): string {
  if (source.from === 'file') return source.name;
  return appTable(source.table)?.label.toLocaleLowerCase() ?? 'an app table no longer offered';
}

/**
 * Saved setups: name the current one and save it on this device, or load or delete a saved one.
 * Shown before any data is loaded too, so a setup on an app table is one click away.
 */
function SavedSetups({
  id,
  presets,
  canSave,
  onSave,
  onLoad,
  onDelete,
  status,
  starter,
}: {
  id: string;
  presets: readonly Preset[];
  canSave: boolean;
  onSave: (name: string) => boolean;
  onLoad: (preset: Preset) => void;
  onDelete: (preset: Preset) => void;
  status: { problem: boolean; text: string } | null;
  /** A built-in setup for this data, when there is one. */
  starter?: ReactNode;
}) {
  const [name, setName] = useState('');
  return (
    <Section id={`${id}-heading`} title="Saved setups">
      {starter}
      {canSave && (
        <form
          className="flex flex-col gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (onSave(name)) setName('');
          }}
        >
          <label htmlFor={`${id}-name`} className="font-semibold">
            Name this setup
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              id={`${id}-name`}
              className={`${field} min-w-0 flex-1`}
              maxLength={MAX_PRESET_NAME}
              aria-describedby={`${id}-help`}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
            <Button kind="quiet" type="submit">
              Save setup
            </Button>
          </div>
          <p id={`${id}-help`} className="text-small text-ink-2">
            Keeps the data's name, the target, the features, alpha and the L1 ratio in this browser
            on this device. Never the data itself. The same name replaces the old one.
          </p>
        </form>
      )}
      <div role="status" aria-live="polite">
        {status &&
          (status.problem ? (
            <Problem>{status.text}</Problem>
          ) : (
            <p className="text-pine">{status.text}</p>
          ))}
      </div>
      {presets.length > 0 && (
        <ul aria-label="Saved setups" className="divide-y divide-hairline rounded-xl bg-surface">
          {presets.map((p) => (
            <li key={p.name} className="flex flex-wrap items-center gap-x-3 px-4 py-2">
              <span className="flex min-w-0 flex-1 flex-col py-1">
                <span className="font-semibold break-words">{p.name}</span>
                <span className="text-small break-words text-ink-2">
                  {p.target} from {p.features.length}{' '}
                  {p.features.length === 1 ? 'feature' : 'features'} at alpha{' '}
                  {formatNumber(p.alpha)}, L1 ratio {formatNumber(p.l1Ratio)}, on{' '}
                  {presetSourceText(p.source)}
                  {changedCount(p.advanced) > 0 &&
                    `, with ${String(changedCount(p.advanced))} advanced ${changedCount(p.advanced) === 1 ? 'setting' : 'settings'}`}
                  {p.derived.length > 0 &&
                    `, with ${String(p.derived.length)} calculated ${p.derived.length === 1 ? 'column' : 'columns'}`}
                </span>
              </span>
              <span className="flex shrink-0 items-center">
                <Button
                  kind="quiet"
                  aria-label={`Load ${p.name}`}
                  onClick={() => {
                    onLoad(p);
                  }}
                >
                  Load
                </Button>
                <Button
                  kind="subtle"
                  aria-label={`Delete ${p.name}`}
                  onClick={() => {
                    onDelete(p);
                  }}
                >
                  Delete
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** The historical panel's built-in setup: one button, and what it sets and leaves out. */
function PanelStarter({
  id,
  busy,
  inUse,
  onUse,
}: {
  id: string;
  busy: boolean;
  inUse: boolean;
  onUse: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Button
        kind="quiet"
        className="self-start"
        aria-describedby={`${id}-help`}
        disabled={busy}
        onClick={onUse}
      >
        Use the panel starter setup
      </Button>
      <p id={`${id}-help`} className="text-small text-ink-2">
        This file is a historical panel. The starter predicts {PANEL_TARGET} from the research
        report's ten features, each ranked within its quarter with blanks at the median, then
        auto-tunes by Spearman on blocked quarters with a one-quarter gap and the 1-SE rule. Two
        things differ from scripts/evaluate_panel.py: auto-tune here also tries L1 ratios 0.5 and 1
        (the script stops at 0.3), and the fit uses every quarter in the file, including the last{' '}
        {PANEL_HELD_OUT} the script holds back. So use this to look around, and take results from
        the script's report.
      </p>
      <p role="status" aria-live="polite" className="text-pine">
        {inUse && 'The starter setup is in use.'}
      </p>
    </div>
  );
}

/** Auto-tune: the button, what it does, and what it found. */
function AutoTune({
  id,
  busy,
  outcome,
  onRun,
}: {
  id: string;
  busy: boolean;
  outcome: { problem: boolean; text: string } | null;
  onRun: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Button
        kind="quiet"
        className="self-start"
        aria-describedby={`${id}-help`}
        disabled={busy}
        onClick={onRun}
      >
        {busy ? 'Auto-tuning…' : 'Auto-tune alpha & L1'}
      </Button>
      <p id={`${id}-help`} className="text-small text-ink-2">
        Tries L1 ratios 0, 0.05, 0.15, 0.3, 0.5 and 1, each with alpha 0 and 25 values from 0.001 to
        1,000 (four a decade). Each pair is scored on rows the fit didn't see, split and scored as
        set under Advanced in Model (by default 5 random folds, or leave-one-out under{' '}
        {LEAVE_ONE_OUT_BELOW} rows, and the lowest RMSE), and the best pair is set above.
      </p>
      <div role="status" aria-live="polite">
        {outcome &&
          (outcome.problem ? (
            <Problem>{outcome.text}</Problem>
          ) : (
            <p className="text-pine">{outcome.text}</p>
          ))}
      </div>
    </div>
  );
}

function DatasetSummary({ loaded }: { loaded: Loaded }) {
  const { dataset } = loaded;
  const n = dataset.columns.length;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-pine">
        {loaded.from === 'file' ? 'Read' : 'Loaded'} {loaded.source}:{' '}
        {dataset.rowCount.toLocaleString('en-US')} rows and {n} numeric{' '}
        {n === 1 ? 'column' : 'columns'}.
      </p>
      {dataset.ignored.length > 0 && (
        <p className="text-small text-ink-2">
          Left out (not all numbers): {dataset.ignored.join(', ')}.
          {dataset.labelColumn && ` Rows are named by ${dataset.labelColumn}.`}
        </p>
      )}
    </div>
  );
}

/** A labelled number box with a slider under it; both edit the same text. */
function PenaltyControl({
  id,
  label,
  help,
  text,
  onText,
  slider,
}: {
  id: string;
  label: string;
  help: string;
  text: string;
  onText: (text: string) => void;
  slider: {
    min: number;
    max: number;
    step: number;
    value: number;
    toText: (sliderValue: number) => string;
    valueText: string;
  };
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <div className="flex items-center gap-3">
        <input
          id={id}
          inputMode="decimal"
          className={`${field} tabular w-28`}
          aria-describedby={`${id}-help`}
          value={text}
          onChange={(e) => {
            onText(e.target.value);
          }}
        />
        <input
          type="range"
          aria-label={`${label} slider`}
          aria-valuetext={slider.valueText}
          className="h-11 min-w-0 flex-1 accent-cobalt"
          min={slider.min}
          max={slider.max}
          step={slider.step}
          value={slider.value}
          onChange={(e) => {
            onText(slider.toText(Number(e.target.value)));
          }}
        />
      </div>
      <p id={`${id}-help`} className="text-small text-ink-2">
        {help}
      </p>
    </div>
  );
}

const S = 320; // the plot is square: equal scales on both axes, so y = x is the true diagonal
const PAD = 28;

/**
 * Actual against fitted, one dot per row, on equal axes. Each dot has a faint stem to the y = x
 * line: its length is the residual, so the misses read at a glance.
 */
function FitScatter({ rows, target }: { rows: readonly FittedRow[]; target: string }) {
  const id = useId();
  const values = rows.flatMap((r) => [r.actual, r.fitted]);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-12) {
    lo -= 1;
    hi += 1;
  }
  const margin = (hi - lo) * 0.04;
  lo -= margin;
  hi += margin;
  const span = S - PAD * 2;
  const x = (v: number) => PAD + ((v - lo) / (hi - lo)) * span;
  const y = (v: number) => S - PAD - ((v - lo) / (hi - lo)) * span;
  return (
    <figure className="flex flex-col gap-2 rounded-xl bg-surface p-4">
      <figcaption id={id} className="font-semibold">
        Actual against fitted {target}
      </figcaption>
      <svg
        viewBox={`0 0 ${String(S)} ${String(S)}`}
        className="mx-auto w-full max-w-110"
        role="img"
        aria-labelledby={id}
        aria-describedby={`${id}-desc`}
      >
        <desc id={`${id}-desc`}>
          One dot per row. Dots on the diagonal line were predicted exactly; the farther a dot is
          above or below it, the bigger the miss. Every value is in the table of rows below.
        </desc>
        <rect
          x={PAD}
          y={PAD}
          width={span}
          height={span}
          className="fill-none stroke-hairline"
          strokeWidth={1}
        />
        <line
          x1={x(lo)}
          y1={y(lo)}
          x2={x(hi)}
          y2={y(hi)}
          className="stroke-ink-2"
          strokeWidth={1}
          strokeDasharray="4 3"
        />
        {rows.map((r, i) => (
          <line
            key={`s${String(i)}`}
            x1={x(r.fitted)}
            x2={x(r.fitted)}
            y1={y(r.fitted)}
            y2={y(r.actual)}
            className="stroke-cobalt"
            strokeOpacity={0.3}
            strokeWidth={1}
          />
        ))}
        {rows.map((r, i) => (
          <circle
            key={`p${String(i)}`}
            cx={x(r.fitted)}
            cy={y(r.actual)}
            r={3}
            className="fill-cobalt"
            fillOpacity={0.75}
          >
            <title>
              {r.rowLabel}: actual {formatNumber(r.actual)}, fitted {formatNumber(r.fitted)}
            </title>
          </circle>
        ))}
        <g className="fill-ink-2 tabular" fontSize={11}>
          <text x={PAD} y={S - PAD + 14}>
            {formatNumber(lo)}
          </text>
          <text x={S - PAD} y={S - PAD + 14} textAnchor="end">
            {formatNumber(hi)}
          </text>
          <text x={S / 2} y={S - 4} textAnchor="middle" className="fill-ink">
            Fitted
          </text>
          <text
            x={12}
            y={S / 2}
            textAnchor="middle"
            className="fill-ink"
            transform={`rotate(-90 12 ${String(S / 2)})`}
          >
            Actual
          </text>
        </g>
      </svg>
    </figure>
  );
}

/** Weights sorted by size, with a bar that grows right for positive and left for negative. */
function CoefficientTable({
  coefficients,
  target,
  rank = false,
}: {
  coefficients: readonly Coefficient[];
  target: string;
  /** The features were rank-normalized, so weights are per unit of rank. */
  rank?: boolean;
}) {
  const headingId = useId();
  const sorted = [...coefficients].sort(
    (a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.feature.localeCompare(b.feature),
  );
  const max = Math.max(1e-300, ...sorted.map((c) => Math.abs(c.weight)));
  return (
    <div className="flex flex-col gap-2">
      <h3 id={headingId} className="font-semibold">
        Weights
      </h3>
      <p className="text-small text-ink-2">
        {rank
          ? `How much ${target} changes for one standard deviation more of each feature's rank, with the others held still. Per unit is per unit of rank, from −1 (lowest) to 1 (highest).`
          : `How much ${target} changes for one standard deviation more of each feature, with the others held still. Per unit is the same weight in the feature's own units.`}
      </p>
      <div className="overflow-x-auto rounded-xl bg-surface">
        <table aria-labelledby={headingId} className="w-full text-left">
          <thead className="text-small text-ink-2">
            <tr className="border-b border-hairline">
              <th scope="col" className="px-4 py-2 font-normal">
                Feature
              </th>
              <th scope="col" className="px-2 py-2 text-right font-normal">
                Per SD
              </th>
              <th scope="col" className="py-2 pr-4 pl-2 text-right font-normal">
                Per unit
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {sorted.map((c) => {
              const share = (Math.abs(c.weight) / max) * 50;
              return (
                <tr key={c.feature}>
                  <th scope="row" className="px-4 py-2 font-normal">
                    <span className="block break-words">{c.feature}</span>
                    {c.constant ? (
                      <span className="text-small text-ink-2">Same in every row: no effect</span>
                    ) : (
                      <span aria-hidden="true" className="relative mt-1 block h-1.5 w-full">
                        <span className="absolute inset-y-0 left-1/2 w-px bg-hairline" />
                        {c.weight !== 0 && (
                          <span
                            className="absolute inset-y-0 rounded-full bg-cobalt"
                            style={
                              c.weight > 0
                                ? { left: '50%', width: `${String(share)}%` }
                                : { right: '50%', width: `${String(share)}%` }
                            }
                          />
                        )}
                      </span>
                    )}
                  </th>
                  <td className="tabular px-2 py-2 text-right align-top">
                    {formatNumber(c.weight)}
                  </td>
                  <td className="tabular py-2 pr-4 pl-2 text-right align-top">
                    {formatNumber(c.rawWeight)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Rows with a blank target, and what the fit gives each. Sortable by the predicted value. */
function UnlabeledTable({
  predictions,
  target,
  labelColumn,
  tags,
}: {
  predictions: readonly UnlabeledPrediction[];
  target: string;
  labelColumn: string | null;
  /** Tags by data row (see Loaded.rowTags). */
  tags?: readonly (readonly string[])[] | undefined;
}) {
  const headingId = useId();
  const [sort, setSort] = useState<{ key: 'row' | 'fitted'; desc: boolean }>({
    key: 'row',
    desc: false,
  });
  const ordered = useMemo(() => {
    const indexed = predictions.map((p, index) => ({ p, index }));
    if (sort.key === 'row') return sort.desc ? indexed.reverse() : indexed;
    return indexed.sort((a, b) => (sort.desc ? b.p.fitted - a.p.fitted : a.p.fitted - b.p.fitted));
  }, [predictions, sort]);
  const shown = ordered.slice(0, SHOWN_ROWS);

  function header(key: 'row' | 'fitted', label: string, className: string) {
    const active = sort.key === key;
    return (
      <th
        scope="col"
        className={className}
        aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      >
        <button
          type="button"
          className={`min-h-11 font-semibold ${active ? 'text-ink' : 'text-cobalt'}`}
          onClick={() => {
            setSort({ key, desc: active ? !sort.desc : key !== 'row' });
          }}
        >
          {label}
          <span aria-hidden="true">{active ? (sort.desc ? ' ↓' : ' ↑') : ''}</span>
        </button>
      </th>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 id={headingId} className="font-semibold">
        Predicted values for unlabeled rows
      </h3>
      <p className="text-small text-ink-2">
        Rows where {target} is blank but every feature is filled in. They weren't used to fit; each
        value comes from the weights above.
        {predictions.length > SHOWN_ROWS &&
          ` Showing the first ${SHOWN_ROWS.toLocaleString('en-US')} in this order.`}
      </p>
      <div className="overflow-x-auto rounded-xl bg-surface">
        <table aria-labelledby={headingId} className="w-full text-left text-small">
          <thead>
            <tr className="border-b border-hairline">
              {header('row', labelColumn ?? 'Row', 'px-4 text-left')}
              {header('fitted', `Predicted ${target}`, 'pr-4 pl-2 text-right')}
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {shown.map(({ p, index }) => (
              <tr key={index}>
                <th scope="row" className="px-4 py-2 font-normal break-words">
                  {p.rowLabel}
                  <RowTags tags={p.row === undefined ? undefined : tags?.[p.row]} />
                </th>
                <td className="tabular py-2 pr-4 pl-2 text-right">{formatNumber(p.fitted)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Rows shown before "Show all", and the most ever drawn at once. */
const FIRST_ROWS = 20;
const SHOWN_ROWS = 1000;

/** Where the main row table remembers being open or closed (this browser only). */
export const ROWS_OPEN_KEY = 'regression-rows-open';

function readOpen(key: string | undefined, fallback: boolean): boolean {
  if (!key) return fallback;
  try {
    const v = window.localStorage.getItem(key);
    return v === null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

function writeOpen(key: string | undefined, open: boolean) {
  if (!key) return;
  try {
    window.localStorage.setItem(key, open ? '1' : '0');
  } catch {
    // Storage blocked: it just won't be remembered.
  }
}

const filterName = (f: RowFilter) => (f.kind === 'all' ? 'All' : f.label);
const sameFilter = (a: RowFilter, b: RowFilter) =>
  a.kind === b.kind && (a.kind === 'all' || (b.kind !== 'all' && a.label === b.label));

/**
 * Every row: rank (#1 the highest fitted value), name with its tags, actual, fitted, residual and
 * badges; every column sorts, fitted highest first to start. A search on the name and one filter
 * pill at a time (All, a tag like Held, a badge label) narrow it; the first 20 show at once, the
 * rest on "Show all". The main table remembers being open or closed in this browser.
 */
function RowTable({
  rows,
  labelColumn,
  badges,
  badgeLabels = [],
  tags,
  rememberKey,
}: {
  rows: readonly FittedRow[];
  labelColumn: string | null;
  /** Each row's badges, in the same order as rows. */
  badges?: readonly (readonly Badge[])[];
  /** Every badge label configured, for the filter pills (even ones no row has now). */
  badgeLabels?: readonly string[];
  /** Tags by data row (see Loaded.rowTags). */
  tags?: readonly (readonly string[])[] | undefined;
  /** Remember open or closed under this key; without it the table starts closed. */
  rememberKey?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(() => readOpen(rememberKey, rememberKey !== undefined));
  const [sort, setSort] = useState<RowSort>(DEFAULT_ROW_SORT);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RowFilter>({ kind: 'all' });
  const [showAll, setShowAll] = useState(false);

  const table = useMemo(() => {
    const ranks = fittedRanks(rows);
    return rows.map((row, index): TableRow => ({
      index,
      row,
      rank: ranks[index] ?? 0,
      badges: badges?.[index] ?? [],
      tags: row.row === undefined ? [] : (tags?.[row.row] ?? []),
    }));
  }, [rows, badges, tags]);
  const { options, active, matching } = useMemo(() => {
    const opts = filterOptions(table, badgeLabels);
    // A filter whose tag or label is gone falls back to All.
    const current: RowFilter = opts.some((o) => sameFilter(o, filter)) ? filter : { kind: 'all' };
    return {
      options: opts,
      active: current,
      matching: orderRows(filterRows(table, query, current), sort),
    };
  }, [table, badgeLabels, query, filter, sort]);
  const narrowed = query.trim() !== '' || active.kind !== 'all';
  const limit = showAll || narrowed ? SHOWN_ROWS : FIRST_ROWS;
  const shown = matching.slice(0, limit);

  function header(key: RowSortKey, label: string, className: string) {
    const on = sort.key === key;
    return (
      <th
        scope="col"
        className={className}
        aria-sort={on ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      >
        <button
          type="button"
          className={`min-h-11 font-semibold ${on ? 'text-ink' : 'text-cobalt'}`}
          onClick={() => {
            setSort({ key, desc: on ? !sort.desc : firstDirectionDesc(key) });
          }}
        >
          {label}
          <span aria-hidden="true">{on ? (sort.desc ? ' ↓' : ' ↑') : ''}</span>
        </button>
      </th>
    );
  }

  return (
    <details
      className="flex flex-col gap-2"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        setOpen(next);
        writeOpen(rememberKey, next);
      }}
    >
      <summary className="min-h-11 cursor-pointer content-center font-semibold">
        Every row ({rows.length.toLocaleString('en-US')})
      </summary>
      {open && (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              aria-label="Search rows"
              placeholder={`Search ${labelColumn ?? 'rows'}`}
              className={`${field} min-w-0 flex-1`}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
            {options.length > 1 && (
              <div role="group" aria-label="Filter rows" className="flex flex-wrap gap-2">
                {options.map((o) => {
                  const pressed = sameFilter(o, active);
                  return (
                    <button
                      key={`${o.kind}:${filterName(o)}`}
                      type="button"
                      aria-pressed={pressed}
                      className={`min-h-11 rounded-full border px-3 text-small font-semibold ${
                        pressed ? 'border-cobalt bg-cobalt text-on-cobalt' : 'border-ink-2 text-ink'
                      }`}
                      onClick={() => {
                        setFilter(o);
                      }}
                    >
                      {filterName(o)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <p id={`${id}-count`} className="text-small text-ink-2" role="status" aria-live="polite">
            {narrowed
              ? `${matching.length.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')} rows match.`
              : matching.length > shown.length
                ? `Showing ${shown.length.toLocaleString('en-US')} of ${matching.length.toLocaleString('en-US')}.`
                : `${matching.length.toLocaleString('en-US')} rows.`}
            {matching.length > SHOWN_ROWS &&
              ` Only the first ${SHOWN_ROWS.toLocaleString('en-US')} in this order are drawn.`}
          </p>
          <div className="overflow-x-auto rounded-xl bg-surface">
            <table
              aria-label="Every row: actual, fitted and residual"
              aria-describedby={`${id}-count`}
              className="w-full text-left text-small"
            >
              <thead>
                <tr className="border-b border-hairline">
                  {header('rank', 'Rank', 'pl-4 pr-2 text-left')}
                  {header('row', labelColumn ?? 'Row', 'px-2 text-left')}
                  {header('actual', 'Actual', 'px-2 text-right')}
                  {header('fitted', 'Fitted', 'px-2 text-right')}
                  {header('residual', 'Residual', 'px-2 text-right')}
                  {header('badges', 'Badges', 'pr-4 pl-2 text-left')}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {shown.map((t) => (
                  <tr key={t.index}>
                    <td className="tabular py-2 pr-2 pl-4 text-ink-2">#{t.rank}</td>
                    <th scope="row" className="px-2 py-2 font-normal break-words">
                      {t.row.rowLabel}
                      <RowTags tags={t.tags} />
                    </th>
                    <td className="tabular px-2 py-2 text-right">{formatNumber(t.row.actual)}</td>
                    <td className="tabular px-2 py-2 text-right">{formatNumber(t.row.fitted)}</td>
                    <td className="tabular px-2 py-2 text-right">{formatNumber(t.row.residual)}</td>
                    <td className="py-2 pr-4 pl-2">
                      {t.badges.map((b, k) => (
                        <BadgeChip key={`${String(k)}:${b.label}`} badge={b} />
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!narrowed && matching.length > FIRST_ROWS && (
            <Button
              kind="quiet"
              className="self-start"
              onClick={() => {
                setShowAll(!showAll);
              }}
            >
              {showAll
                ? `Show the first ${String(FIRST_ROWS)}`
                : `Show all ${matching.length.toLocaleString('en-US')}`}
            </Button>
          )}
        </div>
      )}
    </details>
  );
}

const OPS: readonly { op: DerivedOp; label: string }[] = [
  { op: 'ratio', label: 'Ratio (A ÷ B)' },
  { op: 'difference', label: 'Difference (A − B)' },
  { op: 'log', label: 'Log (ln A)' },
];

/** A calculated column's recipe in words, for the list. */
function recipeText(d: DerivedSpec): string {
  if (d.op === 'log') return `ln(${d.a})`;
  return `${d.a} ${d.op === 'ratio' ? '÷' : '−'} ${d.b ?? ''}`;
}

/**
 * "Add calculated column": pick an operation and its columns from lists (nothing is typed as a
 * formula, so nothing is ever run as code), name it, add it. Below, the ones added, each
 * removable; and any that couldn't be made from this data.
 */
function CalculatedColumns({
  id,
  columns,
  derived,
  skipped,
  status,
  onStatus: setStatus,
  onAdd,
  onRemove,
}: {
  id: string;
  columns: readonly string[];
  derived: readonly DerivedSpec[];
  skipped: readonly { label: string; error: string }[];
  status: Status | null;
  onStatus: (status: Status | null) => void;
  onAdd: (spec: DerivedSpec) => string | null;
  onRemove: (index: number) => void;
}) {
  const [op, setOp] = useState<DerivedOp>('ratio');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [name, setName] = useState('');
  // A pick that's no longer a column (other data, a removed column) falls back to the first ones.
  const colA = columns.includes(a) ? a : (columns[0] ?? '');
  const colB = columns.includes(b) ? b : (columns[1] ?? columns[0] ?? '');
  const needsB = op !== 'log';
  const fallback = derivedLabel(op, colA, needsB ? colB : null);

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 font-semibold">Add calculated column</legend>
      <form
        className="flex flex-col gap-2"
        aria-describedby={`${id}-help`}
        onSubmit={(e) => {
          e.preventDefault();
          const label = name.trim() || fallback;
          const error = onAdd({ op, a: colA, b: needsB ? colB : null, label });
          if (error) {
            setStatus({ problem: true, text: error });
            return;
          }
          setName('');
          setStatus({
            problem: false,
            text: `Added "${label}". Tick it under features, or pick it as the target, to use it.`,
          });
        }}
      >
        <div className="flex flex-wrap gap-3">
          <label className="flex min-w-36 flex-1 flex-col gap-1 text-small">
            Operation
            <select
              className={`${field} text-body`}
              value={op}
              onChange={(e) => {
                const next = OPS.find((o) => o.op === e.target.value);
                if (next) setOp(next.op);
              }}
            >
              {OPS.map((o) => (
                <option key={o.op} value={o.op}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-36 flex-1 flex-col gap-1 text-small">
            Column A
            <select
              className={`${field} text-body`}
              value={colA}
              onChange={(e) => {
                setA(e.target.value);
              }}
            >
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          {needsB && (
            <label className="flex min-w-36 flex-1 flex-col gap-1 text-small">
              Column B
              <select
                className={`${field} text-body`}
                value={colB}
                onChange={(e) => {
                  setB(e.target.value);
                }}
              >
                {columns.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-small">
            Name
            <input
              className={`${field} text-body`}
              maxLength={MAX_DERIVED_LABEL}
              placeholder={fallback}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <Button kind="quiet" type="submit" disabled={columns.length === 0}>
            Add column
          </Button>
        </div>
        <p id={`${id}-help`} className="text-small text-ink-2">
          Left blank, the name is the one shown. A cell is blank where an input is blank, where B is
          0 for a ratio, or where A is 0 or less for a log.
        </p>
      </form>
      <div role="status" aria-live="polite">
        {status &&
          (status.problem ? (
            <Problem>{status.text}</Problem>
          ) : (
            <p className="text-pine">{status.text}</p>
          ))}
      </div>
      {skipped.length > 0 && (
        <Problem>
          Not made from this data: {skipped.map((k) => `${k.label} (${k.error})`).join('; ')}
        </Problem>
      )}
      {derived.length > 0 && (
        <ul
          aria-label="Calculated columns"
          className="divide-y divide-hairline rounded-xl bg-surface"
        >
          {derived.map((d, i) => (
            <li key={`${String(i)}:${d.label}`} className="flex items-center gap-3 px-4 py-1">
              <span className="flex min-w-0 flex-1 flex-col py-1">
                <span className="font-semibold break-words">{d.label}</span>
                {d.label !== recipeText(d) && (
                  <span className="text-small break-words text-ink-2">{recipeText(d)}</span>
                )}
              </span>
              <Button
                kind="subtle"
                aria-label={`Remove ${d.label}`}
                onClick={() => {
                  onRemove(i);
                  setStatus({ problem: false, text: `Removed "${d.label}".` });
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}

/** What auto-tune found, in a sentence or two. */
function tuneText(t: TuneResult): string {
  const split =
    t.scheme === 'leave-one-out'
      ? 'leave-one-out cross-validation'
      : t.scheme === 'blocked'
        ? `${String(t.folds)}-fold contiguous blocked cross-validation${
            t.purgeGap > 0 ? ` with a ${String(t.purgeGap)}-period purge gap` : ''
          }`
        : `${String(t.folds)}-fold random cross-validation`;
  const moved = t.oneSe && (t.alpha !== t.best.alpha || t.l1Ratio !== t.best.l1Ratio);
  const by = t.metric === 'rmse' ? 'lowest RMSE' : 'highest mean Spearman ρ';
  return `Best of ${String(t.scores.length)} pairs by ${split} on ${t.rowsUsed.toLocaleString('en-US')} rows, ${by}${
    moved ? `, then the 1-SE rule (best was alpha ${formatNumber(t.best.alpha)})` : ''
  }: alpha ${formatNumber(t.alpha)}, L1 ratio ${formatNumber(t.l1Ratio)}, cross-validated RMSE ${formatNumber(t.cvRmse)}${
    t.spearman === null ? '' : `, out-of-fold Spearman ρ ${t.spearman.toFixed(3)}`
  }${t.icir === null ? '' : ` (rank ICIR ${t.icir.toFixed(2)})`}.${
    t.converged ? '' : ' Some fits stopped before settling, so the scores are approximate.'
  }`;
}

/** A labelled checkbox with a line of help under it. */
function Toggle({
  label,
  help,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col">
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5 shrink-0 accent-cobalt"
          aria-describedby={`${id}-help`}
          checked={checked}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.checked);
          }}
        />
        <span className={disabled ? 'text-ink-2' : ''}>{label}</span>
      </label>
      <p id={`${id}-help`} className="pl-8 text-small text-ink-2">
        {help}
      </p>
    </div>
  );
}

/** A labelled select of fixed choices with a line of help. */
function Choice<T extends string>({
  label,
  help,
  value,
  options,
  disabled = false,
  onChange,
}: {
  label: string;
  help: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-semibold">
        {label}
      </label>
      <select
        id={id}
        className={field}
        aria-describedby={`${id}-help`}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const next = options.find((o) => o.value === e.target.value);
          if (next) onChange(next.value);
        }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <p id={`${id}-help`} className="text-small text-ink-2">
        {help}
      </p>
    </div>
  );
}

const NO_GROUP = '';

/**
 * "Advanced modeling & preprocessing": closed by default so the usual view stays short; its
 * summary says how many settings are changed, so they're never hidden by surprise.
 */
function AdvancedPanel({
  id,
  settings,
  halfLifeText,
  groupOptions,
  onChange,
  onHalfLife,
  changed,
}: {
  id: string;
  settings: Advanced;
  halfLifeText: string;
  groupOptions: readonly string[];
  onChange: (next: Advanced) => void;
  onHalfLife: (text: string) => void;
  changed: number;
}) {
  const set = (patch: Partial<Advanced>) => {
    onChange({ ...settings, ...patch });
  };
  const rank = settings.scaling === 'rank';
  const grouped = settings.group !== null;
  const groups = [...new Set(groupOptions)];
  return (
    <details className="flex flex-col gap-3 rounded-xl bg-surface px-4">
      <summary className="min-h-11 cursor-pointer content-center font-semibold">
        Advanced modeling & preprocessing
        {changed > 0 && (
          <span className="font-normal text-ink-2">
            {' '}
            ({changed} {changed === 1 ? 'setting' : 'settings'} changed)
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-6 pt-1 pb-4">
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-small font-semibold text-ink-2">Preprocessing</legend>
          <Choice<Scaling>
            label="Scaling"
            help="Rank normalize maps each feature to its rank, from −1 (lowest) to 1 (highest), so only order counts and extreme values can't dominate. Ranks are taken over every row with a value (within its period), held-out rows included, so cross-validated scores can come out a little optimistic."
            value={settings.scaling}
            options={[
              { value: 'standard', label: 'Standard (mean / SD)' },
              { value: 'rank', label: 'Rank normalize [-1, 1]' },
            ]}
            onChange={(scaling) => {
              set({ scaling });
            }}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-group`} className="font-semibold">
              Period / group column
            </label>
            <select
              id={`${id}-group`}
              className={field}
              aria-describedby={`${id}-group-help`}
              value={settings.group ?? NO_GROUP}
              onChange={(e) => {
                set({ group: e.target.value === NO_GROUP ? null : e.target.value });
              }}
            >
              <option value={NO_GROUP}>None</option>
              {groups.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
            <p id={`${id}-group-help`} className="text-small text-ink-2">
              Optional. Ranks are taken within each period or group, time decay counts in periods,
              and blocked folds split by period. Rows with it blank are left out.
            </p>
          </div>
          <Toggle
            label="Fill blank feature cells with 0 (the median rank)"
            help={
              rank
                ? 'Keeps rows with a blank feature instead of leaving them out.'
                : 'Only with rank normalize, where 0 is the median.'
            }
            checked={rank && settings.impute}
            disabled={!rank}
            onChange={(impute) => {
              set({ impute });
            }}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-small font-semibold text-ink-2">
            Row weights and limits
          </legend>
          <Toggle
            label="Huber robust weighting (2-pass)"
            help="Fits once, then refits with rows whose residual is beyond 1.345 robust standard deviations given less weight, so a few wild values pull less."
            checked={settings.huber}
            onChange={(huber) => {
              set({ huber });
            }}
          />
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-decay`} className="font-semibold">
              Time-decay half-life ({grouped ? 'periods' : 'rows'})
            </label>
            <input
              id={`${id}-decay`}
              inputMode="decimal"
              className={`${field} tabular w-28`}
              aria-describedby={`${id}-decay-help`}
              placeholder="Off"
              value={halfLifeText}
              onChange={(e) => {
                onHalfLife(e.target.value);
              }}
            />
            <p id={`${id}-decay-help`} className="text-small text-ink-2">
              Blank is off. Otherwise a row this many {grouped ? 'periods' : 'rows'} before the
              newest counts half as much; later rows are taken as newer.
            </p>
          </div>
          <Toggle
            label="Non-negative weights (w ≥ 0)"
            help="Every weight stays at 0 or above."
            checked={settings.nonNegative}
            onChange={(nonNegative) => {
              set({ nonNegative });
            }}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-3">
          <legend className="mb-1 text-small font-semibold text-ink-2">Auto-tune</legend>
          <Choice<CvMode>
            label="Cross-validation split"
            help="Random shuffles rows into 5 folds (the same way every time; leave-one-out under 15 rows). Blocked keeps runs of rows, or of periods, together, which suits rows in time order."
            value={settings.cv}
            options={[
              { value: 'random', label: 'Random K-fold' },
              { value: 'blocked', label: 'Contiguous blocked 5-fold' },
            ]}
            onChange={(cv) => {
              set({ cv });
            }}
          />
          <Choice<string>
            label="Purge gap (periods)"
            help={
              settings.cv === 'blocked' && grouped
                ? 'Leaves this many periods on each side of a test block out of training.'
                : 'Needs blocked folds and a period column.'
            }
            value={String(settings.purgeGap)}
            options={Array.from({ length: MAX_PURGE_GAP + 1 }, (_, g) => ({
              value: String(g),
              label: String(g),
            }))}
            disabled={settings.cv !== 'blocked' || !grouped}
            onChange={(g) => {
              set({ purgeGap: Number(g) });
            }}
          />
          <Choice<TuneMetric>
            label="Tune by"
            help="Spearman ranks predictions against actual values in each fold's held-out rows; the rank ICIR is its mean over its spread across folds."
            value={settings.metric}
            options={[
              { value: 'rmse', label: 'Lowest RMSE' },
              { value: 'spearman', label: 'Highest Spearman rank correlation' },
            ]}
            onChange={(metric) => {
              set({ metric });
            }}
          />
          <Toggle
            label="1-SE rule"
            help="Picks the largest alpha, at the best pair's L1 ratio, whose score is within one standard error of the best: a simpler model about as good."
            checked={settings.oneSe}
            onChange={(oneSe) => {
              set({ oneSe });
            }}
          />
        </fieldset>
      </div>
    </details>
  );
}

/** A badge beside a row label: outlined text in the rule's colour. */
function BadgeChip({ badge }: { badge: Badge }) {
  return (
    <span
      className={`ml-2 inline-block rounded-full border px-2 align-baseline text-small font-semibold ${
        badge.tone === 'pine' ? 'border-pine text-pine' : 'border-mulberry text-mulberry'
      }`}
    >
      {badge.label}
    </span>
  );
}

const BADGE_KINDS: readonly { kind: BadgeRule['kind']; label: string }[] = [
  { kind: 'top', label: 'Top N%' },
  { kind: 'bottom', label: 'Bottom N%' },
  { kind: 'gte', label: 'At least (≥)' },
  { kind: 'lte', label: 'At most (≤)' },
];

/**
 * "Badges": rules that label rows in the row table by their fitted value or residual. Closed by
 * default; the summary counts the rules. Saved with setups and kept on snapshots.
 */
function BadgeRules({
  rules,
  onChange,
}: {
  rules: readonly BadgeRule[];
  onChange: (rules: BadgeRule[]) => void;
}) {
  const id = useId();
  const [column, setColumn] = useState<BadgeRule['column']>('fitted');
  const [kind, setKind] = useState<BadgeRule['kind']>('top');
  const [valueText, setValueText] = useState('10');
  const [label, setLabel] = useState('');
  const [tone, setTone] = useState<BadgeRule['tone']>('pine');
  const [status, setStatus] = useState<Status | null>(null);
  const percentRule = kind === 'top' || kind === 'bottom';
  const labelled = (text: string) => `flex min-w-32 flex-1 flex-col gap-1 text-small ${text}`;

  return (
    <details className="flex flex-col gap-2 rounded-xl bg-surface px-4">
      <summary className="min-h-11 cursor-pointer content-center font-semibold">
        Badges
        {rules.length > 0 && (
          <span className="font-normal text-ink-2">
            {' '}
            ({rules.length} {rules.length === 1 ? 'rule' : 'rules'})
          </span>
        )}
      </summary>
      <div className="flex flex-col gap-3 pb-4">
        <p className="text-small text-ink-2">
          Label rows in the table below by their fitted value or residual: the top or bottom share
          of rows, or rows at or past a number. A row can carry several.
        </p>
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const rule: BadgeRule = { column, kind, value: parseDecimal(valueText), label, tone };
            const problem =
              rules.length >= MAX_BADGE_RULES
                ? `Up to ${String(MAX_BADGE_RULES)} badge rules. Remove one first.`
                : badgeRuleProblem(rule);
            if (problem) {
              setStatus({ problem: true, text: problem });
              return;
            }
            onChange([...rules, { ...rule, label: label.trim() }]);
            setLabel('');
            setStatus({
              problem: false,
              text: `Added "${label.trim()}": ${ruleText(rule, formatNumber)}.`,
            });
          }}
        >
          <div className="flex flex-wrap gap-3">
            <label className={labelled('')}>
              Column
              <select
                className={`${field} text-body`}
                value={column}
                onChange={(e) => {
                  setColumn(e.target.value === 'residual' ? 'residual' : 'fitted');
                }}
              >
                <option value="fitted">Fitted</option>
                <option value="residual">Residual</option>
              </select>
            </label>
            <label className={labelled('')}>
              Rule
              <select
                className={`${field} text-body`}
                value={kind}
                onChange={(e) => {
                  const next = BADGE_KINDS.find((k) => k.kind === e.target.value);
                  if (next) setKind(next.kind);
                }}
              >
                {BADGE_KINDS.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={labelled('')}>
              {percentRule ? 'N (%)' : 'Number'}
              <input
                inputMode="decimal"
                className={`${field} tabular text-body`}
                value={valueText}
                onChange={(e) => {
                  setValueText(e.target.value);
                }}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className={labelled('')}>
              Label
              <input
                className={`${field} text-body`}
                maxLength={MAX_BADGE_LABEL}
                value={label}
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
            </label>
            <label className={labelled('')}>
              Colour
              <select
                className={`${field} text-body`}
                value={tone}
                onChange={(e) => {
                  setTone(e.target.value === 'mulberry' ? 'mulberry' : 'pine');
                }}
              >
                <option value="pine">Pine</option>
                <option value="mulberry">Mulberry</option>
              </select>
            </label>
            <Button kind="quiet" type="submit">
              Add badge
            </Button>
          </div>
        </form>
        <div role="status" aria-live="polite" id={`${id}-status`}>
          {status &&
            (status.problem ? (
              <Problem>{status.text}</Problem>
            ) : (
              <p className="text-pine">{status.text}</p>
            ))}
        </div>
        {rules.length > 0 && (
          <ul aria-label="Badge rules" className="divide-y divide-hairline rounded-xl bg-mist">
            {rules.map((r, i) => (
              <li key={`${String(i)}:${r.label}`} className="flex items-center gap-3 px-4 py-1">
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1 py-1">
                  <BadgeChip badge={r} />
                  <span className="text-small text-ink-2">{ruleText(r, formatNumber)}</span>
                </span>
                <Button
                  kind="subtle"
                  aria-label={`Remove badge ${r.label}`}
                  onClick={() => {
                    onChange(rules.filter((_, k) => k !== i));
                    setStatus({ problem: false, text: `Removed "${r.label}".` });
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

/** What changed since the snapshot before: rank movers, badge changes, weight shifts. */
function SnapshotCompare({ later, earlier }: { later: Snapshot; earlier: Snapshot }) {
  const diff = compareSnapshots(later, earlier);
  const signed = (n: number) => (n > 0 ? `+${formatNumber(n)}` : formatNumber(n));
  return (
    <section
      aria-label={`Changes since ${earlier.label}`}
      className="flex flex-col gap-3 rounded-xl bg-mist p-4"
    >
      <p className="text-small text-ink-2">
        Since “{earlier.label}” ({savedAtText(earlier.savedAt)}):{' '}
        {diff.matched.toLocaleString('en-US')} rows in both, matched by name. Rank 1 is the highest
        fitted value, out of each run's own rows.
      </p>
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">Biggest rank movers</h3>
        {diff.movers.length === 0 ? (
          <p className="text-small text-ink-2">No row changed rank.</p>
        ) : (
          <ul aria-label="Biggest rank movers" className="flex flex-col gap-1 text-small">
            {diff.movers.map((m) => (
              <li key={m.label} className="flex justify-between gap-4">
                <span className="break-words">{m.label}</span>
                <span className="tabular shrink-0">
                  {m.before} → {m.after} (
                  {m.change > 0 ? `up ${String(m.change)}` : `down ${String(-m.change)}`})
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">Badge changes</h3>
        {diff.badgeChanges.length === 0 ? (
          <p className="text-small text-ink-2">No row took on or lost a badge.</p>
        ) : (
          <ul aria-label="Badge changes" className="flex flex-col gap-1 text-small">
            {diff.badgeChanges.map((c) => (
              <li key={c.label} className="flex justify-between gap-4">
                <span className="break-words">{c.label}</span>
                <span className="shrink-0 text-right">
                  {[
                    c.entered.length > 0 ? `now ${c.entered.join(', ')}` : '',
                    c.exited.length > 0 ? `no longer ${c.exited.join(', ')}` : '',
                  ]
                    .filter(Boolean)
                    .join('; ')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="font-semibold">Weight shifts (per SD)</h3>
        {diff.weightShifts.length === 0 ? (
          <p className="text-small text-ink-2">No weight changed.</p>
        ) : (
          <ul aria-label="Weight shifts" className="flex flex-col gap-1 text-small">
            {diff.weightShifts.map((w) => (
              <li key={w.feature} className="flex justify-between gap-4">
                <span className="break-words">{w.feature}</span>
                <span className="tabular shrink-0">
                  {w.before === null ? 'new' : formatNumber(w.before)} →{' '}
                  {w.after === null ? 'not used' : formatNumber(w.after)} ({signed(w.change)})
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** A snapshot's rows, with the badges it saved. */
function SnapshotRowTable({ snapshot }: { snapshot: Snapshot }) {
  const rows = snapshotRows(snapshot);
  return (
    <RowTable
      rows={rows}
      labelColumn={snapshot.labelColumn}
      badges={rows.map((r) => r.badges)}
      badgeLabels={snapshot.badgeRules.map((r) => r.label)}
    />
  );
}

/** A data row's tags (from an app table), as quiet outlined labels beside its name. */
function RowTags({ tags }: { tags: readonly string[] | undefined }) {
  if (!tags || tags.length === 0) return null;
  return (
    <>
      {tags.map((t) => (
        <span
          key={t}
          className="ml-2 inline-block rounded-full border border-ink-2 px-2 align-baseline text-small text-ink-2"
        >
          {t}
        </span>
      ))}
    </>
  );
}
