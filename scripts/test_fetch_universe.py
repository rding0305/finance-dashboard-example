"""Tests for fetch_universe.py: python -m unittest scripts/test_fetch_universe.py"""
from __future__ import annotations

import csv
import io
import os
import sys
import tempfile
import unittest
import zipfile
from argparse import Namespace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import build_universe as bu  # noqa: E402
import fetch_universe as fu  # noqa: E402


class FakeResponse:
    def __init__(self, status: int, body=None, content: bytes = b""):
        self.status_code, self.body, self.content = status, body, content

    def json(self):
        return self.body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


FRENCH_CSV = "\n".join(
    ["This file was created by CMPT_ME_BEME_RETS", "", ",Mkt-RF,SMB,HML,RF"]
    + [f"{1926 + k // 12}{k % 12 + 1:02d},  1.00,  -0.50,   0.25,   0.10" for k in range(1200)]
    + ["", " Annual Factors: January-December ", ",Mkt-RF,SMB,HML,RF", "  1927,  29.47,  -2.04,  -4.54,  3.12"]
)


def french_zip() -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("F-F_Research_Data_Factors.csv", FRENCH_CSV)
    return buf.getvalue()


def bars(first: str, last: str) -> list[dict]:
    return [{"date": f"{d}T00:00:00.000Z", "close": 10.0, "adjClose": 9.0, "splitFactor": 1.0}
            for d in (first, last)]


class FakeWeb:
    """The SEC, Tiingo and the French library, with every request recorded."""

    def __init__(self, prices: dict[str, list | None], tickers: dict | None = None):
        self.prices, self.tickers, self.calls = prices, tickers or {}, []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append((url, dict(headers or {}), dict(params or {})))
        if url.endswith("company_tickers.json"):
            return FakeResponse(200, self.tickers)
        if "/api/xbrl/companyfacts/" in url:
            return FakeResponse(200, {"cik": 1, "facts": {}})
        if "/submissions/" in url:
            return FakeResponse(200, {"sic": "2911"})
        if url == fu.FRENCH_URL:
            return FakeResponse(200, content=french_zip())
        if "api.tiingo.com/tiingo/daily/" in url:
            symbol = url.split("/daily/")[1].split("/")[0].upper()
            found = self.prices.get(symbol)
            return FakeResponse(404, {}) if found is None else FakeResponse(200, found)
        return FakeResponse(404, {})


UNIVERSE = [
    {"Year": 2012, "Rank": 1, "CIK": 1288776, "Name": "Google Inc.", "Ticker": "GOOGL",
     "Ticker from": "hand table, unchecked"},
    {"Year": 2016, "Rank": 1, "CIK": 1652044, "Name": "Alphabet Inc.", "Ticker": "GOOGL",
     "Ticker from": "SEC list"},
    {"Year": 2012, "Rank": 2, "CIK": 816284, "Name": "CELGENE CORPORATION", "Ticker": "CELG",
     "Ticker from": "hand table, unchecked"},
    {"Year": 2012, "Rank": 3, "CIK": 1105705, "Name": "TIME WARNER INC.", "Ticker": "TWX",
     "Ticker from": "hand table, unchecked"},
    {"Year": 2012, "Rank": 4, "CIK": 29915, "Name": "DOW CHEMICAL CO /DE/", "Ticker": "",
     "Ticker from": ""},
]


def write_universe(tmp: Path) -> Path:
    path = tmp / "universe.csv"
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=bu.COLUMNS)
        w.writeheader()
        for r in UNIVERSE:
            w.writerow({"Float ($M)": 1000, "As of": f"{r['Year']}-06-30", **r})
    return path


class Pieces(unittest.TestCase):
    def test_a_tickers_numbers_and_years_are_gathered_and_the_least_sure_source_shown(self):
        t = fu.by_ticker([{k: str(v) for k, v in r.items()} for r in UNIVERSE])
        self.assertEqual(set(t), {"GOOGL", "CELG", "TWX"})  # no ticker, no line
        self.assertEqual(t["GOOGL"]["ciks"], [1288776, 1652044])
        self.assertEqual(t["GOOGL"]["years"], [2012, 2016])
        self.assertEqual(t["GOOGL"]["from"], "hand table, unchecked")

    def test_only_the_monthly_rows_of_the_factor_file_are_read(self):
        rows = fu.parse_french(FRENCH_CSV)
        self.assertEqual(len(rows), 1200)
        self.assertEqual(rows["1926-01"], [1.0, -0.5, 0.25, 0.1])
        self.assertNotIn("1927", rows)


