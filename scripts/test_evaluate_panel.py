"""Offline tests for evaluate_panel.py on made-up panels whose answers are known:
python -m unittest scripts/test_evaluate_panel.py"""
from __future__ import annotations

import io
import math
import sys
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import evaluate_panel as ep  # noqa: E402

EY = "Earnings yield (%)"


def period_labels(n: int, start: int = 2016) -> list[str]:
    return [f"{start + k // 4}-Q{k % 4 + 1}" for k in range(n)]


def month_labels(n: int, start: int = 2016) -> list[str]:
    return [f"{start + k // 12}-{k % 12 + 1:02d}" for k in range(n)]


def figures_frame(rng: np.random.Generator, n: int) -> dict[str, np.ndarray]:
    return {
        "Return 12 to 1 months ago (%)": rng.normal(10, 20, n).round(2),
        "Volatility 1 year (%)": rng.uniform(15, 45, n).round(2),
        "Max drawdown 1 year (%)": rng.uniform(-40, -5, n).round(2),
        EY: rng.normal(5, 3, n).round(2),
        "Book-to-market": rng.uniform(0.1, 1.5, n).round(4),
        "FCF yield on EV (%)": rng.normal(4, 3, n).round(2),
        "Gross profitability (%)": rng.uniform(10, 60, n).round(2),
        "Asset growth 1 year (%)": rng.normal(8, 10, n).round(2),
    }


def with_scores(df: pd.DataFrame, by: str, ticker: str) -> pd.DataFrame:
    """The panel script's own Factor score and rank, as it writes them."""
    df = df.copy()
    df["Ticker"] = df[ticker]
    sc = ep.score_frame(df, dict(bhp.DEFAULT_WEIGHTS), "list", by=by)
    df["Factor score"] = sc["score"].map(lambda v: math.nan if math.isnan(v) else bhp.js_round(v * 10) / 10)
    df["Factor rank"] = sc["rank"]
    return df.drop(columns="Ticker") if ticker != "Ticker" else df


def synthetic_panel(stocks: int = 40, periods: int = 24, strength: float = 1.0,
                    seed: int = 1) -> pd.DataFrame:
    """Next quarter's target follows earnings yield's rank (plus noise); nothing else matters."""
    rng = np.random.default_rng(seed)
    parts = []
    for p in period_labels(periods):
        f = figures_frame(rng, stocks)
        ey_rank = pd.Series(f[EY]).rank(pct=True).to_numpy() - 0.5
        target = strength * ey_rank + rng.normal(0, 0.3, stocks)
        part = pd.DataFrame({"Row": [f"S{k:02d}_{p}" for k in range(stocks)], "Period": p,
                             "Sector": "Technology", **f})
        # The report's features: EP_Pos carries earnings yield's signal, the rest are noise.
        for c in bhp.FEATURES:
            part[c] = rng.normal(0, 1, stocks)
        part["EP_Pos"] = np.maximum(part[EY], 0) / 100
        part["Neg_E_Flag"] = (part[EY] < 0).astype(float)
        part["Neg_Vol252"] = -part["Volatility 1 year (%)"] / 100
        part[bhp.TARGET] = target
        parts.append(part)
    df = pd.concat(parts, ignore_index=True)
    df["_t"] = df["Row"].str.rsplit("_", n=1).str[0]
    return with_scores(df, "Period", "_t").drop(columns="_t")


def synthetic_monthly(stocks: int = 40, months: int = 72, seed: int = 2) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    parts = []
    for m in month_labels(months):
        f = figures_frame(rng, stocks)
        part = pd.DataFrame({"Ticker": [f"S{k:02d}" for k in range(stocks)], "Month": m,
                             "Sector": "Technology", **f})
        part[bhp.MONTHLY_TARGET] = rng.normal(0.01, 0.05, stocks)
        parts.append(part)
    df = with_scores(pd.concat(parts, ignore_index=True), "Month", "Ticker")
    return df[bhp.MONTHLY_COLUMNS]


def settings(**over) -> ep.Settings:
    base = dict(weights=dict(bhp.DEFAULT_WEIGHTS), rank_within="list", buy=12.0, trim=50.0,
                review_percent=50.0, review_checks=2, held_out=8, folds=5, purge=1, final=False)
    base.update(over)
    return ep.Settings(**base)


