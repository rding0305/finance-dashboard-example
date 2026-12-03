/**
 * Runs the app's design M figures (src/lib/designM.ts) on real companies from the local research
 * cache and compares them with what the research code gives for the same inputs
 * (scripts/export_design_m_cases.py writes those). The shared cases in designM.fixture.json hold
 * the two to each other in the tests; this is the same check on real filings and prices, for
 * when either side is changed.
 *
 *   python scripts/export_design_m_cases.py
 *   npx tsx scripts/checkDesignM.ts
 *
 * Exits 1 when any figure differs. Prints counts and the first few differences, never a figure
 * about the household: these are public companies.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { cashProfit, designMFigures, withoutMiscounts, type Bar } from '../src/lib/designM.js';
import { DEFAULT_FACTOR_SETTINGS, factorScores } from '../src/lib/factorScore.js';
import type { FilingFacts } from '../src/lib/fundamentals.js';
import { marketFactorsSchema } from '../src/lib/marketFactors.js';

const factSchema = z.object({
  start: z.string().optional(),
  end: z.string(),
  val: z.number(),
  filed: z.string(),
  form: z.string().optional(),
});
const expectedSchema = z.object({
  cashProfitability: z.number().optional(),
  source: z.string().optional(),
  cashValue: z.number().optional(),
  netPayoutYield: z.number().optional(),
  residualMomentum: z.number().nullable().optional(),
});
const casesSchema = z.object({
  dates: z.array(z.string()),
  factors: marketFactorsSchema,
  cases: z.array(
    z.object({
      ticker: z.string(),
      bars: z.array(z.tuple([z.string(), z.number(), z.number(), z.number(), z.number()])),
      filings: z.record(z.string(), z.array(z.looseObject(factSchema.shape))),
      expected: z.record(z.string(), expectedSchema),
    }),
  ),
  /** Per date: every listed company's saved figures, and the test's score and rank for each. */
  rankings: z
    .record(
      z.string(),
      z.object({
        stocks: z.array(
          z.object({
            ticker: z.string(),
            sic: z.number().nullable(),
            figures: z.object({
              cashProfitability: z.number().nullable(),
              cashValue: z.number().nullable(),
              netPayoutYield: z.number().nullable(),
              residualMomentum: z.number().nullable(),
            }),
          }),
        ),
        expected: z.record(z.string(), z.object({ score: z.number(), rank: z.number() })),
      }),
    )
    .default({}),
});

/** Figures are stored to six decimal places, so they agree when they round the same. */
const TOLERANCE = 1.5e-6;
const FIGURES = ['cashProfitability', 'cashValue', 'netPayoutYield', 'residualMomentum'] as const;

const path = resolve(process.argv[2] ?? 'data/designs/app_cases.json');
const data = casesSchema.parse(JSON.parse(readFileSync(path, 'utf8')));

const say = (line: string) =>
  process.stdout.write(`${line}
`);

let compared = 0;
/** How many of each figure were a number on both sides: a check on nothing proves nothing. */
const numbers: Record<string, number> = {};
const differences: string[] = [];
for (const c of data.cases) {
  const bars: Bar[] = c.bars.map(([date, close, adjClose, divCash, splitFactor]) => ({
    date,
    close,
    adjClose,
    divCash,
    splitFactor,
  }));
  const filings: FilingFacts = Object.fromEntries(
    Object.entries(c.filings).map(([tag, facts]) => [
      tag,
      facts.map((f) => ({
        ...(f.start ? { start: f.start } : {}),
        end: f.end,
        val: f.val,
        filed: f.filed,
        ...(f.form ? { form: f.form } : {}),
      })),
    ]),
  );
  for (const [t, want] of Object.entries(c.expected)) {
    const got = designMFigures({ t, bars, filings, factors: data.factors });
    for (const figure of FIGURES) {
      const expected = want[figure] ?? null;
      const actual = got?.[figure] ?? null;
      compared++;
      const same =
        expected === null || actual === null
          ? expected === actual
          : Math.abs(expected - actual) <= TOLERANCE * Math.max(1, Math.abs(expected));
      if (expected !== null && actual !== null) numbers[figure] = (numbers[figure] ?? 0) + 1;
      if (!same) {
        differences.push(
          `${c.ticker} ${t} ${figure}: research ${String(expected)}, app ${String(actual)}`,
        );
      }
    }
    const source = cashProfit(withoutMiscounts(filings).facts, t)?.source ?? null;
    compared++;
    if ((want.source ?? null) !== source) {
      differences.push(
        `${c.ticker} ${t} source: research ${String(want.source)}, app ${String(source)}`,
      );
    }
  }
}

// The ranking: the app's score and rank from the research run's own figures, against the test's.
let ranked = 0;
for (const [day, r] of Object.entries(data.rankings)) {
  const { byTicker, scored } = factorScores(
    r.stocks.map((x) => ({
      ticker: x.ticker,
      figures: {
        sic: x.sic,
        designM: { asOf: day, ...x.figures, momentumMonth: null, momentumEstimatedMonths: 0 },
      },
    })),
    DEFAULT_FACTOR_SETTINGS,
  );
  const want = Object.keys(r.expected).length;
  if (scored !== want) {
    differences.push(`${day}: the test ranks ${String(want)} stocks, the app ${String(scored)}`);
  }
  for (const [ticker, expected] of Object.entries(r.expected)) {
    const got = byTicker.get(ticker);
    ranked++;
    if (got?.rank !== expected.rank || Math.abs((got.score ?? NaN) - expected.score) > 1e-9) {
      differences.push(
        `${ticker} ${day} rank: test #${String(expected.rank)} (${String(expected.score)}), app #${String(got?.rank)} (${String(got?.score)})`,
      );
    }
  }
}

say(
  `${String(data.cases.length)} companies, ${String(compared)} figures compared, ${String(differences.length)} different.`,
);
say(`${String(ranked)} ranks compared across ${String(Object.keys(data.rankings).length)} dates.`);
say(`Numbers on both sides: ${FIGURES.map((f) => `${f} ${String(numbers[f] ?? 0)}`).join(', ')}.`);
for (const line of differences.slice(0, 40)) say(`  ${line}`);
process.exit(differences.length > 0 ? 1 : 0);
