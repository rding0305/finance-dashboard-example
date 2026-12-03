"""Tests for build_universe.py: python -m unittest scripts/test_build_universe.py"""
from __future__ import annotations

import csv
import io
import re
import sys
import tempfile
import unittest
from argparse import Namespace
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import build_universe as bu  # noqa: E402


class FakeResponse:
    def __init__(self, status: int, body):
        self.status_code, self.body = status, body

    def json(self):
        return self.body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


class FakeSec:
    """Frames by (tag, period), and the ticker list; anything else is a 404."""

    def __init__(self, frames: dict[tuple[str, str], list[dict]], tickers: dict):
        self.frames, self.tickers, self.calls = frames, tickers, []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append(url)
        if url.endswith("company_tickers.json"):
            return FakeResponse(200, self.tickers)
        m = re.search(r"/frames/[^/]+/([^/]+)/USD/(CY\d{4}Q\dI)\.json$", url)
        data = self.frames.get((m.group(1), m.group(2))) if m else None
        return FakeResponse(404, {}) if data is None else FakeResponse(200, {"data": data})


def fact(cik: int, name: str, end: str, val: float) -> dict:
    return {"accn": "x", "cik": cik, "entityName": name, "loc": "US-NY", "end": end, "val": val}


class Pieces(unittest.TestCase):
    def test_a_years_sizes_come_from_the_four_quarters_to_its_middle(self):
        self.assertEqual(bu.frame_periods(2015),
                         ["CY2014Q3I", "CY2014Q4I", "CY2015Q1I", "CY2015Q2I"])

    def test_last_years_list_is_complete_from_april(self):
        self.assertEqual(bu.last_complete_year(date(2026, 11, 29)), 2025)
        self.assertEqual(bu.last_complete_year(date(2026, 4, 1)), 2025)
        self.assertEqual(bu.last_complete_year(date(2026, 3, 31)), 2024)

    def test_each_company_keeps_its_latest_dated_fact(self):
        a = [(1, "A", "2014-12-31", 5.0), (2, "B", "2014-09-30", 7.0)]
        b = [(1, "A", "2015-06-30", 6.0)]
        self.assertEqual(bu.latest_per_company([a, b]),
                         {1: (1, "A", "2015-06-30", 6.0), 2: (2, "B", "2014-09-30", 7.0)})

    def test_a_float_is_doubted_when_it_is_out_of_all_proportion(self):
        # Nvidia in 2025: 28 times its assets, but its equity is a fiftieth of the float.
        self.assertIsNone(bu.plausible(4e12, 1.4e11, 8e10, [3e12]))
        self.assertEqual(bu.plausible(7e12, 1e12, 5e11, []), "above $6 trillion")
        self.assertEqual(bu.plausible(2.6e11, 5e7, 4e7, []), "over 100 times its total assets")
        # A small bank with three extra zeros, the same every year: 79 times its assets passes
        # the first test, and its own history agrees with it, but its equity is 1/700 of it.
        bank = bu.plausible(4.4e11, 5.6e9, 6.3e8, [3.9e11, 4.1e11])
        self.assertEqual(bank, "over 20 times its total assets, without equity of a hundredth of it")
        self.assertEqual(bu.plausible(1.5e11, 3.1e9, -2e8, []), bank)  # negative equity
        self.assertEqual(bu.plausible(1.5e11, 3.1e9, None, []), bank)  # none reported
        self.assertEqual(bu.plausible(4.4e11, 1e12, 1e11, [5e8, 6e8]),
                         "over 12 times its own float in the years around")
        # A Canadian company reporting in its own currency, or a trust: nothing in dollars.
        self.assertEqual(bu.plausible(8e10, None, None, [7e10]),
                         "no total assets in dollars to check it against")
        self.assertEqual(bu.plausible(0.0, 1e9, 1e9, []), "not above 0")

    def test_a_missing_year_borrows_the_nearest_one(self):
        f = lambda val: (1, "A", "2011-06-30", val)  # noqa: E731
        by_year = {2011: {1: f(5.0)}, 2012: {1: f(6.0)}, 2016: {1: f(9.0)}}
        self.assertEqual(bu.nearest(by_year, 1, 2011), 5.0)
        self.assertEqual(bu.nearest(by_year, 1, 2010), 5.0)  # tagged a year after the cover page
        self.assertEqual(bu.nearest(by_year, 1, 2013), 6.0)
        self.assertIsNone(bu.nearest(by_year, 1, 2020))  # more than three years away
        self.assertIsNone(bu.nearest(by_year, 2, 2011))

    def test_a_company_that_left_the_secs_list_gets_its_ticker_from_the_hand_table(self):
        self.assertEqual(bu.ticker_for(816284, {}), ("CELG", "hand table, unchecked"))
        self.assertEqual(bu.ticker_for(816284, {816284: "X"}), ("X", "SEC list"))
        # Left out on purpose: the old Dow Chemical's ticker now belongs to another company.
        self.assertEqual(bu.ticker_for(29915, {}), ("", ""))
        self.assertTrue(all(t == t.upper() and t for t in bu.KNOWN_TICKERS.values()))

    def test_the_first_ticker_in_the_secs_list_is_a_companys_own(self):
        current = bu.tickers_by_cik({
            "0": {"cik_str": 1652044, "ticker": "GOOGL"},
            "1": {"cik_str": 1652044, "ticker": "GOOG"},
            "2": {"cik_str": "bad", "ticker": "X"},
        })
        self.assertEqual(current, {1652044: "GOOGL"})
        self.assertEqual(bu.ticker_for(1652044, current), ("GOOGL", "SEC list"))
        # Exxon Mobil Corp's old number, which XOM filed under before it re-registered.
        self.assertEqual(bu.ticker_for(34088, current), ("XOM", "earlier SEC number"))
        self.assertEqual(bu.ticker_for(999, current), ("", ""))


