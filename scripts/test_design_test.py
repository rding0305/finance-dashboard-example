"""Tests for design_test.py: python -m unittest scripts/test_design_test.py"""
from __future__ import annotations

import io
import math
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import design_signals as ds  # noqa: E402
import design_test as dt  # noqa: E402


def row(ticker: str, date: str, *, profit=0.1, value=0.05, payout=0.02, momentum=0.0,
        sector="Technology", on_list=1, financial=0, size=1000.0, **forward) -> dict:
    return {"Date": date, "Ticker": ticker, "Name": ticker, "CIKs": "1", "On list": on_list,
            "List rank": 1, "Stated float ($M)": size, "SIC": 3571, "Sector": sector,
            "Financial": financial, "Close": 10.0, "Market value ($M)": size,
            "Cash profitability": profit, "Cash value": value, "Net payout yield": payout,
            "Residual momentum": momentum, "Fwd 1Q": forward.get("q1"), "Fwd 4Q": forward.get("q4"),
            "Fwd 8Q": forward.get("q8"), "Prices ended": None}


def make(rows: list[dict], returns: dict[str, dict[str, float]], ended: set[str] = frozenset(),
         dividends: dict[str, float] | None = None) -> dt.Data:
    """Data from signal rows and each ticker's monthly total returns (no dividends unless given:
    then that much of each month's return is dividend)."""
    by: dict[str, dict[str, dict]] = {}
    for r in rows:
        by.setdefault(r["Date"][:7], {})[r["Ticker"]] = r
    monthly = {}
    for t, months in returns.items():
        d = (dividends or {}).get(t, 0.0)
        monthly[t] = {m: (r, r - d, d) for m, r in months.items()}
    return dt.Data(by, monthly, {t: max(m) for t, m in monthly.items() if m}, set(ended))


def months(start: str, n: int, r: float) -> dict[str, float]:
    return {ds.next_month(start, k): r for k in range(n)}


Q = dt.DESIGNS["Q"]


class Scores(unittest.TestCase):
    def test_percentiles_run_from_0_to_100_with_ties_sharing(self):
        self.assertEqual(dt.percentiles({"a": 1.0, "b": 2.0, "c": 3.0}), {"a": 0.0, "b": 50.0, "c": 100.0})
        self.assertEqual(dt.percentiles({"a": 1.0, "b": 1.0, "c": 3.0})["a"], 25.0)
        self.assertEqual(dt.percentiles({"a": 1.0}), {"a": 50.0})

    def test_a_design_score_is_the_weighted_percentile_and_needs_every_signal(self):
        pool = {"A": row("A", "2011-09-30", profit=0.3, value=0.01, payout=0.00),
                "B": row("B", "2011-09-30", profit=0.2, value=0.02, payout=0.01),
                "C": row("C", "2011-09-30", profit=0.1, value=0.03, payout=0.02),
                "D": row("D", "2011-09-30", profit=0.9, value=None, payout=0.05)}
        s = dt.design_scores(pool, Q)
        self.assertNotIn("D", s)  # no cash value: no score, though it still counts in the others
        # Profitability percentiles among A-D: A 66.7, B 33.3, C 0; value and payout among their own.
        self.assertAlmostEqual(s["A"], (50 * 200 / 3 + 25 * 0 + 25 * 0) / 100)
        self.assertAlmostEqual(s["C"], (50 * 0 + 25 * 100 + 25 * 200 / 3) / 100)
        self.assertEqual(dt.ranked({"x": 1.0, "b": 2.0, "a": 2.0}), ["a", "b", "x"])

    def test_the_pool_is_the_lists_non_financials_plus_what_is_held(self):
        rows = [row("A", "2011-09-30"), row("BANK", "2011-09-30", financial=1),
                row("OFF", "2011-09-30", on_list=0), row("HELDBANK", "2011-09-30", financial=1, on_list=0)]
        data = make(rows, {})
        self.assertEqual(set(dt.pool_at(data, "2011-09")), {"A"})
        self.assertEqual(set(dt.pool_at(data, "2011-09", {"OFF", "HELDBANK"})), {"A", "OFF"})


