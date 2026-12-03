"""Tests for round_trips.py: python -m unittest scripts/test_round_trips.py"""
from __future__ import annotations

import io
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import evaluate_panel as ep  # noqa: E402
import round_trips as rt  # noqa: E402
from test_evaluate_panel import synthetic_monthly, synthetic_panel  # noqa: E402


def grid_of(score: list[list[float]], ret: list[list[float]], start: str = "2016-03",
            figures: int = 8) -> rt.Grid:
    """A grid from month x stock tables, months running on from `start`."""
    n, k = len(score), len(score[0])
    y, m = int(start[:4]), int(start[5:])
    months = []
    for _ in range(n):
        months.append(f"{y}-{m:02d}")
        y, m = (y + (m == 12), m % 12 + 1)
    r = np.array(ret, dtype=float)
    with np.errstate(invalid="ignore"):
        every = np.nan_to_num(np.nanmean(r, axis=1), nan=0.0)
    return rt.Grid(months, [f"S{j}" for j in range(k)], np.array(score, dtype=float), r,
                   np.full((n, k), figures), np.array([x[5:] in ("03", "06", "09", "12") for x in months]),
                   {"the list": every})


NAN = math.nan


class OneStock(unittest.TestCase):
    """Months 2016-03 .. : quarter-ends are rows 0, 3, 6, 9."""

    def test_it_buys_at_a_quarter_end_at_or_above_the_threshold_and_sells_below_the_exit(self):
        score = [[69], [90], [90], [70], [60], [30], [49], [80], [80], [80]]
        ret = [[0.5]] * 3 + [[0.10], [0.10], [-0.05]] + [[0.2]] * 4
        g = grid_of(score, ret)
        trades = rt.simulate(g, 70, rt.ExitRule("x", score_below=50))
        # Not at row 0 (69) nor at rows 1-2 (not quarter-ends): bought at row 3, sold at row 6.
        # The 30 at row 5 isn't a quarter-end, so it doesn't sell there.
        first = trades[0]
        self.assertEqual((first["entry"], first["exit"], first["reason"]), (3, 6, "score"))
        self.assertAlmostEqual(first["ret"], 1.1 * 1.1 * 0.95 - 1)
        # Bought back at the next quarter-end at 80, and still held at the end.
        self.assertEqual((trades[1]["entry"], trades[1]["exit"], trades[1]["reason"]), (9, 10, "open"))

    def test_a_score_exit_can_be_made_to_wait_four_quarters(self):
        score = [[80]] + [[10]] * 15
        g = grid_of(score, [[0.0]] * 16)
        soon = rt.simulate(g, 70, rt.ExitRule("x", score_below=50))
        late = rt.simulate(g, 70, rt.ExitRule("x", score_below=50, min_quarters=4))
        self.assertEqual(soon[0]["exit"], 3)  # the next quarter-end
        self.assertEqual(late[0]["exit"], 12)  # the fourth

    def test_a_quarter_without_a_score_keeps_the_position(self):
        score = [[80], [NAN], [NAN], [NAN], [NAN], [NAN], [40]]
        g = grid_of(score, [[0.0]] * 7)
        self.assertEqual(rt.simulate(g, 70, rt.ExitRule("x", score_below=50))[0]["exit"], 6)

    def test_price_stops_are_seen_at_month_ends_from_the_entry_or_from_the_peak(self):
        score = [[80]] * 8
        ret = [[0.50], [-0.25], [-0.10], [0.0], [0.0], [0.0], [0.0], [0.0]]
        g = grid_of(score, ret)
        # Up 50%, then down to +1.25%: 32.5% below the peak, but still above the entry price.
        peak = rt.simulate(g, 70, rt.ExitRule("x", stop=0.20, stop_from="peak"))
        self.assertEqual((peak[0]["exit"], peak[0]["reason"]), (2, "stop"))
        self.assertAlmostEqual(peak[0]["ret"], 1.5 * 0.75 - 1)
        entry = rt.simulate(g, 70, rt.ExitRule("x", stop=0.20, stop_from="entry"))
        self.assertEqual(entry[0]["reason"], "open")
        # Sold by the stop in month 2; not bought back that month, but at the next quarter-end.
        self.assertEqual(peak[1]["entry"], 3)

    def test_a_stock_sold_at_a_quarter_end_is_not_bought_back_the_same_month(self):
        score = [[80], [80], [80], [80], [80], [80], [80]]
        ret = [[-0.30]] + [[0.0]] * 6
        g = grid_of(score, ret)
        trades = rt.simulate(g, 70, rt.ExitRule("x", stop=0.20))
        self.assertEqual(trades[0]["exit"], 1)
        self.assertEqual(trades[1]["entry"], 3)