class Statistics(unittest.TestCase):
    def test_spearman_ranks_with_ties_and_needs_enough_stocks(self):
        x = np.arange(12, dtype=float)
        self.assertAlmostEqual(ep.spearman(x, x ** 3), 1.0)
        self.assertAlmostEqual(ep.spearman(x, -x), -1.0)
        y = np.array([1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], dtype=float)
        # Ties share their average rank, so this matches Pearson on the ranks.
        rx, ry = pd.Series(x).rank(), pd.Series(y).rank()
        self.assertAlmostEqual(ep.spearman(x, y), float(np.corrcoef(rx, ry)[0, 1]))
        x_gap = x.copy()
        x_gap[:3] = np.nan  # 9 pairs left: too few
        self.assertIsNone(ep.spearman(x_gap, y))
        self.assertIsNone(ep.spearman(x, np.ones(12)))  # no variation

    def test_summary_is_the_average_over_its_standard_error_one_value_per_quarter(self):
        s = ep.summarize(pd.Series([0.1, 0.0, 0.2, 0.1]))
        sd = float(np.std([0.1, 0.0, 0.2, 0.1], ddof=1))  # 0.0816
        self.assertEqual(s["quarters"], 4)
        self.assertAlmostEqual(s["mean"], 0.1)
        self.assertAlmostEqual(s["icir"], 0.1 / sd)
        self.assertAlmostEqual(s["t"], 0.1 / (sd / 2))
        self.assertAlmostEqual(s["positive"], 0.75)
        self.assertAlmostEqual(s["needed"], 2 * sd / 2)
        self.assertTrue(math.isnan(ep.summarize(pd.Series([0.1]))["t"]))

    def test_compare_pairs_quarters_both_have(self):
        a = pd.Series({"2016-Q1": 0.1, "2016-Q2": 0.2, "2016-Q3": 0.0})
        b = pd.Series({"2016-Q1": 0.0, "2016-Q2": 0.1, "2016-Q4": 0.5})
        c = ep.compare(a, b)
        self.assertEqual(c["periods"], 2)
        self.assertAlmostEqual(c["mean_diff"], 0.1)
        self.assertEqual(c["first_better"], 1.0)
        self.assertTrue(math.isnan(c["t"]))  # the two differences are equal: no spread

    def test_figures_where_lower_is_better_are_turned_and_big_asset_drops_left_out(self):
        df = pd.DataFrame({"Volatility 1 year (%)": [20.0, 30.0],
                           "Asset growth 1 year (%)": [-30.0, 5.0]})
        self.assertEqual(list(ep.oriented(df, "Volatility 1 year (%)", "vol1y", False)),
                         [-20.0, -30.0])
        ag = ep.oriented(df, "Asset growth 1 year (%)", "assetGrowth", False)
        self.assertTrue(math.isnan(ag.iloc[0]))  # below -25%: unranked, as in the app
        self.assertEqual(ag.iloc[1], -5.0)

    def test_label_counts_follow_the_app(self):
        # 9 scored: Buy top 12% covers ceil(1.08) = 2; Trim bottom 50% covers ceil(4.5) = 5.
        self.assertEqual([r for r in range(1, 10) if ep.in_top(r, 9, 12)], [1, 2])
        self.assertEqual([r for r in range(1, 10) if ep.in_bottom(r, 9, 50)], [5, 6, 7, 8, 9])


class Scores(unittest.TestCase):
    def test_scores_worked_out_again_match_the_panel_scripts(self):
        df = ep.prepare_panel(synthetic_panel(stocks=15, periods=3))
        sc = ep.score_frame(df, dict(bhp.DEFAULT_WEIGHTS), "list")
        rounded = sc["score"].map(lambda v: bhp.js_round(v * 10) / 10)
        self.assertTrue((rounded == df["Factor score"]).all())
        self.assertTrue((sc["rank"] == df["Factor rank"]).all())
        self.assertTrue((sc["scored"] == 15).all())

    def test_figures_go_back_to_the_apps_units(self):
        df = pd.DataFrame({c: [np.nan] for c in bhp.APP_COLUMNS})
        df[EY] = [3.45]
        df["Book-to-market"] = [0.3512]
        f = ep.figures_bps(df)[0]
        self.assertEqual(f["earningsYield"], 345)
        self.assertEqual(f["bookToMarket"], 3512)
        self.assertIsNone(f["vol1y"])