class CommandLine(unittest.TestCase):
    def run_cli(self, tmp: Path, web, **over):
        args = Namespace(universe=str(tmp / "universe.csv"), cache=str(tmp / "cache"),
                         out=str(tmp / "fetch.csv"), per_hour=40, benchmark="VOO", offline=False)
        for k, v in over.items():
            setattr(args, k, v)
        env = {"TIINGO_API_KEY": "k" * 40, "SEC_USER_AGENT": "Someone someone@example.com"}
        saved = {k: os.environ.get(k) for k in env}
        os.environ.update(env)
        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = fu.run(args, session=web, sleep=lambda s: None)
        finally:
            sys.stdout, sys.stderr = old
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        return code, out.getvalue(), err.getvalue()

    def test_it_fetches_in_hourly_instalments_and_says_what_needs_a_look(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            write_universe(tmp)
            web = FakeWeb({
                "GOOGL": bars("2008-06-02", "2026-11-27"),
                # Bought in 2019, but these prices stop in 2011: not the right series.
                "CELG": bars("2008-06-02", "2011-03-01"),
                "TWX": None,
                "VOO": bars("2010-09-09", "2026-11-27"),
            }, {"0": {"cik_str": 1652044, "ticker": "GOOGL"}})

            # Two price requests allowed this hour: the run stops and says when to come back.
            code, out, _ = self.run_cli(tmp, web, per_hour=2)
            self.assertEqual(code, 1)
            self.assertIn("SEC figures: 5 of 5 company numbers in the cache.", out)
            self.assertIn("Prices: 2 of 3 tickers in the cache.", out)
            self.assertIn("The hourly limit is reached: run this again after", out)
            cache = bhp.Cache(tmp / "cache")
            self.assertIsNotNone(cache.read("sec", "CIK0000816284.json"))
            self.assertIsNotNone(cache.read("sec", "submissions_CIK0001288776.json"))
            self.assertEqual(len(cache.read("french", fu.FRENCH_FILE)), 1200)
            # The key went in a header and the start date in the query, never the key in a URL.
            tiingo = [c for c in web.calls if "tiingo" in c[0]]
            self.assertTrue(all("k" * 40 not in url for url, _, _ in web.calls))
            self.assertEqual(tiingo[0][2], {"startDate": "2008-06-01"})
            self.assertEqual(tiingo[0][1]["Authorization"], "Token " + "k" * 40)

            # An hour on (a fresh allowance): the rest arrive, and nothing is asked for twice.
            cache.write([], "tiingo_requests.json")
            asked = len(web.calls)
            code, out, _ = self.run_cli(tmp, web)
            self.assertEqual(code, 0)
            self.assertIn("Prices: 3 of 3 tickers in the cache.", out)
            self.assertIn("The price source doesn't know 1: TWX.", out)
            self.assertIn("CELG (CELGENE CORPORATION): prices stop 2011-03-01, before its last "
                          "year on a list", out)
            self.assertIn("Everything on the list is fetched.", out)
            new = [c[0] for c in web.calls[asked:]]
            self.assertEqual(sum("tiingo" in u for u in new), 2)  # TWX and the benchmark
            self.assertFalse(any("companyfacts" in u or u == fu.FRENCH_URL for u in new))
            self.assertIsNotNone(cache.read(fu.LONG, "VOO.json"))
            # The watchlist panel's own price folder is untouched.
            self.assertEqual(list((tmp / "cache" / "tiingo").iterdir()), [])

            rows = {r["Ticker"]: r for r in csv.DictReader(
                (tmp / "fetch.csv").read_text(encoding="utf-8").splitlines())}
            self.assertEqual(list(next(iter(rows.values())).keys()), fu.SUMMARY_COLUMNS)
            self.assertEqual(rows["GOOGL"]["CIKs"], "1288776 1652044")
            self.assertEqual((rows["GOOGL"]["Prices from"], rows["GOOGL"]["Prices to"]),
                             ("2008-06-02", "2026-11-27"))
            self.assertIn("check it is this company", rows["GOOGL"]["Look at"])
            self.assertIn("doesn't know this ticker", rows["TWX"]["Look at"])

            # Offline: the summary again, with no requests at all.
            asked = len(web.calls)
            code, out, _ = self.run_cli(tmp, web, offline=True)
            self.assertEqual(code, 0)
            self.assertEqual(len(web.calls), asked)

    def test_it_says_what_is_missing_before_asking_anyone_anything(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            web = FakeWeb({})
            code, _, err = self.run_cli(tmp, web)
            self.assertEqual(code, 2)
            self.assertIn("build_universe.py", err)
            self.assertEqual(web.calls, [])


class KeepGoing(unittest.TestCase):
    def quiet(self, *argv, results):
        """main() with runs that return (or raise) each of `results` in turn."""
        waits: list[int] = []
        outcomes = iter(results)

        def run_once(args):
            r = next(outcomes)
            if isinstance(r, Exception):
                raise r
            return r

        out, err = io.StringIO(), io.StringIO()
        old = sys.stdout, sys.stderr
        sys.stdout, sys.stderr = out, err
        try:
            code = fu.main(list(argv), run_once=run_once, sleep=waits.append)
        finally:
            sys.stdout, sys.stderr = old
        return code, waits, out.getvalue(), err.getvalue()

    def test_every_waits_and_runs_again_until_nothing_is_left(self):
        code, waits, out, _ = self.quiet("--every", "63", results=[1, 1, 0])
        self.assertEqual(code, 0)
        self.assertEqual(waits, [63 * 60, 63 * 60])
        self.assertIn("Run 2 done. Waiting 63 minutes", out)

    def test_a_failed_run_is_tried_again_after_the_wait(self):
        code, waits, _, err = self.quiet("--every", "63", results=[RuntimeError("boom"), 0])
        self.assertEqual(code, 0)
        self.assertEqual(waits, [63 * 60])
        self.assertIn("Run 1 failed (RuntimeError: boom)", err)

    def test_without_every_it_runs_once_and_a_failure_is_not_hidden(self):
        code, waits, _, _ = self.quiet(results=[1])
        self.assertEqual((code, waits), (1, []))
        with self.assertRaises(RuntimeError):
            self.quiet(results=[RuntimeError("boom")])
        # A bad setting (no key, no universe file) stops at once, wait or no wait.
        code, waits, _, _ = self.quiet("--every", "63", results=[2])
        self.assertEqual((code, waits), (2, []))

    def test_the_wait_has_sensible_limits(self):
        with self.assertRaises(SystemExit):
            old = sys.stderr
            sys.stderr = io.StringIO()
            try:
                fu.parse_args(["--every", "1"])
            finally:
                sys.stderr = old


if __name__ == "__main__":
    unittest.main()