class Described(unittest.TestCase):
    def setUp(self):
        # Stock 0 is bought at 80, falls 30%, is sold on its score, then doubles.
        score = [[80, 10], [80, 10], [80, 10], [20, 10]] + [[20, 10]] * 12
        ret = [[-0.30, 0.10], [0.0, 0.10], [0.0, 0.10]] + [[1.0, 0.0]] + [[0.0, 0.0]] * 12
        self.grid = grid_of(score, ret, figures=6)
        self.rule = rt.ExitRule("Score below 50", score_below=50)
        self.pos = rt.describe(self.grid, rt.simulate(self.grid, 70, self.rule))

    def test_each_position_carries_its_own_months_benchmark_and_what_came_after(self):
        row = self.pos.iloc[0]
        self.assertEqual((row["Ticker"], row["Bought"], row["Sold"], row["Why sold"]),
                         ("S0", "2016-03", "2016-06", "score"))
        self.assertAlmostEqual(row["Return"], -0.30)
        # The list over the same three months: the two stocks' average, compounded.
        self.assertAlmostEqual(row["Return of the list"], 0.9 * 1.05 * 1.05 - 1)
        self.assertAlmostEqual(row["After the sale"], 1.0)
        self.assertEqual(row["Figures at entry"], 6)

    def test_the_summary_gives_what_was_asked_for(self):
        s = rt.summarize(self.pos, ["the list"])
        self.assertEqual((s["Completed"], s["Still held"]), (1, 0))
        self.assertEqual(s["Profitable"], 0.0)
        self.assertAlmostEqual(s["Median return"], -0.30)
        self.assertAlmostEqual(s["Quarters held"], 1.0)
        self.assertAlmostEqual(s["Worst"], -0.30)
        self.assertEqual(s["Lost over 20%"], 1)
        self.assertEqual(s["Beat the list"], 0.0)
        self.assertEqual(rt.summarize(pd.DataFrame(), ["the list"]), {"Completed": 0, "Still held": 0})

    def test_a_loser_is_read_from_what_happened_next_and_how_it_was_bought(self):
        tag = rt.loser_tag(self.pos.iloc[0], 79)
        self.assertIn("sold on a dip (rose +100% in the 12 months after)", tag)
        self.assertIn("bought on 6 of 8 figures", tag)
        self.assertIn("bought within 2 points of the threshold", tag)


class FastAndPlainAgree(unittest.TestCase):
    def test_the_luck_checks_fast_count_matches_the_plain_simulation(self):
        rng = np.random.default_rng(3)
        n, k = 60, 25
        score = rng.uniform(20, 90, size=(n, k))
        score[rng.random((n, k)) < 0.05] = np.nan
        ret = rng.normal(0.01, 0.08, size=(n, k))
        g = grid_of(score.tolist(), ret.tolist())
        cum = np.concatenate([[1.0], np.cumprod(1 + g.bench["the list"])])
        for x in (60.0, 75.0):
            for rule in rt.default_exits():
                trades = rt.simulate(g, x, rule)
                plain = (sum(1 for t in trades
                             if t["ret"] > rt.compound(g.bench["the list"], t["entry"], t["exit"])),
                         len(trades))
                self.assertEqual(rt.beat_counts(g, x, rule, g.score, cum), plain, (x, rule.name))