class Lists(unittest.TestCase):
    def test_the_largest_believable_floats_make_the_list_and_big_mistakes_are_reported(self):
        f = lambda cik, val: (cik, f"C{cik}", "2015-06-30", val)  # noqa: E731
        floats = {
            2014: {1: f(1, 90.0), 2: f(2, 80.0), 3: f(3, 1.0)},
            2015: {1: f(1, 100.0), 2: f(2, 70.0), 3: f(3, 5000.0), 4: f(4, 75.0), 5: f(5, 1.0)},
        }
        # Company 5's float is doubtful too, but far too small to matter: not reported.
        assets = {2015: {1: f(1, 50.0), 2: f(2, 50.0), 3: f(3, 1000.0), 4: f(4, 0.1),
                         5: f(5, 0.001)}}
        lists, left_out = bu.build_lists(floats, assets, 2)
        self.assertEqual([x[0] for x in lists[2015]], [1, 2])
        # Company 3's float is 5,000 times last year's; company 4's is 750 times its assets.
        self.assertEqual({(y, x[0]): why for y, x, why in left_out if y == 2015}, {
            (2015, 3): "over 12 times its own float in the years around",
            (2015, 4): "over 100 times its total assets",
        })


class CommandLine(unittest.TestCase):
    def frames(self) -> dict[tuple[str, str], list[dict]]:
        out: dict[tuple[str, str], list[dict]] = {}
        for y in (2023, 2024, 2025):
            out[("EntityPublicFloat", f"CY{y}Q2I")] = [
                fact(1, "Alpha Corp", f"{y}-06-30", 300e9 + y),
                fact(2, "Beta Inc", f"{y}-06-30", 200e9),
                fact(3, "Gone Co", f"{y}-06-30", 150e9 if y < 2025 else 1e9),
                fact(4, "Small Co", f"{y}-06-30", 5e9),
                # Three extra zeros, every year: only its assets give it away.
                fact(5, "Typo Ltd", f"{y}-06-30", 900e9),
            ]
            # A September fiscal year: its float is dated in March.
            out[("EntityPublicFloat", f"CY{y}Q1I")] = [fact(6, "Fiscal Co", f"{y}-03-28", 250e9)]
            out[("Assets", f"CY{y}Q2I")] = [
                fact(1, "Alpha Corp", f"{y}-06-30", 400e9), fact(2, "Beta Inc", f"{y}-06-30", 90e9),
                fact(3, "Gone Co", f"{y}-06-30", 80e9), fact(4, "Small Co", f"{y}-06-30", 2e9),
                fact(5, "Typo Ltd", f"{y}-06-30", 1e9), fact(6, "Fiscal Co", f"{y}-06-30", 100e9),
            ]
        return out

    def run_cli(self, tmp: Path, session, *, offline=False, today=date(2026, 11, 29), size=3,
                first_year=2024, env="Alex Example alex@example.com"):
        args = Namespace(size=size, first_year=first_year, cache=str(tmp / "cache"),
                         out=str(tmp / "universe.csv"), offline=offline)
        import os
        old_env = os.environ.get("SEC_USER_AGENT")
        os.environ["SEC_USER_AGENT"] = env
        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = bu.run(args, session=session, today=today, sleep=lambda s: None)
        finally:
            sys.stdout, sys.stderr = old
            if old_env is None:
                os.environ.pop("SEC_USER_AGENT", None)
            else:
                os.environ["SEC_USER_AGENT"] = old_env
        return code, out.getvalue(), err.getvalue()

    def test_writes_each_years_largest_with_tickers_and_says_who_needs_one(self):
        tickers = {"0": {"cik_str": 1, "ticker": "ALFA"}, "1": {"cik_str": 2, "ticker": "BETA"},
                   "2": {"cik_str": 6, "ticker": "FISC"}, "3": {"cik_str": 4, "ticker": "SMAL"}}
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            session = FakeSec(self.frames(), tickers)
            code, out, _ = self.run_cli(tmp, session)
            self.assertEqual(code, 0)
            rows = list(csv.DictReader((tmp / "universe.csv").read_text(encoding="utf-8").splitlines()))
            self.assertEqual(list(rows[0].keys()), bu.COLUMNS)
            by_year = {y: [(r["Rank"], r["Name"], r["Ticker"]) for r in rows if r["Year"] == y]
                       for y in ("2024", "2025")}
            # 2024: Gone Co is still large. 2025: it has shrunk, and Beta takes third place.
            self.assertEqual(by_year["2024"], [("1", "Alpha Corp", "ALFA"), ("2", "Fiscal Co", "FISC"),
                                               ("3", "Beta Inc", "BETA")])
            self.assertEqual(by_year["2025"], by_year["2024"])
            self.assertEqual({r["As of"] for r in rows if r["Name"] == "Fiscal Co"},
                             {"2024-03-28", "2025-03-28"})
            self.assertEqual(rows[0]["Float ($M)"], "300000")
            self.assertIn("2 years (2024 to 2025), the 3 largest in each: 3 companies in all", out)
            self.assertIn("Typo Ltd (CIK 5): $900 billion, over 100 times its total assets", out)
            self.assertNotIn("have no ticker", out)
            # The SEC is told who is asking.
            self.assertTrue(any("frames/dei/EntityPublicFloat/USD/CY2024Q2I" in u for u in session.calls))

            # With four on the list, the company that has left the SEC's list is named.
            code, out, _ = self.run_cli(tmp, session, size=4)
            self.assertEqual(code, 0)
            self.assertIn("1 companies have no ticker", out)
            self.assertIn("Gone Co (CIK 3), last on the list in 2024", out)

            # Everything is cached: a second run needs no requests for frames that exist.
            asked = len(session.calls)
            code, _, _ = self.run_cli(tmp, FakeSec({}, {}), offline=True)
            self.assertEqual(code, 0)
            self.assertEqual(len(session.calls), asked)

    def test_a_year_still_arriving_is_left_out(self):
        frames = self.frames()
        # 2025's reports have barely started to arrive.
        frames[("EntityPublicFloat", "CY2025Q2I")] = frames[("EntityPublicFloat", "CY2025Q2I")][:1]
        del frames[("EntityPublicFloat", "CY2025Q1I")]
        with tempfile.TemporaryDirectory() as tmpdir:
            code, out, _ = self.run_cli(Path(tmpdir), FakeSec(frames, {}))
            self.assertEqual(code, 0)
            self.assertIn("1 years (2024 to 2024)", out)
            self.assertIn("Left out, too few companies reporting: 2025.", out)

    def test_it_needs_a_name_for_the_sec_and_says_when_there_is_nothing_to_write(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            code, _, err = self.run_cli(tmp, FakeSec({}, {}), env="no address")
            self.assertEqual(code, 2)
            self.assertIn("SEC_USER_AGENT", err)
            code, _, err = self.run_cli(tmp, FakeSec({}, {}), offline=True)
            self.assertEqual(code, 1)
            self.assertIn("nothing written", err)
            self.assertFalse((tmp / "universe.csv").exists())

    def test_the_command_line_refuses_years_and_sizes_it_cannot_do(self):
        for argv in (["--first-year", "2008"], ["--size", "5"]):
            with self.assertRaises(SystemExit):
                old = sys.stderr
                sys.stderr = io.StringIO()
                try:
                    bu.parse_args(argv)
                finally:
                    sys.stderr = old
        self.assertEqual(bu.parse_args([]).size, 150)


if __name__ == "__main__":
    unittest.main()