class SignalsOnAKnownPanel(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.panel = ep.prepare_panel(synthetic_panel())
        cls.res = ep.evaluate(cls.panel, ep.prepare_monthly(synthetic_monthly()), settings())

    def test_the_figure_that_drives_returns_has_a_strong_ic_and_others_dont(self):
        ey = self.res.dev.summaries[EY]
        self.assertGreater(ey["mean"], 0.5)
        self.assertGreater(ey["t"], 10)
        self.assertEqual(ey["quarters"], 16)  # 24 quarters, the last 8 locked
        self.assertLess(abs(self.res.dev.summaries["Book-to-market"]["mean"]), 0.15)

    def test_groups_run_from_top_to_bottom_for_a_score_that_works(self):
        df = self.panel
        scores = ep.score_frame(df, {"value": 100.0, "quality": 0.0, "momentum": 0.0,
                                     "lowVol": 0.0}, "list")
        g = ep.group_table(df, scores)
        self.assertEqual(len(g), 24)
        self.assertGreater(g["Top minus bottom"].mean(), 0)
        self.assertTrue(g["Top group turnover"].iloc[1:].between(0, 1).all())
        self.assertTrue(math.isnan(g["Top group turnover"].iloc[0]))

    def test_the_elastic_net_finds_the_figure_and_agrees_where_the_score_uses_it(self):
        app, research = self.res.models
        weights = dict((f, w) for f, _, w in app.weights)
        self.assertEqual(max(weights, key=lambda k: abs(weights[k])), EY)
        self.assertGreater(weights[EY], 0)
        self.assertIn(app.tuning.l1, ep.L1_RATIOS)
        self.assertGreater(app.tuning.mean_ic, 0.4)
        self.assertGreater(app.tuning.icir, 1)
        check = self.res.dev.models[app.short]
        self.assertGreater(check["vs_yours"]["mean_diff"], 0)  # yours dilutes it
        # The report's model finds the same signal through EP_Pos.
        rw = dict((f, w) for f, _, w in research.weights)
        self.assertEqual(max(rw, key=lambda k: abs(rw[k])), "EP_Pos")
        self.assertGreater(self.res.dev.summaries["EP_Pos"]["mean"], 0.4)

    def test_the_walk_forward_starts_after_three_years_and_uses_only_the_past(self):
        app = self.res.models[0]
        # 16 development quarters (2016-2019): 2016-2018 train 2019, less the 1-quarter gap.
        self.assertEqual(list(app.years["Year"]), [])  # 11 quarters before 2019: too few
        longer = ep.prepare_panel(synthetic_panel(periods=28))
        res = ep.evaluate(longer, None, settings(held_out=4))  # development 2016-2021
        years = res.models[0].years
        self.assertEqual(list(years["Year"]), ["2020", "2021"])
        self.assertEqual(list(years["Trained through"]), ["2019-Q3", "2020-Q3"])
        walk = res.dev.models[res.models[0].short]["walk"]
        self.assertEqual(walk["quarters"], 8)
        self.assertGreater(walk["mean"], 0.4)
        # Garbage in 2020's targets doesn't change what was predicted for 2020.
        spoiled = longer.copy()
        y2020 = spoiled["Period"].str.startswith("2020")
        spoiled.loc[y2020, bhp.TARGET] = 1e6
        X = ep.rank_matrix(longer[longer["Period"] < "2021"])
        p1, _ = ep.walk_forward(longer[longer["Period"] < "2021"].reset_index(drop=True), X, 5, 1)
        p2, _ = ep.walk_forward(spoiled[spoiled["Period"] < "2021"].reset_index(drop=True), X, 5, 1)
        np.testing.assert_allclose(p1.dropna(), p2.dropna())
        self.assertEqual(p1.notna().sum(), 4 * 40)

    def test_the_held_out_quarters_are_locked_until_final(self):
        # Garbage in the held-out quarters changes nothing in the development results.
        spoiled = self.panel.copy()
        late = spoiled["Period"] >= "2020-Q1"
        spoiled.loc[late, bhp.TARGET] = 1e6 * np.random.default_rng(9).normal(size=late.sum())
        spoiled.loc[late, EY] = -spoiled.loc[late, EY]
        res = ep.evaluate(ep.prepare_panel(spoiled), ep.prepare_monthly(synthetic_monthly()), settings())
        self.assertIsNone(res.held)
        self.assertEqual(res.dev.periods, self.res.dev.periods)
        self.assertEqual(res.dev.summaries, self.res.dev.summaries)
        self.assertEqual([m.weights for m in res.models], [m.weights for m in self.res.models])
        self.assertEqual(res.dev.rules, self.res.dev.rules)
        self.assertEqual(res.held_start_month, "2020-03")
        final = ep.evaluate(self.panel, ep.prepare_monthly(synthetic_monthly()), settings(final=True))
        self.assertEqual(final.held.periods, period_labels(24)[-8:])
        self.assertEqual(final.dev.summaries, self.res.dev.summaries)
        self.assertEqual(final.dev.models, self.res.dev.models)
        self.assertEqual(final.dev.rules, self.res.dev.rules)
        self.assertGreater(final.held.summaries[EY]["mean"], 0.5)
        self.assertEqual(set(final.held.models), {m.short for m in final.models})
        # The walk-forward reaches into the held-out years once they're open.
        self.assertEqual(list(final.models[0].years["Year"]), ["2020", "2021"])

    def test_too_short_a_panel_says_so(self):
        with self.assertRaises(ep.PanelError):
            ep.split_periods(period_labels(15), 8, 5)
        self.assertEqual(ep.quarter_end_month("2024-Q1"), "2024-03")


class SellRules(unittest.TestCase):
    """Ten stocks a month, so Buy (top 12%) is ranks 1-2 and the bottom 50% is ranks 6-10."""

    def monthly(self, ranks_x: list[float | None],
                fwd_x: float = 0.0) -> tuple[pd.DataFrame, pd.DataFrame]:
        """X's ranks month by month (None: no row), its return each month, and nine others."""
        rows = []
        months = month_labels(len(ranks_x))
        for k, (m, rx) in enumerate(zip(months, ranks_x)):
            others = [r for r in range(1, 11) if r != rx]
            if rx is not None:
                rows.append({"Ticker": "X", "Month": m, "rank": rx, ep.REL: 0.01 * (k + 1),
                             bhp.MONTHLY_TARGET: fwd_x})
            else:
                others = others[:9]  # X missing: nine others hold ranks 1-9
            for j, r in enumerate(others[:9]):
                rows.append({"Ticker": f"O{j}", "Month": m, "rank": r, ep.REL: 0.0,
                             bhp.MONTHLY_TARGET: 0.0})
        df = pd.DataFrame(rows)
        df["scored"] = df.groupby("Month")["rank"].transform("count")
        return df[["Ticker", "Month", ep.REL, bhp.MONTHLY_TARGET]], df[["rank", "scored"]]

    def trades_of_x(self, ranks, rule, fwd_x: float = 0.0):
        m, sc = self.monthly(ranks, fwd_x)
        sim = ep.simulate(m, sc, rule, 12)
        return [t for t in sim.trades if t["ticker"] == "X"], sim

    def test_review_sells_after_two_bottom_month_ends_in_a_row_and_buys_back_at_the_top(self):
        ranks = [1, 3, 7, 4, 8, 9, 1]
        trades, sim = self.trades_of_x(ranks, ep.Rule("Review", "review", 50, 2))
        self.assertEqual([(t["bought"], t["sold"]) for t in trades], [("2016-01", "2016-06")])
        self.assertEqual(trades[0]["months_held"], 5)
        self.assertEqual(trades[0]["ranks"], "2016-05 #8 of 10, 2016-06 #9 of 10")
        # X is bought again in July, the month it's back in the top 2.
        self.assertEqual(int(sim.months.loc[6, "Buys"]), 1 + 0)  # X; the others hold ranks 2-10

    def test_the_first_bottom_check_sells_at_once_and_leaving_the_top_sells_sooner(self):
        ranks = [1, 3, 7, 4, 8, 9, 1]
        first, _ = self.trades_of_x(ranks, ep.Rule("Trim", "review", 50, 1))
        self.assertEqual(first[0]["sold"], "2016-03")
        # Sold March: after-sale is X's average relative return for March, April and May.
        self.assertAlmostEqual(first[0]["after_sale"], (0.03 + 0.04 + 0.05) / 3)
        leave, _ = self.trades_of_x(ranks, ep.Rule("Leave", "leave-top"))
        self.assertEqual(leave[0]["sold"], "2016-02")
        never, sim = self.trades_of_x(ranks, ep.Rule("Never", "never"))
        self.assertEqual(never, [])
        self.assertTrue((sim.months["Holdings"] >= 1).all())

    def test_a_month_without_a_score_breaks_the_run_as_in_the_app(self):
        # Bottom in March, missing in April, bottom in May and June: sold in June, not May.
        trades, sim = self.trades_of_x([1, 3, 7, None, 8, 9], ep.Rule("Review", "review", 50, 2))
        self.assertEqual(trades[0]["sold"], "2016-06")
        # Still held in April, but with no row it adds nothing to April's return.
        self.assertEqual(sim.months.loc[3, "Return"], 0.0)

    def test_the_tax_aware_rule_keeps_a_young_gain_unless_it_falls_to_the_bottom_quarter(self):
        tax = ep.Rule("Tax", "review-tax", 50, 2)
        # Up 1% a month: Review fires in June on a 5-month gain, so the tax-aware rule keeps it.
        ranks = [1, 3, 7, 4, 6, 6, 6, 6]  # rank 6 of 10: bottom half, not bottom quarter
        review, _ = self.trades_of_x(ranks, ep.Rule("Review", "review", 50, 2), 0.01)
        self.assertEqual(review[0]["sold"], "2016-06")
        self.assertTrue(review[0]["short_term"])
        self.assertAlmostEqual(review[0]["gain"], 1.01 ** 5 - 1)
        kept, _ = self.trades_of_x(ranks, tax, 0.01)
        self.assertEqual(kept, [])
        # In the bottom 25% (ranks 9-10 of 10), it's sold anyway.
        deep, _ = self.trades_of_x([1, 3, 7, 4, 6, 9], tax, 0.01)
        self.assertEqual(deep[0]["sold"], "2016-06")
        # At a loss it sells as Review does.
        loss, _ = self.trades_of_x(ranks, tax, -0.01)
        self.assertEqual(loss[0]["sold"], "2016-06")
        self.assertFalse(loss[0]["short_term"])
        # Held 13 month-ends, a gain is long-term and sells as Review does.
        long_ranks = [1] + [3] * 12 + [7, 7]
        old, _ = self.trades_of_x(long_ranks, tax, 0.01)
        self.assertEqual(old[0]["months_held"], 14)
        self.assertFalse(old[0]["short_term"])

    def test_the_tax_aware_rule_waits_a_month_before_buying_back_a_loss(self):
        tax = ep.Rule("Tax", "review-tax", 50, 2)
        # Sold at a loss in March, back in the top in April and May: bought again in May.
        trades, sim = self.trades_of_x([1, 7, 8, 1, 1, 6, 6], tax, -0.01)
        self.assertEqual([t["sold"] for t in trades], ["2016-03", "2016-07"])
        self.assertEqual([t["bought"] for t in trades], ["2016-01", "2016-05"])
        review, _ = self.trades_of_x([1, 7, 8, 1, 1, 6, 6], ep.Rule("R", "review", 50, 2), -0.01)
        self.assertEqual(review[1]["bought"], "2016-04")  # plain Review buys straight back

    def test_summary_counts_trades_holding_and_the_review_comparison(self):
        m, sc = self.monthly([1, 3, 7, 4, 8, 9, 1, 2, 2, 2, 2, 2])
        review = ep.simulate(m, sc, ep.Rule("Review", "review", 50, 2), 12)
        never = ep.simulate(m, sc, ep.Rule("Never", "never"), 12)
        r = ep.rule_summary(review, lambda mo: True, review)
        self.assertIsNone(r["vs_review"])
        self.assertEqual(r["months"], 12)
        buys = int(review.months["Buys"].sum())
        sells = int(review.months["Sells"].sum())
        self.assertAlmostEqual(r["trades_per_year"], buys + sells)
        self.assertEqual(r["short_term_sales"], 0)  # flat prices: no gains
        n = ep.rule_summary(never, lambda mo: True, review)
        self.assertEqual(n["sales"], 0)
        self.assertEqual(n["vs_review"]["periods"], 12)


class BlankTargets(unittest.TestCase):
    """A stock listed under a year has no volatility, so no target. The real panel has a few."""

    @classmethod
    def setUpClass(cls):
        raw = synthetic_panel()
        cls.blank = raw["Row"].str.startswith(("S03_", "S17_")) & (raw["Period"] < "2017-Q1")
        raw.loc[cls.blank, bhp.TARGET] = np.nan
        cls.res = ep.evaluate(ep.prepare_panel(raw), None, settings())

    def test_the_elastic_net_still_fits_on_the_rows_that_have_one(self):
        self.assertGreater(int(self.blank.sum()), 0)
        for model in self.res.models:
            self.assertTrue(all(math.isfinite(w) for _, _, w in model.weights), model.name)
            self.assertTrue(math.isfinite(model.tuning.icir), model.name)
        app = self.res.models[0]
        weights = dict((f, w) for f, _, w in app.weights)
        self.assertEqual(max(weights, key=lambda k: abs(weights[k])), EY)
        self.assertGreater(self.res.dev.models[app.short]["ic"]["mean"], 0.4)

    def test_the_walk_forward_still_predicts(self):
        raw = synthetic_panel()
        raw.loc[self.blank, bhp.TARGET] = np.nan
        df = ep.prepare_panel(raw)
        pred, years = ep.walk_forward(df, ep.rank_matrix(df), 5, 1)
        self.assertFalse(years.empty)
        self.assertTrue(np.isfinite(years["Alpha"]).all())
        later = df["Period"] >= f"{years['Year'].iloc[0]}-Q1"
        self.assertTrue(np.isfinite(pred[later]).all())

    def test_the_report_says_how_many_were_left_out(self):
        self.assertEqual(self.res.no_target, int(self.blank.sum()))
        with tempfile.TemporaryDirectory() as tmpdir:
            report = ep.write_report(self.res, Path(tmpdir)).read_text(encoding="utf-8")
        self.assertIn(f"{self.res.no_target} of those stock-quarters have no target", report)
        self.assertNotIn("+nan", report)
        self.assertNotIn("ICIR n/a", report)

    def test_a_fit_ignores_rows_without_a_target(self):
        rng = np.random.default_rng(7)
        X = rng.normal(size=(60, 3))
        y = X @ np.array([1.0, 0.0, -1.0]) + rng.normal(0, 0.1, 60)
        with_blanks = y.copy()
        with_blanks[:10] = np.nan
        a, b = ep.prepare(X, with_blanks), ep.prepare(X[10:], y[10:])
        np.testing.assert_allclose(ep.solve(a, 0.1, 0.15), ep.solve(b, 0.1, 0.15))
        none = ep.prepare(X, np.full(60, np.nan))  # nothing to fit: no weights, not blanks
        np.testing.assert_array_equal(ep.solve(none, 0.1, 0.15), np.zeros(3))


class LargestAtTheTime(unittest.TestCase):
    """The same test among each quarter's largest stocks by market value."""

    @classmethod
    def setUpClass(cls):
        # Stocks S00..S19 are large throughout. S20..S39 are small, and among them the target
        # runs against earnings yield: the whole list's IC is dragged down, the large list's isn't.
        raw = synthetic_panel(stocks=40, periods=24)
        k = raw["Row"].str.slice(1, 3).astype(int)
        raw[bhp.SIZE_COLUMN] = np.where(k < 20, 1000.0 + k, 10.0 + k)
        small = k >= 20
        ey_rank = raw.loc[small].groupby("Period")[EY].rank(pct=True) - 0.5
        raw.loc[small, bhp.TARGET] = -2.0 * ey_rank
        raw.loc[raw["Row"].str.startswith("S05_"), bhp.SIZE_COLUMN] = np.nan  # no share count
        cls.raw = raw
        cls.res = ep.evaluate(ep.prepare_panel(raw), None, settings(largest=20))

    def test_each_quarter_keeps_its_largest_and_never_a_stock_without_a_value(self):
        df = ep.prepare_panel(self.raw)
        keep = ep.largest_then(df, 20)
        self.assertTrue((keep.groupby(df["Period"]).sum() == 20).all())
        self.assertFalse(keep[df["Ticker"] == "S05"].any())
        # S05 has no value, so the 20th place goes to the largest of the small stocks.
        self.assertEqual(set(df.loc[keep, "Ticker"]),
                         {f"S{k:02d}" for k in range(20) if k != 5} | {"S39"})

    def test_the_narrower_list_is_measured_beside_the_whole_one(self):
        whole, big = self.res.dev, self.res.dev.largest
        self.assertIsNotNone(big)
        self.assertEqual(self.res.largest_stocks, (20, 20, 20))
        self.assertEqual(self.res.no_size, 16)  # S05 in each of the 16 development quarters
        self.assertGreater(big.summaries[EY]["mean"], whole.summaries[EY]["mean"] + 0.3)
        self.assertGreater(big.summaries[EY]["mean"], 0.4)
        self.assertEqual(big.summaries[EY]["quarters"], 16)  # the held-out ones stay locked
        self.assertFalse(big.groups.empty)

    def test_the_report_and_the_csvs_carry_both_lists(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir)
            report = ep.write_report(self.res, out).read_text(encoding="utf-8")
            ep.write_tables(self.res, out)
            ic = pd.read_csv(out / "ic_by_quarter.csv")
            groups = pd.read_csv(out / "groups_by_quarter.csv")
        self.assertIn("### Among the 20 largest at the time", report)
        self.assertIn("| Signal | Whole list: average IC | t | Largest 20: average IC | t |", report)
        self.assertIn("| Buy minus Trim |", report)
        self.assertIn("| Gap in next-quarter return, a quarter | Whole list | Largest 20 |", report)
        self.assertIn("Market value counts the listed share class only", report)
        self.assertIn("16 stock-quarters have no market value", report)
        self.assertLess(report.index("### Among the 20 largest"), report.index("### Sell rules"))
        self.assertEqual(set(ic["List"]), {"Whole list", "Largest 20 then"})
        self.assertEqual(set(groups["List"]), {"Whole list", "Largest 20 then"})
        self.assertEqual(len(ic[ic["List"] == "Largest 20 then"]), 16)

    def test_a_panel_without_market_values_says_how_to_add_them(self):
        res = ep.evaluate(ep.prepare_panel(synthetic_panel()), None, settings())
        self.assertIsNone(res.dev.largest)
        self.assertTrue(any("no market values" in n for n in res.notes))
        with tempfile.TemporaryDirectory() as tmpdir:
            report = ep.write_report(res, Path(tmpdir)).read_text(encoding="utf-8")
        self.assertNotIn("largest at the time", report)
        self.assertIn("--offline is enough) to add them", report)

    def test_final_measures_the_held_out_quarters_on_both_lists_too(self):
        res = ep.evaluate(ep.prepare_panel(self.raw), None, settings(largest=20, final=True))
        self.assertIsNotNone(res.held.largest)
        self.assertEqual(res.held.largest.summaries[EY]["quarters"], 8)


class BothDirections(unittest.TestCase):
    def test_the_count_of_strong_signals_includes_ones_that_rank_the_wrong_way(self):
        w = ep.Window("Development", ["2016-Q1"])
        w.summaries = {name: {"t": t} for name, t in  # type: ignore[typeddict-item]
                       [("a", 2.4), ("b", -2.63), ("c", -3.2), ("d", 0.5), ("e", math.nan)]}
        line = ep.bars_line(w, ["a", "b", "c", "d", "e"])
        self.assertIn("5 tested: 1 at t = 2 or above and 2 at t = -2 or below", line)
        self.assertIn("1 beyond 3 either way", line)


class ElasticNet(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(4)
        self.X = rng.normal(size=(300, 4))
        self.y = self.X @ np.array([1.0, -0.5, 0.0, 0.2]) + rng.normal(0, 0.1, 300)

    def test_ridge_matches_its_closed_form(self):
        prep = ep.prepare(self.X, self.y)
        got = ep.solve(prep, 0.3, 0.0)
        want = np.linalg.solve(prep.gram + 0.3 * np.eye(4), prep.cov)
        np.testing.assert_allclose(got, want, atol=1e-8)

    def test_a_tiny_penalty_is_least_squares_and_the_top_alpha_zeroes_everything(self):
        prep = ep.prepare(self.X, self.y)
        ols = np.linalg.solve(prep.gram, prep.cov)
        np.testing.assert_allclose(ep.solve(prep, 1e-9, 0.5), ols, atol=1e-6)
        top = ep.alpha_grid(prep, 1.0)[0]
        np.testing.assert_allclose(ep.solve(prep, top, 1.0), 0, atol=1e-12)
        self.assertGreater(abs(ep.solve(prep, top * 0.9, 1.0)).max(), 0)
        # Predictions undo the standardizing.
        coef = ep.solve(prep, 1e-9, 0.5)
        resid = self.y - ep.predict(prep, coef, self.X)
        self.assertLess(resid.std(), 0.11)

    def test_a_constant_figure_gets_no_weight(self):
        X = self.X.copy()
        X[:, 2] = 7.0
        prep = ep.prepare(X, self.y)
        self.assertEqual(ep.solve(prep, 0.01, 0.5)[2], 0.0)

    def test_blocked_folds_keep_whole_blocks_and_a_gap_each_side(self):
        periods = period_labels(10)
        folds = ep.blocked_folds(periods, 5, 1)
        self.assertEqual([t for _, test in folds for t in test], periods)
        train, test = folds[2]
        self.assertEqual(test, periods[4:6])
        self.assertEqual(train, periods[:3] + periods[7:])
        self.assertEqual(ep.blocked_folds(periods, 5, 0)[0][0], periods[2:])

    def test_ranks_sit_between_minus_one_and_one_with_blanks_in_the_middle(self):
        df = pd.DataFrame({"Period": ["A"] * 3, **{c: [np.nan] * 3 for c in bhp.APP_COLUMNS}})
        df[EY] = [1.0, 5.0, np.nan]
        df["Volatility 1 year (%)"] = [10.0, 20.0, 30.0]
        X = ep.rank_matrix(df)
        cols = [c for c, _, _, _ in ep.FIGURES]
        self.assertEqual(list(X[:, cols.index(EY)]), [-1.0, 1.0, 0.0])
        self.assertEqual(list(X[:, cols.index("Volatility 1 year (%)")]), [1.0, 0.0, -1.0])


class CommandLine(unittest.TestCase):
    def run_cli(self, tmp: Path, *extra: str, monthly: bool = True) -> tuple[int, str, str]:
        synthetic_panel().to_csv(tmp / "panel.csv", index=False)
        if monthly:
            synthetic_monthly().to_csv(tmp / "monthly.csv", index=False)
        args = ep.parse_args(["--panel", str(tmp / "panel.csv"), "--monthly",
                              str(tmp / "monthly.csv"), "--out", str(tmp / "out"), *extra])
        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = ep.run(args)
        finally:
            sys.stdout, sys.stderr = old
        return code, out.getvalue(), err.getvalue()

    def test_writes_the_report_and_the_numbers_behind_it(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, out, _ = self.run_cli(tmp)
            self.assertEqual(code, 0)
            self.assertIn("locked", out)
            report = (tmp / "out" / "report.md").read_text(encoding="utf-8")
            self.assertIn("Locked: the last 8 quarters", report)
            self.assertNotIn("The held-out test", report)
            self.assertIn("matches the panel's own Factor score on 640 of 640 rows", report)
            self.assertIn("Review: bottom 50% at 2 month-ends in a row", report)
            self.assertIn("### The research report's ten features", report)
            self.assertIn("| EP_Pos |", report)
            self.assertIn("Tax-aware Review", report)
            self.assertIn("Elastic Net on the report's ten features", report)
            self.assertIn("beyond 3 either way", report)
            self.assertNotIn("have no target", report)  # every row here has one
            for name in ("ic_by_quarter.csv", "groups_by_quarter.csv", "sell_rules_by_month.csv",
                         "sales.csv", "elastic_net_grid.csv", "walk_forward_settings.csv"):
                self.assertTrue((tmp / "out" / name).exists(), name)
            ic = pd.read_csv(tmp / "out" / "ic_by_quarter.csv")
            self.assertEqual(set(ic["Window"]), {"Development"})
            self.assertLess(ic["Period"].max(), "2020-Q1")
            months = pd.read_csv(tmp / "out" / "sell_rules_by_month.csv")
            self.assertLess(months["Month"].max(), "2020-03")

    def test_final_opens_the_held_out_quarters(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, _, _ = self.run_cli(tmp, "--final")
            self.assertEqual(code, 0)
            report = (tmp / "out" / "report.md").read_text(encoding="utf-8")
            self.assertIn("The held-out test", report)
            self.assertIn("Held out quarters: 2020-Q1 to 2021-Q4 (8)", report)
            ic = pd.read_csv(tmp / "out" / "ic_by_quarter.csv")
            self.assertEqual(set(ic["Window"]), {"Development", "Held out"})

    def test_other_weights_are_scored_afresh_and_the_report_says_the_panel_differs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, _, _ = self.run_cli(tmp, "--weights", "25,25,25,25")
            self.assertEqual(code, 0)
            report = (tmp / "out" / "report.md").read_text(encoding="utf-8")
            self.assertIn("Your factor score (25/25/25/25)", report)
            self.assertIn("built with other --weights or --rank-within", report)

    def test_without_month_end_scores_the_sell_rules_are_skipped_with_a_note(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, _, _ = self.run_cli(tmp, monthly=False)
            self.assertEqual(code, 0)
            report = (tmp / "out" / "report.md").read_text(encoding="utf-8")
            self.assertIn("No month-end scores", report)
            self.assertFalse((tmp / "out" / "sales.csv").exists())

    def test_a_missing_or_old_panel_fails_with_what_to_do(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            args = Namespace(panel=str(tmp / "nope.csv"), monthly=str(tmp / "m.csv"),
                             out=str(tmp / "out"), final=False, held_out=8)
            err = io.StringIO()
            old, sys.stderr = sys.stderr, err
            try:
                self.assertEqual(ep.run(args), 2)
            finally:
                sys.stderr = old
            self.assertIn("Build it first", err.getvalue())
            synthetic_panel().drop(columns=[EY]).to_csv(tmp / "old.csv", index=False)
            with self.assertRaises(ep.PanelError) as cm:
                ep.load_panel(tmp / "old.csv")
            self.assertIn("Earnings yield (%)", str(cm.exception))

    def test_settings_outside_the_apps_limits_are_refused(self):
        for bad in (["--review-checks", "7"], ["--buy-percent", "0"], ["--weights", "1,2,3"],
                    ["--purge", "4"]):
            with self.subTest(bad), self.assertRaises(SystemExit):
                err = io.StringIO()
                old, sys.stderr = sys.stderr, err
                try:
                    ep.parse_args(bad)
                finally:
                    sys.stderr = old


if __name__ == "__main__":
    unittest.main()