class Portfolio(unittest.TestCase):
    """Four stocks, two held. A and B lead at first; a year on, A has fallen to the bottom."""

    def data(self, **kw) -> dt.Data:
        rows = []
        for date, profits in (("2011-09-30", {"A": 0.4, "B": 0.3, "C": 0.2, "D": 0.1}),
                              ("2012-09-30", {"A": 0.1, "B": 0.4, "C": 0.3, "D": 0.2})):
            for t, p in profits.items():
                rows.append(row(t, date, profit=p, value=p, payout=p))
        returns = {"A": months("2011-09", 24, 0.01), "B": months("2011-09", 24, 0.02),
                   "C": months("2011-09", 24, 0.0), "D": months("2011-09", 24, 0.0),
                   "VOO": months("2011-09", 24, 0.005)}
        return make(rows, returns, **kw)

    RULES = dt.Rules(holdings=2, sector_cap=4)

    def test_it_buys_the_top_ranked_in_equal_amounts_and_sells_only_out_of_the_top_half(self):
        run = dt.simulate(self.data(), dt.design_ranker(Q), self.RULES, "2011-09", "2013-09")
        self.assertEqual(len(run.months), 24)
        year1 = 0.5 * 1.01 ** 12 + 0.5 * 1.02 ** 12
        self.assertAlmostEqual(run.values[11], year1)
        # A is rank 4 of 4 at the second review: sold. B is kept, untouched. C takes A's money.
        self.assertEqual([(p["Ticker"], p["Sold"], p["Why"]) for p in run.closed],
                         [("A", "2012-09", "out of the top half")])
        self.assertEqual({p["Ticker"] for p in run.open}, {"B", "C"})
        self.assertAlmostEqual(run.values[-1], 0.5 * 1.01 ** 12 * 1.0 + 0.5 * 1.02 ** 24)
        self.assertAlmostEqual(run.sold_value["2012-09"], 0.5 * 1.01 ** 12 / year1)
        self.assertEqual(run.unfilled, 0)

    def test_a_holding_in_the_top_half_is_kept_even_when_others_now_rank_above_it(self):
        data = self.data()
        data.rows["2012-09"]["A"]["Cash profitability"] = 0.35  # now second of four
        data.rows["2012-09"]["A"]["Cash value"] = 0.35
        data.rows["2012-09"]["A"]["Net payout yield"] = 0.35
        run = dt.simulate(data, dt.design_ranker(Q), self.RULES, "2011-09", "2013-09")
        self.assertEqual(run.closed, [])

    def test_the_sector_cap_skips_a_stock_that_would_be_one_too_many(self):
        data = self.data()
        data.rows["2011-09"]["C"]["Sector"] = "Energy"
        run = dt.simulate(data, dt.design_ranker(Q), dt.Rules(holdings=2, sector_cap=1),
                          "2011-09", "2012-09")
        self.assertEqual({p["Ticker"] for p in run.open}, {"A", "C"})  # B would be a second tech

    def test_a_company_whose_prices_end_is_cash_until_the_next_review(self):
        data = self.data(ended={"A"})
        data.monthly["A"] = {m: v for m, v in data.monthly["A"].items() if m <= "2012-02"}
        data.last_month["A"] = "2012-02"
        del data.rows["2012-09"]["A"]
        run = dt.simulate(data, dt.design_ranker(Q), self.RULES, "2011-09", "2013-09")
        self.assertEqual(run.cash_events[0]["Held as cash from"], "2012-03")
        a = next(p for p in run.closed if p["Ticker"] == "A")
        self.assertEqual((a["Sold"], a["Why"]), ("2012-09", "prices ended"))
        self.assertAlmostEqual(a["End value"], 0.5 * 1.01 ** 6)  # six months, then flat

    def test_tax_is_paid_on_gains_when_sold_and_on_the_rest_at_the_end(self):
        rules = dt.Rules(holdings=2, tax=0.15)
        run = dt.simulate(self.data(), dt.design_ranker(Q), rules, "2011-09", "2013-09")
        gain_a = 0.5 * 1.01 ** 12 - 0.5
        self.assertAlmostEqual(run.tax_paid, 0.15 * gain_a)
        c_start = 0.5 * 1.01 ** 12 - 0.15 * gain_a  # A's proceeds, less the tax, buy C
        b_end = 0.5 * 1.02 ** 24
        self.assertAlmostEqual(run.values[-1], b_end + c_start)
        self.assertAlmostEqual(run.final, b_end + c_start - 0.15 * (b_end - 0.5))

    def test_a_loss_is_carried_forward_against_later_gains(self):
        data = self.data()
        data.monthly["A"] = {m: (-0.02, -0.02, 0.0) for m in data.monthly["A"]}
        run = dt.simulate(data, dt.design_ranker(Q), dt.Rules(holdings=2, tax=0.15),
                          "2011-09", "2013-09")
        self.assertEqual(run.tax_paid, 0.0)
        loss = 0.5 - 0.5 * 0.98 ** 12
        b_gain = 0.5 * 1.02 ** 24 - 0.5
        self.assertAlmostEqual(run.final, run.values[-1] - 0.15 * (b_gain - loss))

    def test_dividends_are_taxed_in_the_year_and_raise_the_cost(self):
        data = self.data(dividends={"VOO": 0.002})
        values, after = dt.fund(data, "VOO", "2011-09", "2012-09", tax=0.15)
        monthly = 1 + 0.003 + 0.002 * 0.85
        self.assertAlmostEqual(values[-1], monthly ** 12)
        basis = 1 + sum(monthly ** k * 0.002 * 0.85 for k in range(12))
        self.assertAlmostEqual(after, monthly ** 12 - 0.15 * (monthly ** 12 - basis))
        before, same = dt.fund(data, "VOO", "2011-09", "2012-09")
        self.assertAlmostEqual(before[-1], 1.005 ** 12)
        self.assertAlmostEqual(same, before[-1])

    def test_harvesting_swaps_a_big_loser_for_the_best_in_its_sector(self):
        data = self.data()
        data.monthly["A"] = {m: (-0.06, -0.06, 0.0) for m in data.monthly["A"]}
        rules = dt.Rules(holdings=2, tax=0.15, harvest=True)
        run = dt.simulate(data, dt.design_ranker(Q), rules, "2011-09", "2012-09")
        swap = next(p for p in run.closed if p["Why"] == "loss harvested")
        # 0.94^3 = 0.83, under 85% of cost at the end of the third month.
        self.assertEqual((swap["Ticker"], swap["Sold"]), ("A", "2011-12"))
        self.assertIn("C", {p["Ticker"] for p in run.open})  # the best not held
        plain = dt.simulate(data, dt.design_ranker(Q), dt.Rules(holdings=2, tax=0.15),
                            "2011-09", "2012-09")
        self.assertGreater(run.final, plain.final)

    def test_neutral_stocks_earn_the_benchmark_instead(self):
        run = dt.simulate(self.data(), dt.design_ranker(Q), self.RULES, "2011-09", "2012-09",
                          neutral=frozenset({"B"}))
        self.assertAlmostEqual(run.values[-1], 0.5 * 1.01 ** 12 + 0.5 * 1.005 ** 12)

    def test_random_rankings_cover_the_same_stocks(self):
        data = self.data()
        data.rows["2011-09"]["D"]["Cash value"] = None  # the design can't score D
        seen = set()
        for seed in range(20):
            r = dt.simulate(data, dt.random_ranker(Q, np.random.default_rng(seed)),
                            dt.Rules(holdings=2), "2011-09", "2012-09")
            seen |= {p["Ticker"] for p in r.open}
        self.assertEqual(seen, {"A", "B", "C"})