class LuckCheck(unittest.TestCase):
    def grid(self, skill: bool) -> rt.Grid:
        """Stocks with a steady score; with skill, the high scorers earn more each month."""
        rng = np.random.default_rng(5)
        n, k = 48, 150
        level = rng.uniform(30, 90, size=k)
        score = np.clip(level + rng.normal(0, 3, size=(n, k)), 0, 100)
        edge = (level - 60) / 30 * 0.02 if skill else np.zeros(k)
        ret = rng.normal(0.005, 0.04, size=(n, k)) + edge
        return grid_of(score.tolist(), ret.tolist())

    def test_scores_that_pick_winners_beat_borrowed_ones_and_empty_scores_do_not(self):
        exits = [rt.ExitRule("Score below 50", score_below=50)]
        _, good = rt.luck_check(self.grid(True), [70.0], exits, 100)
        self.assertGreater(good["real_best"], good["fake_best_typical"] + 0.15)
        self.assertLess(good["fake_at_least"], 0.05)
        _, none = rt.luck_check(self.grid(False), [70.0], exits, 100)
        self.assertGreater(none["fake_at_least"], 0.10)

    def test_borrowing_moves_whole_histories_between_companies(self):
        g = self.grid(False)
        swapped = rt.borrowed_scores(g, np.random.default_rng(1))
        self.assertEqual(sorted(swapped[0].tolist()), sorted(g.score[0].tolist()))
        j = int(np.where(swapped[0] == g.score[0, 0])[0][0])
        np.testing.assert_array_equal(swapped[:, j], g.score[:, 0])


