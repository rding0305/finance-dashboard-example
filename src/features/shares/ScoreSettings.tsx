/**
 * Score settings: the labels by rank, kept in this browser. The score itself is design M's and
 * has nothing to set: its four figures, their weights and the yearly review are fixed by the
 * test (docs/SATELLITE_SPEC.md), and are shown here so the rules are in one place. Changes to a
 * label apply as they're typed, once they make sense, and every Shares view (and the Regression
 * Explorer's watchlist table) reads the same settings.
 */
import { useId, useState } from 'react';
import {
  DEFAULT_FACTOR_SETTINGS,
  factorSettingsSchema,
  SIGNAL_NAMES,
  SIGNAL_WEIGHTS,
  SIGNALS,
  type FactorSettings,
} from '../../lib/factorScore';
import { GAIN_TIERS } from '../../lib/reviewRule';
import { useAppData } from '../../app/dataContext';
import { Button, Page, Problem } from '../../app/ui';
import { BackLink } from './BackLink';
import { useSharesModel } from './sharesModel';

const field = 'min-h-11 w-full rounded-lg border border-ink-2 bg-surface px-3 text-ink';

export function ScoreSettingsForm({
  settings,
  onChange,
}: {
  settings: FactorSettings;
  onChange: (next: FactorSettings) => void;
}) {
  const id = useId();
  const [labels, setLabels] = useState(() =>
    settings.labels.map((l) => ({ ...l, percent: String(l.percent) })),
  );
  const [problem, setProblem] = useState<string | null>(null);

  function apply(nextLabels: typeof labels) {
    setLabels(nextLabels);
    const parsed = factorSettingsSchema.safeParse({
      labels: nextLabels.map((l) => ({ ...l, percent: Number(l.percent) })),
    });
    if (!parsed.success) {
      setProblem('Give each label a name and a share above 0, up to 100.');
      return;
    }
    setProblem(null);
    onChange(parsed.data);
  }

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-small font-semibold text-ink-2">Labels by rank</legend>
        {labels.map((l, i) => (
          <div key={`${id}-${String(i)}`} className="flex flex-wrap items-end gap-3">
            <label className="flex w-28 flex-col gap-1 text-small">
              Label
              <input
                className={field}
                maxLength={20}
                value={l.label}
                onChange={(e) => {
                  apply(labels.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)));
                }}
              />
            </label>
            <label className="flex w-36 flex-col gap-1 text-small">
              Which
              <select
                className={field}
                value={l.kind}
                onChange={(e) => {
                  const kind = e.target.value === 'bottom' ? 'bottom' : 'top';
                  apply(labels.map((x, k) => (k === i ? { ...x, kind } : x)));
                }}
              >
                <option value="top">Top (highest)</option>
                <option value="bottom">Bottom (lowest)</option>
              </select>
            </label>
            <label className="flex w-24 flex-col gap-1 text-small">
              Share (%)
              <input
                inputMode="decimal"
                className={`${field} tabular`}
                value={l.percent}
                onChange={(e) => {
                  apply(labels.map((x, k) => (k === i ? { ...x, percent: e.target.value } : x)));
                }}
              />
            </label>
            <label className="flex w-32 flex-col gap-1 text-small">
              Colour
              <select
                className={field}
                value={l.tone}
                onChange={(e) => {
                  const tone = e.target.value === 'mulberry' ? 'mulberry' : 'pine';
                  apply(labels.map((x, k) => (k === i ? { ...x, tone } : x)));
                }}
              >
                <option value="pine">Pine</option>
                <option value="mulberry">Mulberry</option>
              </select>
            </label>
          </div>
        ))}
        <p className="text-small text-ink-2">
          Labels are your own cutoffs. On a stock you hold, the yearly review takes the place of
          bottom labels like Trim.
        </p>
      </fieldset>
      <div role="status" aria-live="polite">
        {problem && <Problem>{problem}</Problem>}
      </div>
      <Button
        kind="subtle"
        className="self-start"
        onClick={() => {
          apply(DEFAULT_FACTOR_SETTINGS.labels.map((x) => ({ ...x, percent: String(x.percent) })));
        }}
      >
        Reset to Buy top 12%, Trim bottom 50%
      </Button>
    </div>
  );
}

/** The parts of the score that aren't settings: the test fixed them. */
function FixedRules() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <h2 className="text-lead font-semibold">The score</h2>
        <p className="text-ink-2">
          Design M&apos;s four figures, each turned into a percentile across the ranked stocks (0
          lowest, 100 highest) and averaged at these weights. A stock needs all four to have a
          score. Financial companies are not ranked.
        </p>
        <dl className="flex flex-col rounded-xl bg-surface px-4 py-2">
          {SIGNALS.map((s) => (
            <div key={s} className="flex min-h-9 items-center justify-between gap-4">
              <dt>{SIGNAL_NAMES[s]}</dt>
              <dd className="tabular">{SIGNAL_WEIGHTS[s]}%</dd>
            </div>
          ))}
        </dl>
        <p className="text-small text-ink-2">
          The weights can&apos;t be changed: a different weight would be a different design from the
          one that was tested. The score ranks; it doesn&apos;t predict returns.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className="text-lead font-semibold">The yearly review, for stocks you hold</h2>
        <p className="text-ink-2">
          A stock you hold is reviewed once a year, in the month after the anniversary of your first
          purchase, at the month-end before it. It is flagged when its rank has fallen far enough
          for the gain on its long-term lots, or it has no score. Only long-term lots are listed to
          sell. Your Hold flag keeps it.
        </p>
        <dl className="flex flex-col rounded-xl bg-surface px-4 py-2">
          {GAIN_TIERS.map((t) => (
            <div key={t.line} className="flex min-h-9 items-center justify-between gap-4">
              <dt>{t.gain.charAt(0).toUpperCase() + t.gain.slice(1)}</dt>
              <dd className="text-right">
                {t === GAIN_TIERS[0] ? `Outside ${t.line}` : `In ${t.line}`}
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-small text-ink-2">
          The top half is the test&apos;s line. The two lines for larger gains come from the
          research report and were not in the test.
        </p>
      </div>
    </div>
  );
}

export function ScoreSettingsPage() {
  const { error } = useAppData();
  const { model } = useSharesModel();
  return (
    <Page title="Score settings">
      <div className="-mt-4">
        <BackLink />
      </div>
      {!model ? (
        error ? (
          <Problem>{error}</Problem>
        ) : (
          <p className="text-ink-2">Loading…</p>
        )
      ) : (
        <>
          <FixedRules />
          <div className="flex flex-col gap-2">
            <h2 className="text-lead font-semibold">Your labels</h2>
            <p className="text-ink-2">Kept in this browser on this device.</p>
            <ScoreSettingsForm settings={model.settings} onChange={model.setSettings} />
          </div>
        </>
      )}
    </Page>
  );
}