class Measures(unittest.TestCase):
    def test_the_sceptical_view_moves_only_as_far_as_the_evidence_goes(self):
        before = 0.5 * (1 + math.erf(dt.PRIOR_MEAN / dt.PRIOR_SD / math.sqrt(2)))
        self.assertAlmostEqual(before, 0.297, places=3)
        self.assertAlmostEqual(dt.belief(0.02, 0.09, 1e-9), before, places=3)  # no years: no change
        five = dt.belief(0.02, 0.09, 5)
        self.assertTrue(before < five < 0.5)  # +2% a year for 5 years barely moves it
        self.assertGreater(dt.belief(0.02, 0.09, 500), 0.99)
        self.assertTrue(math.isnan(dt.belief(0.02, 0.0, 5)))

    def test_the_gap_and_its_range_come_from_whole_years(self):
        a = list(np.cumprod(np.full(36, 1.01)))
        b = list(np.cumprod(np.full(36, 1.005)))
        g = dt.gap_range(a, b, np.random.default_rng(1))
        self.assertEqual(g["years"], 3)
        self.assertAlmostEqual(g["mean"], 4 * (1.01 ** 3 - 1.005 ** 3), places=6)
        self.assertLessEqual(g["low"], g["mean"])
        self.assertAlmostEqual(dt.yearly(a, 36), 1.01 ** 12 - 1)
        self.assertAlmostEqual(dt.deepest_fall([1.1, 0.88, 1.0]), -0.2)

    def test_a_t_for_returns_that_share_months_is_cut_down(self):
        ics = pd.Series([0.05, 0.01, 0.04, 0.02, 0.06, 0.00, 0.03, 0.03])
        plain = dt.ep.summarize(ics)["t"]
        self.assertAlmostEqual(dt.overlap_t(ics, 1), plain)
        self.assertAlmostEqual(dt.overlap_t(ics, 4), plain / 2)
        self.assertAlmostEqual(dt.overlap_t(ics, 8), plain / math.sqrt(8))

    def test_there_are_108_declared_variants_and_one_is_the_registered_design(self):
        self.assertEqual(len(dt.VARIANTS), 108)
        self.assertEqual(sum(1 for v in dt.VARIANTS if v == dt.Rules()), 1)
        self.assertEqual(dt.variant_start("2011-09", dt.Rules(review_month=3)), "2012-03")