class CommandLine(unittest.TestCase):
    def run_cli(self, tmp: Path, *extra: str) -> tuple[int, str, str]:
        synthetic_panel().to_csv(tmp / "panel.csv", index=False)
        synthetic_monthly().to_csv(tmp / "monthly.csv", index=False)
        args = rt.parse_args(["--panel", str(tmp / "panel.csv"), "--monthly", str(tmp / "monthly.csv"),
                              "--cache", str(tmp / "cache"), "--out", str(tmp / "out"),
                              "--shuffles", "20", *extra])
        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = rt.run(args)
        finally:
            sys.stdout, sys.stderr = old
        return code, out.getvalue(), err.getvalue()

    def test_writes_the_report_from_the_development_months_only(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, out, _ = self.run_cli(tmp, "--entries", "55,65")
            self.assertEqual(code, 0)
            # 24 quarters from 2016, the last 8 held out: nothing from 2020 on is read.
            self.assertIn("Development months 2016-01 to 2020-02; months from 2020-03 were not read", out)
            report = (tmp / "out" / "round_trips.md").read_text(encoding="utf-8")
            for heading in ("## Every combination", "## The luck check", "## Different dates",
                            "## Scores built on fewer figures", "## The biggest losers"):
                self.assertIn(heading, report)
            self.assertIn("22 combinations were tried", report)
            self.assertIn("| 55+ | Never sold | 0 |", report)
            self.assertIn("| 55+ | Score below 50 |", report)
            self.assertIn("The held-out quarters after them were not read", report)
            trades = pd.read_csv(tmp / "out" / "round_trips_trades.csv")
            self.assertLess(trades["Bought"].max(), "2020-03")
            self.assertTrue((trades["Sold"].dropna() < "2020-03").all())
            for name in ("round_trips_summary.csv", "round_trips_luck.csv"):
                self.assertTrue((tmp / "out" / name).exists(), name)
            # No index fund in the cache: the list is the only benchmark, and the run says so.
            self.assertIn("No prices for VOO in the cache", out)
            self.assertNotIn("Beat VOO", report)

    def test_an_index_fund_in_the_cache_becomes_the_yardstick(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            (tmp / "cache" / "tiingo").mkdir(parents=True)
            # Month-end closes rising 1% a month from the end of 2015.
            bars, close = [], 100.0
            for y in range(2015, 2021):
                for m in range(1, 13):
                    d = bhp.month_end(y, m)
                    while d.weekday() >= 5:
                        d = d.replace(day=d.day - 1)
                    close *= 1.01
                    bars.append({"date": f"{d.isoformat()}T00:00:00.000Z", "close": close,
                                 "adjClose": close, "splitFactor": 1.0})
            (tmp / "cache" / "tiingo" / "VOO.json").write_text(json.dumps(bars), encoding="utf-8")
            code, out, _ = self.run_cli(tmp, "--entries", "55")
            self.assertEqual(code, 0)
            self.assertNotIn("No prices for VOO", out)
            report = (tmp / "out" / "round_trips.md").read_text(encoding="utf-8")
            self.assertIn("Beat VOO", report)
            self.assertIn("VOO is the fair yardstick", report)
            trades = pd.read_csv(tmp / "out" / "round_trips_trades.csv")
            row = trades.iloc[0]
            self.assertAlmostEqual(row["Return of VOO"], 1.01 ** row["Months held"] - 1, places=6)

    def test_other_sell_thresholds_can_be_asked_for(self):
        names = [r.name for r in rt.default_exits([30.0, 35.0])]
        self.assertEqual(names[:4], ["Score below 30", "Score below 35",
                                     "Score below 30, after at least 4 quarters",
                                     "Score below 35, after at least 4 quarters"])
        self.assertEqual(names[-1], "Never sold")
        self.assertEqual(rt.parse_args(["--exit-scores", "35,30"]).exit_scores, [30.0, 35.0])

    def test_there_is_no_way_to_open_the_held_out_quarters(self):
        with self.assertRaises(SystemExit):
            old = sys.stderr
            sys.stderr = io.StringIO()
            try:
                rt.parse_args(["--final"])
            finally:
                sys.stderr = old

    def test_a_missing_file_says_what_to_do(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            args = rt.parse_args(["--panel", str(tmp / "none.csv"), "--out", str(tmp / "out")])
            err = io.StringIO()
            old, sys.stderr = sys.stderr, err
            try:
                self.assertEqual(rt.run(args), 2)
            finally:
                sys.stderr = old
            self.assertIn("build_historical_panel.py", err.getvalue())


class MainReport(unittest.TestCase):
    def test_the_evaluation_counts_round_trips_against_the_list_and_an_index_fund(self):
        monthly = ep.prepare_monthly(synthetic_monthly())
        months = sorted(monthly["Month"].unique())
        fund = pd.Series({m: 0.01 for m in months})
        res = ep.evaluate(ep.prepare_panel(synthetic_panel()), monthly,
                          ep.Settings(weights=dict(bhp.DEFAULT_WEIGHTS), rank_within="list",
                                      buy=12.0, trim=50.0, review_percent=50.0, review_checks=2,
                                      held_out=8, folds=5, purge=1, final=False), {"VOO": fund})
        review = next(iter(res.dev.round_trips.values()))
        sim = res.sims[0]
        sold = [t for t in sim.trades if t["sold"] < res.held_start_month]
        self.assertEqual(review["trips"], len(sold))
        self.assertAlmostEqual(review["profitable"], float(np.mean([t["gain"] > 0 for t in sold])))
        self.assertEqual(set(review["benches"]), {"The list", "VOO"})
        # A fund that gains 1% every month is always in profit.
        self.assertEqual(review["benches"]["VOO"]["profitable"], 1.0)
        with tempfile.TemporaryDirectory() as tmpdir:
            report = ep.write_report(res, Path(tmpdir)).read_text(encoding="utf-8")
        self.assertIn("### Round trips: bought at the Buy label, sold by the rule", report)
        self.assertIn("| Rule | Round trips | Ended in profit | Median gain |", report)
        self.assertIn("VOO, same months: in profit | Beat VOO |", report)
        self.assertIn("Beat the list", report)


if __name__ == "__main__":
    unittest.main()