def synthetic(tmp: Path, skill: float, seed: int = 3) -> None:
    """60 companies in 6 sectors and 10 banks, 2011 to 2026. With skill, companies with higher
    cash profitability earn more each month."""
    rng = np.random.default_rng(seed)
    sectors = ["Technology", "Health care", "Industrials", "Energy", "Consumer staples", "Utilities"]
    names = [f"S{k:02d}" for k in range(60)] + [f"B{k:02d}" for k in range(10)]
    quality = {t: float(rng.uniform(0.02, 0.30)) for t in names}
    all_months = [ds.next_month("2010-09", k) for k in range(193)]  # to 2026-09
    market = {m: float(rng.normal(0.008, 0.035)) for m in all_months}
    rets = {t: {m: market[m] + skill * (quality[t] - 0.16) + float(rng.normal(0, 0.05))
                for m in all_months} for t in names}
    monthly = [{"Ticker": t, "Month": m, "Total return": r, "Price return": r - 0.001,
                "Dividend yield": 0.001, "Prices ended": ""}
               for t in names for m, r in rets[t].items()]
    monthly += [{"Ticker": "VOO", "Month": m, "Total return": r, "Price return": r - 0.001,
                 "Dividend yield": 0.001, "Prices ended": ""} for m, r in market.items()]

    def ahead(t: str, label: str, n: int) -> float | None:
        ms = [ds.next_month(label, k) for k in range(n)]
        return float(np.prod([1 + rets[t][m] for m in ms]) - 1) if all(m in rets[t] for m in ms) else None

    signals = []
    for label in [m for m in all_months if m[5:] in ("03", "06", "09", "12") and m >= "2011-03"]:
        day = {"03": "31", "06": "30", "09": "30", "12": "31"}[label[5:]]
        for k, t in enumerate(names):
            bank = t.startswith("B")
            signals.append({
                "Date": f"{label}-{day}", "Ticker": t, "Name": t, "CIKs": str(k), "On list": 1,
                "List rank": k + 1, "Stated float ($M)": 1000 + k, "SIC": 6021 if bank else 3571,
                "Sector": "Financials" if bank else sectors[k % 6], "Financial": int(bank),
                "Close": 10.0, "Market value ($M)": 1000.0 + 50 * k,
                "Cash profitability": quality[t] + float(rng.normal(0, 0.01)),
                "Cash value": float(rng.normal(0.05, 0.02)),
                "Net payout yield": float(rng.normal(0.02, 0.02)),
                "Residual momentum": float(rng.normal(0, 1)),
                "Fwd 1Q": ahead(t, label, 3), "Fwd 4Q": ahead(t, label, 12),
                "Fwd 8Q": ahead(t, label, 24), "Prices ended": "",
                "Cash profit from": ds.FROM_LINES,
            })
    tmp.mkdir(parents=True, exist_ok=True)
    pd.DataFrame(signals)[ds.SIGNAL_COLUMNS].to_csv(tmp / "signals.csv", index=False)
    pd.DataFrame(monthly)[ds.MONTHLY_COLUMNS].to_csv(tmp / "monthly.csv", index=False)


class TheLock(unittest.TestCase):
    def test_without_sealed_nothing_after_the_debugging_window_is_loaded(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            synthetic(tmp, 0.0)
            data = dt.load(tmp, sealed=False)
            self.assertEqual(max(data.rows), "2021-09")
            self.assertEqual(max(data.monthly["VOO"]), "2021-08")
            # A year ahead of September 2020 ends inside the window; of December 2020, past it.
            self.assertTrue(dt.has(data.rows["2020-09"]["S00"]["Fwd 4Q"]))
            self.assertFalse(dt.has(data.rows["2020-12"]["S00"]["Fwd 4Q"]))
            self.assertFalse(dt.has(data.rows["2019-12"]["S00"]["Fwd 8Q"]))
            opened = dt.load(tmp, sealed=True)
            self.assertEqual(max(opened.rows), "2026-09")
            self.assertEqual(max(opened.monthly["VOO"]), "2026-08")


class TheData(unittest.TestCase):
    def test_companies_with_a_figure_missing_are_named_with_their_years(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            synthetic(tmp, 0.0)
            sig = pd.read_csv(tmp / "signals.csv", dtype={"Ticker": str})
            gone = (sig["Ticker"] == "S03") & sig["Date"].str[:7].isin(["2012-09", "2013-09", "2024-09"])
            sig.loc[gone, "Cash value"] = None
            sig.to_csv(tmp / "signals.csv", index=False)
            self.assertEqual(dt.unscored(dt.load(tmp, sealed=False), dt.DEBUG),
                             [["S03", "cash value", "2012 2013"]])


class CommandLine(unittest.TestCase):
    def run_cli(self, tmp: Path, *extra: str) -> tuple[int, str, str]:
        args = dt.parse_args(["--dir", str(tmp), "--random", "40", *extra])
        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = dt.run(args)
        finally:
            sys.stdout, sys.stderr = old
        return code, out.getvalue(), err.getvalue()

    def test_a_score_that_works_is_found_and_the_sealed_window_stays_shut_until_asked(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            synthetic(tmp, skill=0.06)
            pd.DataFrame([
                {"Ticker": "S00", "Date": "2015-03-02", "Check": "one-day move", "Value": -0.4,
                 "Detail": "adjusted close 10.00 to 6.00"},
                {"Ticker": "S01", "Date": "2024-09-30", "Check": "size against stated float",
                 "Value": 9.0, "Detail": "price x shares $9.0B against stated $1.0B"},
                {"Ticker": "S02", "Date": "2012-09-17", "Check": "share count set aside",
                 "Value": 5e15, "Detail": "a count a million times too big"},
            ]).to_csv(tmp / "audit.csv", index=False)
            code, out, _ = self.run_cli(tmp)
            self.assertEqual(code, 0)
            self.assertIn("nothing dated after September 30, 2021 was read", out)
            report = (tmp / "report.md").read_text(encoding="utf-8")
            self.assertIn("The sealed window (September 2021 on) was not read", report)
            self.assertIn("## Debugging window", report)
            self.assertNotIn("## Sealed window", report)
            # The audit file is under the lock too, and its three checks are counted apart.
            self.assertIn("1 one-day price moves", report)
            self.assertIn("0 list dates", report)
            self.assertIn("1 impossible share counts set aside across 1 tickers", report)
            self.assertNotIn("S01 | 2024", report)
            self.assertNotIn("### The verdict", report)
            for heading in ("### What $1 became", "### Is the gap real, or noise?",
                            "### Was it the picking, or the list?", "### Signal by signal",
                            "### Top to bottom", "### Who carried it", "### Year by year",
                            "### Would small changes have mattered?", "### The tax edges",
                            "### What to believe afterwards", "## The data"):
                self.assertIn(heading, report)
            self.assertFalse((tmp / "sealed_runs.log").exists())
            values = pd.read_csv(tmp / "values_debug_Q.csv")
            self.assertEqual(values["Month end"].max(), "2021-09")
            self.assertEqual(len(values), 120)
            positions = pd.read_csv(tmp / "positions_debug_Q.csv")
            self.assertEqual(int((positions["Bought"] == "2011-09").sum()), 15)
            # Never more than 4 of the first 15 in one sector.
            first = positions[positions["Bought"] == "2011-09"]
            self.assertLessEqual(first["Sector"].value_counts().max(), 4)
            self.assertNotIn("Financials", set(positions["Sector"]))
            # The signal that drives returns has a clearly positive IC, and Q beats most
            # random portfolios.
            ics = pd.read_csv(tmp / "ic_by_quarter.csv")
            profit = ics[ics["Signal"] == "Cash profitability"]["Fwd 1Q"].mean()
            self.assertGreater(profit, 0.1)
            self.assertLess(ics["Quarter"].max(), "2021-09")
            variants = pd.read_csv(tmp / "variants_debug_Q.csv")
            self.assertEqual(len(variants), 108)
            self.assertGreater((variants["Gap"] > 0).mean(), 0.9)

            code, out, _ = self.run_cli(tmp, "--sealed")
            self.assertEqual(code, 0)
            self.assertIn("sealed run number 1", out)
            report = (tmp / "report.md").read_text(encoding="utf-8")
            self.assertIn("## Sealed window", report)
            self.assertIn("### The verdict", report)
            self.assertIn("**Design Q (no momentum): PASSES**", report)
            self.assertIn("Consistency: average IC on the debugging window above 0", report)
            log = (tmp / "sealed_runs.log").read_text(encoding="utf-8").splitlines()
            self.assertEqual(len(log), 2)
            self.assertIn("design Q", log[0])
            sealed = pd.read_csv(tmp / "values_sealed_Q.csv")
            self.assertEqual((sealed["Month end"].min(), sealed["Month end"].max()),
                             ("2021-10", "2026-09"))
            self.assertIn("first review at the end of 2021-09, returns to the end of 2026-09", report)
            # Opening it again is counted.
            code, out, _ = self.run_cli(tmp, "--sealed")
            self.assertIn("sealed run number 2", out)

    def test_a_score_with_nothing_in_it_does_not_pass(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            synthetic(tmp, skill=0.0, seed=11)
            code, _, _ = self.run_cli(tmp, "--sealed")
            self.assertEqual(code, 0)
            report = (tmp / "report.md").read_text(encoding="utf-8")
            self.assertIn("**Design Q (no momentum): does not pass**", report)
            self.assertIn("**Design M (with momentum): does not pass**", report)

    def test_it_says_what_to_run_first(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            code, _, err = self.run_cli(Path(tmpdir))
            self.assertEqual(code, 2)
            self.assertIn("design_signals.py", err)


if __name__ == "__main__":
    unittest.main()
