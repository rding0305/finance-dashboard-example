"""Offline tests for build_historical_panel.py (no network): python -m unittest scripts/test_build_historical_panel.py"""
from __future__ import annotations

import csv
import io
import json
import math
import re
import sys
import tempfile
import unittest
from argparse import Namespace
from datetime import date, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402


def trading_days(start: date, n: int) -> list[date]:
    days, d = [], start
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d += timedelta(days=1)
    return days


def bars_for(days: list[date], adj: list[float], close: list[float] | None = None, splits=None):
    close = close or adj
    return [
        {
            "date": f"{d.isoformat()}T00:00:00.000Z",
            "close": c,
            "adjClose": a,
            "divCash": 0,
            "splitFactor": (splits or {}).get(d, 1),
        }
        for d, a, c in zip(days, adj, close)
    ]


def fact(val, end, filed, start=None, form="10-Q"):
    f = {"end": end, "val": val, "filed": filed, "form": form}
    if start:
        f["start"] = start
    return f


class TickersAndDates(unittest.TestCase):
    def test_reads_the_app_csv_or_a_plain_list(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "w.csv"
            p.write_text("Ticker,Name,Close\nBNKA,Northwind Bank,140\nbrk.b,Berkshire,1\nBNKA,dup,1\n",
                         encoding="utf-8")
            self.assertEqual(bhp.read_tickers(p), ["BNKA", "BRK.B"])
            p.write_text("voo, avuv\nnvda 1bad\n", encoding="utf-8")
            self.assertEqual(bhp.read_tickers(p), ["VOO", "AVUV", "NVDA"])

    def test_quarters_end_on_calendar_quarter_ends(self):
        self.assertEqual(bhp.quarter_end(2016, 1), date(2016, 3, 31))
        self.assertEqual(bhp.quarter_end(2016, 4), date(2016, 12, 31))
        qs = bhp.quarters((2016, 1), date(2016, 12, 30))
        self.assertEqual(qs, [(2016, 1), (2016, 2), (2016, 3)])
        self.assertEqual(bhp.period_label(2016, 3), "2016-Q3")

    def test_filings_count_two_business_days_before_quarter_end(self):
        # 2026-03-31 is a Tuesday: two business days before is Friday 2026-03-27.
        self.assertEqual(bhp.filing_cutoff(date(2026, 3, 31)), date(2026, 3, 27))
        # 2016-06-30 is a Thursday: Tuesday 2016-06-28.
        self.assertEqual(bhp.filing_cutoff(date(2016, 6, 30)), date(2016, 6, 28))


class PointInTime(unittest.TestCase):
    def test_a_fact_filed_after_the_cutoff_is_unknown_and_a_later_restatement_waits(self):
        facts = [
            fact(100, "2025-12-31", "2026-02-10", start="2025-01-01", form="10-K"),
            fact(130, "2025-12-31", "2026-05-01", start="2025-01-01", form="10-K/A"),  # restated later
            fact(999, "2025-12-31", "2026-01-15", start="2025-01-01", form="8-K"),  # not a report
        ]
        known = bhp.known_facts(facts, date(2026, 3, 31), bhp.filing_cutoff(date(2026, 3, 31)))
        self.assertEqual([f["val"] for f in known], [100])
        known_later = bhp.known_facts(facts, date(2026, 6, 30), bhp.filing_cutoff(date(2026, 6, 30)))
        self.assertEqual([f["val"] for f in known_later], [130])

    def test_twelve_months_from_year_to_date_figures(self):
        facts = [
            fact(1000, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K"),
            fact(700, "2025-09-30", "2025-10-30", start="2025-01-01"),
            fact(900, "2026-09-30", "2026-10-30", start="2026-01-01"),
        ]
        self.assertEqual(bhp.ttm(facts, date(2026, 12, 31)), 1000 + 900 - 700)
        self.assertIsNone(bhp.ttm(facts[:1] + facts[2:], date(2026, 12, 31)))  # no year before
        self.assertIsNone(bhp.ttm(facts[:1], date(2026, 9, 30)))  # stale

    def test_filing_features_use_only_what_was_filed_by_the_cutoff(self):
        company = {
            "dei:EntityCommonStockSharesOutstanding": [fact(100, "2026-04-20", "2026-04-30")],
            "NetIncomeLoss": [
                fact(250, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K"),
                fact(70, "2025-03-31", "2025-04-30", start="2025-01-01"),
                fact(80, "2026-03-31", "2026-04-30", start="2026-01-01"),
            ],
            "StockholdersEquity": [fact(2000, "2026-03-31", "2026-04-30")],
            "Assets": [fact(4000, "2026-03-31", "2026-04-30"), fact(3200, "2025-03-31", "2025-04-30")],
        }
        # At 2026-06-30 the Q1 10-Q (filed April 30) is known: market value 100 x $50 = $5,000.
        f = bhp.filing_features(company, date(2026, 6, 30), 50.0, lambda filed: 1.0, False)
        self.assertAlmostEqual(f["BM"], 0.4)
        self.assertAlmostEqual(f["EP_Pos"], (250 + 80 - 70) / 5000)
        self.assertEqual(f["Neg_E_Flag"], 0.0)
        self.assertAlmostEqual(f["Neg_AssetGrowth"], -0.25)
        self.assertIsNone(f["FCF_EV"])  # no cash flow or debt reported
        # At 2026-03-31 that 10-Q wasn't filed yet: nothing is known about Q1 2026.
        early = bhp.filing_features(company, date(2026, 3, 31), 50.0, lambda filed: 1.0, False)
        self.assertIsNone(early["BM"])

    def test_financials_leave_fcf_and_profitability_blank_and_losses_flag(self):
        company = {
            "dei:EntityCommonStockSharesOutstanding": [fact(10, "2026-02-10", "2026-02-15")],
            "NetIncomeLoss": [fact(-50, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K")],
            "NetCashProvidedByUsedInOperatingActivities": [
                fact(40, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K")
            ],
            "PaymentsToAcquirePropertyPlantAndEquipment": [
                fact(10, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K")
            ],
            "GrossProfit": [fact(500, "2025-12-31", "2026-02-15", start="2025-01-01", form="10-K")],
            "Assets": [fact(1000, "2025-12-31", "2026-02-15", form="10-K")],
            "StockholdersEquity": [fact(300, "2025-12-31", "2026-02-15", form="10-K")],
            "LongTermDebt": [fact(200, "2025-12-31", "2026-02-15", form="10-K")],
            "CashAndCashEquivalentsAtCarryingValue": [fact(50, "2025-12-31", "2026-02-15", form="10-K")],
        }
        t = date(2026, 3, 31)
        bank = bhp.filing_features(company, t, 20.0, lambda filed: 1.0, True)
        self.assertIsNone(bank["FCF_EV"])
        self.assertIsNone(bank["CBOP"])
        self.assertEqual(bank["Neg_E_Flag"], 1.0)
        self.assertEqual(bank["EP_Pos"], 0.0)
        other = bhp.filing_features(company, t, 20.0, lambda filed: 1.0, False)
        self.assertAlmostEqual(other["FCF_EV"], (40 - 10) / (200 + 200 - 50))
        self.assertAlmostEqual(other["CBOP"], 0.5)  # no revenue/COGS/SG&A: gross profit / assets
        self.assertAlmostEqual(other["Neg_Accruals"], -(-50 - 40) / 1000)


class PricesAndTarget(unittest.TestCase):
    def test_price_features(self):
        days = trading_days(date(2015, 1, 1), 300)
        adj = [100 * 1.001**i for i in range(300)]
        p = bhp.Prices.from_tiingo(bars_for(days, adj))
        f = bhp.price_features(p, 299)
        self.assertAlmostEqual(f["mom"], 1.001**231 - 1)
        self.assertAlmostEqual(f["vol"], 0.0, places=9)
        self.assertEqual(f["maxdd"], 0.0)
        self.assertIsNone(bhp.price_features(p, 100)["vol"])

    def test_splits_between_and_last_close_on_or_before(self):
        days = trading_days(date(2026, 1, 5), 10)
        p = bhp.Prices.from_tiingo(bars_for(days, [10.0] * 10, splits={days[5]: 2}))
        self.assertEqual(p.splits_between(days[2], days[9]), 2)
        self.assertEqual(p.splits_between(days[6], days[9]), 1)
        self.assertEqual(p.dates[p.index_on_or_before(date(2026, 1, 10))], date(2026, 1, 9))
        self.assertIsNone(p.index_on_or_before(date(2025, 12, 1)))

    def test_target_is_demeaned_within_the_quarter_and_scaled_by_floored_volatility(self):
        rows = [
            {"Row": "A_2020-Q1", "Period": "2020-Q1", "_fwd": 0.10, "_vol": 0.20},
            {"Row": "B_2020-Q1", "Period": "2020-Q1", "_fwd": -0.10, "_vol": 0.05},
            {"Row": "C_2020-Q2", "Period": "2020-Q2", "_fwd": None, "_vol": 0.3},
        ]
        for r in rows:
            r.update({k: None for k in bhp.FEATURES})
        df = bhp.add_target(rows)
        self.assertEqual(list(df["Row"]), ["A_2020-Q1", "B_2020-Q1"])  # no forward return: dropped
        self.assertAlmostEqual(df.loc[0, bhp.TARGET], 0.10 / 0.20)
        self.assertAlmostEqual(df.loc[1, bhp.TARGET], -0.10 / 0.12)  # volatility floored at 12%


class FakeResponse:
    def __init__(self, status: int, body):
        self.status_code, self.body = status, body

    def json(self):
        return self.body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


class FakeSession:
    def __init__(self, routes):
        self.routes, self.calls = routes, []

    def get(self, url, params=None, headers=None, timeout=None):
        self.calls.append((url, headers or {}))
        for prefix, reply in self.routes.items():
            if url.startswith(prefix):
                return reply(url) if callable(reply) else reply
        return FakeResponse(404, {})


class MarketValue(unittest.TestCase):
    """The close times the latest share count known then, in the panel as $ millions."""

    @staticmethod
    def count(end: str, filed: str, val: float) -> dict:
        return {"end": end, "filed": filed, "val": val, "form": "10-Q"}

    def test_it_uses_the_latest_count_filed_by_then_and_adjusts_for_later_splits(self):
        company = {"dei:EntityCommonStockSharesOutstanding": [
            self.count("2019-10-18", "2019-10-31", 100.0),
            self.count("2020-01-17", "2020-01-29", 110.0),
            self.count("2020-04-17", "2020-05-01", 999.0),  # filed after the quarter-end
        ]}
        t = date(2020, 3, 31)
        self.assertEqual(bhp.market_value(company, t, 50.0, lambda filed: 1.0), 5500.0)
        # A 4-for-1 split since that filing: four times the shares at the new price.
        self.assertEqual(bhp.market_value(company, t, 12.5, lambda filed: 4.0), 5500.0)

    def test_no_count_or_only_a_stale_one_gives_none(self):
        t = date(2020, 3, 31)
        self.assertIsNone(bhp.market_value({}, t, 50.0, lambda filed: 1.0))
        old = {"dei:EntityCommonStockSharesOutstanding": [self.count("2010-01-27", "2010-02-03", 9.0)]}
        self.assertIsNone(bhp.market_value(old, t, 50.0, lambda filed: 1.0))

    def test_the_panel_has_the_column_after_sector(self):
        self.assertEqual(bhp.OUT_COLUMNS[:4], ["Row", "Period", "Sector", bhp.SIZE_COLUMN])


class EarlierSecNumbers(unittest.TestCase):
    """A ticker whose company re-registered with the SEC: its history is under an older number."""

    @staticmethod
    def fact(end: str, filed: str, val: float) -> dict:
        return {"end": end, "filed": filed, "val": val, "form": "10-K"}

    def setUp(self):
        self.now = {"Assets": [self.fact("2023-12-31", "2024-11-06", 120.0),  # a comparative
                               self.fact("2024-09-30", "2024-11-06", 130.0)]}
        self.before = {
            "Assets": [self.fact("2022-12-31", "2023-02-24", 100.0),
                       self.fact("2023-12-31", "2024-02-23", 118.0),
                       # Still filing as a subsidiary once the new registrant has started:
                       self.fact("2024-09-30", "2024-11-06", 50.0),
                       self.fact("2024-12-31", "2025-02-25", 55.0)],
            "InventoryNet": [self.fact("2023-12-31", "2024-02-23", 7.0)],
        }

    def test_history_from_the_earlier_number_is_joined_up_to_the_handover(self):
        loaded = []
        joined = bhp.join_predecessors("BLK", self.now, lambda cik: loaded.append(cik) or self.before)
        self.assertEqual(loaded, bhp.PREDECESSOR_CIKS["BLK"])
        self.assertEqual([(f["end"], f["val"]) for f in joined["Assets"]],
                         [("2022-12-31", 100.0), ("2023-12-31", 118.0),
                          ("2023-12-31", 120.0), ("2024-09-30", 130.0)])
        self.assertEqual([f["val"] for f in joined["InventoryNet"]], [7.0])
        self.assertEqual(len(self.now["Assets"]), 2)  # the input isn't changed
        # Point in time: early 2024 sees the earlier registrant's figure; a year on, the
        # current registrant's restated one.
        early = bhp.known_facts(joined["Assets"], date(2023, 12, 31), date(2024, 3, 31))
        self.assertEqual(max(early, key=lambda f: f["end"])["val"], 118.0)
        later = bhp.known_facts(joined["Assets"], date(2024, 9, 30), date(2024, 12, 31))
        self.assertEqual({f["end"]: f["val"] for f in later}["2023-12-31"], 120.0)
        self.assertEqual({f["end"]: f["val"] for f in later}["2024-09-30"], 130.0)

    def test_other_tickers_and_missing_files_are_left_alone(self):
        def never(cik):
            raise AssertionError("no earlier number to load")
        self.assertIs(bhp.join_predecessors("AAPL", self.now, never), self.now)
        self.assertIsNone(bhp.join_predecessors("AAPL", None, never))
        self.assertEqual(bhp.join_predecessors("BLK", self.now, lambda cik: None), self.now)
        self.assertIsNone(bhp.join_predecessors("BLK", None, lambda cik: None))

    def test_until_the_new_registrant_reports_the_earlier_filings_stand_in_full(self):
        # No facts file yet for the new number, or one with nothing read here.
        for company in (None, {}):
            joined = bhp.join_predecessors("BLK", company, lambda cik: self.before)
            self.assertEqual([f["val"] for f in joined["Assets"]], [100.0, 118.0, 50.0, 55.0])

    def test_a_prospectus_from_the_new_registrant_does_not_end_the_earlier_run(self):
        # A registration statement months before its first report carries a share count.
        now = dict(self.now)
        now["dei:EntityCommonStockSharesOutstanding"] = [
            {"end": "2023-06-30", "filed": "2023-07-01", "val": 9.0, "form": "S-4"}]
        joined = bhp.join_predecessors("BLK", now, lambda cik: self.before)
        # The earlier registrant's 10-K of February 2024 is still there: the handover is the
        # new registrant's first 10-Q or 10-K (November 2024), not the S-4.
        self.assertIn(118.0, [f["val"] for f in joined["Assets"]])
        self.assertNotIn(50.0, [f["val"] for f in joined["Assets"]])

    def test_the_cache_alone_gives_the_same_join(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = bhp.Cache(Path(tmp))
            raw = lambda facts: {"facts": {"us-gaap": {  # noqa: E731
                tag: {"units": {"USD": entries}} for tag, entries in facts.items()}}}
            cache.write({"0": {"cik_str": 2012383, "ticker": "BLK"}}, "sec", "company_tickers.json")
            cache.write(raw(self.now), "sec", "CIK0002012383.json")
            cache.write(raw(self.before), "sec", "CIK0001364742.json")
            company, _ = bhp.offline_company(cache, "BLK")
            self.assertEqual([f["val"] for f in company["Assets"]], [100.0, 118.0, 120.0, 130.0])


class FetchingAndCache(unittest.TestCase):
    def test_tiingo_budget_is_remembered_across_runs(self):
        with tempfile.TemporaryDirectory() as tmp:
            cache = bhp.Cache(Path(tmp))
            clock = [1_000_000.0]
            b = bhp.TiingoBudget(cache, 2, now=lambda: clock[0])
            b.take()
            b.take()
            with self.assertRaises(bhp.BudgetExhausted):
                bhp.TiingoBudget(cache, 2, now=lambda: clock[0]).take()
            clock[0] += 3601
            bhp.TiingoBudget(cache, 2, now=lambda: clock[0]).take()

    def test_old_price_files_are_fetched_again_only_when_asked(self):
        import os
        import time as _time
        with tempfile.TemporaryDirectory() as tmp:
            cache = bhp.Cache(Path(tmp))
            cache.write([{"date": "2020-01-02", "close": 1, "adjClose": 1}], "tiingo", "AAA.json")
            old = _time.time() - 40 * 86400
            os.utime(cache.path("tiingo", "AAA.json"), (old, old))
            fresh = [{"date": "2026-01-02", "close": 2, "adjClose": 2}]
            session = FakeSession({"https://api.tiingo.com/": FakeResponse(200, fresh)})
            budget = bhp.TiingoBudget(cache, 5)
            self.assertEqual(bhp.tiingo_bars("AAA", cache, budget, session, "k")[0]["close"], 1)
            self.assertEqual(session.calls, [])
            got = bhp.tiingo_bars("AAA", cache, budget, session, "k", refresh_days=30)
            self.assertEqual(got, fresh)
            self.assertEqual(len(session.calls), 1)

    def test_sec_names_itself_and_waits_between_requests(self):
        with tempfile.TemporaryDirectory() as tmp:
            slept = []
            t = [0.0]
            session = FakeSession({
                "https://www.sec.gov/files/company_tickers.json": FakeResponse(
                    200, {"0": {"cik_str": 900001, "ticker": "BNKA"}}),
                "https://data.sec.gov/api/xbrl/companyfacts/": FakeResponse(200, {"facts": {}}),
                "https://data.sec.gov/submissions/": FakeResponse(200, {"sic": "6021"}),
            })
            sec = bhp.Sec(bhp.Cache(Path(tmp)), session, "Someone someone@example.com",
                          sleep=lambda s: slept.append(s), now=lambda: t[0])
            self.assertEqual(sec.cik("BNKA"), 900001)
            self.assertEqual(sec.sic(900001), 6021)
            self.assertEqual(sec.facts(900001), {})
            self.assertTrue(all(h.get("User-Agent") == "Someone someone@example.com"
                                for _, h in session.calls))
            self.assertTrue(all(s <= bhp.SEC_MIN_INTERVAL for s in slept) and len(slept) >= 2)
            # Cached: asking again sends nothing.
            before = len(session.calls)
            sec.sic(900001)
            self.assertEqual(len(session.calls), before)

    def _cache_two_stocks(self, tmp: Path):
        days = trading_days(date(2014, 6, 2), 900)  # into 2017
        rng = np.random.default_rng(3)
        for ticker, drift in (("AAA", 0.001), ("BBB", -0.0005)):
            r = rng.normal(drift, 0.01, len(days))
            adj = list(100 * np.cumprod(1 + r))
            (tmp / "cache" / "tiingo").mkdir(parents=True, exist_ok=True)
            (tmp / "cache" / "tiingo" / f"{ticker}.json").write_text(json.dumps(bars_for(days, adj)))
        return days[-1]

    def test_builds_the_panel_offline_from_the_cache(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            last = self._cache_two_stocks(tmp)
            (tmp / "w.csv").write_text("AAA\nBBB\nCCC\n")
            out = tmp / "panel.csv"
            args = Namespace(tickers=str(tmp / "w.csv"), cache=str(tmp / "cache"), out=str(out),
                             per_hour=40, offline=True, refresh_prices=None)
            buf = io.StringIO()
            old, sys.stdout = sys.stdout, buf
            try:
                code = bhp.run(args, today=last)
            finally:
                sys.stdout = old
            self.assertEqual(code, 0)
            rows = list(csv.DictReader(out.read_text().splitlines()))
            self.assertEqual(list(rows[0].keys()), [*bhp.OUT_COLUMNS, bhp.TARGET])
            periods = [r["Period"] for r in rows]
            self.assertEqual(periods, sorted(periods))  # time order, then ticker
            self.assertEqual(rows[0]["Row"], "AAA_2016-Q1")
            # Each quarter's target averages to about 0 across the two stocks' raw returns.
            self.assertTrue(all(r[bhp.TARGET] != "" for r in rows))
            # The last quarter (next one not finished) is left out.
            last_label = bhp.period_label(*bhp.quarters((2016, 1), last)[-1])
            self.assertNotIn(last_label, periods)
            self.assertIn("2/3 tickers with prices", buf.getvalue())
            # CCC has no prices: the run says so, in place of leaving it out silently.
            self.assertIn("Not in the panel (too little price history): CCC.", buf.getvalue())

    def test_month_end_scores_match_the_quarters_and_carry_the_next_months_return(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            last = self._cache_two_stocks(tmp)
            (tmp / "w.csv").write_text("AAA\nBBB\n")
            out, monthly_out = tmp / "panel.csv", tmp / "m" / "monthly.csv"
            # Price pillars only: the cache has no filings, and a score needs every weighted pillar.
            args = Namespace(tickers=str(tmp / "w.csv"), cache=str(tmp / "cache"), out=str(out),
                             monthly_out=str(monthly_out), per_hour=40, offline=True,
                             refresh_prices=None, weights="0,0,50,50", rank_within="list")
            buf = io.StringIO()
            old, sys.stdout = sys.stdout, buf
            try:
                code = bhp.run(args, today=last)
            finally:
                sys.stdout = old
            self.assertEqual(code, 0)
            monthly = list(csv.DictReader(monthly_out.read_text().splitlines()))
            self.assertEqual(list(monthly[0].keys()), bhp.MONTHLY_COLUMNS)
            self.assertEqual((monthly[0]["Ticker"], monthly[0]["Month"]), ("AAA", "2016-01"))
            month_list = [r["Month"] for r in monthly]
            self.assertEqual(month_list, sorted(month_list))
            # The last month (next one not finished) is left out.
            y, m = bhp.months((2016, 1), last)[-1]
            self.assertNotIn(bhp.month_label(y, m), month_list)
            self.assertIn("month-end rows", buf.getvalue())

            # Quarter-end months carry the panel's quarterly scores and ranks exactly.
            panel = {r["Row"]: r for r in csv.DictReader(out.read_text().splitlines())}
            checked = 0
            for r in monthly:
                yy, mm = r["Month"].split("-")
                if int(mm) % 3:
                    continue
                q = panel.get(f"{r['Ticker']}_{yy}-Q{int(mm) // 3}")
                if q is None:
                    continue
                self.assertEqual((r["Factor score"], r["Factor rank"]),
                                 (q["Factor score"], q["Factor rank"]))
                checked += 1
            self.assertGreater(checked, 4)
            self.assertTrue(all(r["Factor score"] != "" for r in monthly))

            # The forward return runs from this month-end's close to the next one's.
            bars = json.loads((tmp / "cache" / "tiingo" / "AAA.json").read_text())
            prices = bhp.Prices.from_tiingo(bars)
            i = prices.index_on_or_before(bhp.month_end(2016, 1))
            j = prices.index_on_or_before(bhp.month_end(2016, 2))
            self.assertAlmostEqual(float(monthly[0][bhp.MONTHLY_TARGET]),
                                   prices.adj[j] / prices.adj[i] - 1, places=5)

    def test_months_run_from_the_first_quarters_first_month(self):
        self.assertEqual(bhp.months((2016, 1), date(2016, 3, 30)), [(2016, 1), (2016, 2)])
        self.assertEqual(bhp.months((2016, 4), date(2017, 1, 31))[0], (2016, 10))
        self.assertEqual(bhp.months((2016, 4), date(2017, 1, 31))[-1], (2017, 1))
        self.assertEqual(bhp.month_end(2024, 2), date(2024, 2, 29))
        self.assertEqual(bhp.month_end(2016, 12), date(2016, 12, 31))

    def test_a_run_out_of_allowance_says_how_far_it_got(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            last = self._cache_two_stocks(tmp)
            (tmp / "w.csv").write_text("AAA\nBBB\nCCC\nDDD\n")
            session = FakeSession({"https://api.tiingo.com/": FakeResponse(429, {})})
            args = Namespace(tickers=str(tmp / "w.csv"), cache=str(tmp / "cache"),
                             out=str(tmp / "panel.csv"), per_hour=40, offline=False, refresh_prices=None)
            import os
            env = {"TIINGO_API_KEY": "x" * 40, "SEC_USER_AGENT": "Someone someone@example.com"}
            saved = {k: os.environ.get(k) for k in env}
            os.environ.update(env)
            buf = io.StringIO()
            old, sys.stdout = sys.stdout, buf
            try:
                code = bhp.run(args, session=session, today=last)
            finally:
                sys.stdout = old
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v
            self.assertEqual(code, 1)
            self.assertIn("2/4 cached - re-run after", buf.getvalue())
            self.assertFalse((tmp / "panel.csv").exists())
            # The key went in a header, never the URL.
            self.assertTrue(all("x" * 40 not in url for url, _ in session.calls))

    def test_an_index_funds_prices_are_fetched_for_the_yardstick_but_kept_out_of_the_panel(self):
        import os
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            last = self._cache_two_stocks(tmp)
            (tmp / "w.csv").write_text("AAA\nBBB\n")
            fund = [{"date": "2016-01-04T00:00:00.000Z", "close": 100.0, "adjClose": 90.0,
                     "splitFactor": 1.0}]
            env = {"TIINGO_API_KEY": "x" * 40, "SEC_USER_AGENT": "Someone someone@example.com"}
            saved = {k: os.environ.get(k) for k in env}
            os.environ.update(env)
            try:
                for reply, expect in ((FakeResponse(200, fund), None),
                                      (FakeResponse(429, {}), "VOO's prices (the index-fund yardstick) wait for")):
                    (tmp / "cache" / "tiingo" / "VOO.json").unlink(missing_ok=True)
                    session = FakeSession({"https://api.tiingo.com/tiingo/daily/voo/": reply})
                    args = Namespace(tickers=str(tmp / "w.csv"), cache=str(tmp / "cache"),
                                     out=str(tmp / "panel.csv"), per_hour=40, offline=False,
                                     refresh_prices=None, benchmark="voo")
                    out, err = io.StringIO(), io.StringIO()
                    old = sys.stdout, sys.stderr
                    sys.stdout, sys.stderr = out, err
                    try:
                        code = bhp.run(args, session=session, today=last)
                    finally:
                        sys.stdout, sys.stderr = old
                    self.assertEqual(code, 0)  # the panel is written either way
                    cached = (tmp / "cache" / "tiingo" / "VOO.json").exists()
                    if expect is None:
                        self.assertTrue(cached)
                    else:
                        self.assertFalse(cached)
                        self.assertIn(expect, out.getvalue())
                    rows = list(csv.DictReader((tmp / "panel.csv").read_text().splitlines()))
                    self.assertEqual({r["Row"].split("_")[0] for r in rows}, {"AAA", "BBB"})
            finally:
                for k, v in saved.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v


if __name__ == "__main__":
    unittest.main()


FIXTURE = Path(__file__).resolve().parent.parent / "src" / "lib" / "appAgreement.fixture.json"


class AgreesWithTheApp(unittest.TestCase):
    """The shared cases the app's own tests check too (src/lib/appAgreement.test.ts)."""

    @classmethod
    def setUpClass(cls):
        cls.fx = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def test_filing_figures_match_the_app(self):
        t = date.fromisoformat(self.fx["asOf"])
        for c in self.fx["fundamentals"]:
            with self.subTest(c["name"]):
                got = bhp.app_filing_figures(c["filings"], t, float(c["close"]),
                                             lambda filed, s=c["split"]: float(s),
                                             bhp.is_financial(c["sic"]))
                self.assertEqual(got, c["expected"])

    def test_factor_scores_match_the_app(self):
        stocks = [(s["ticker"], s["figures"], bhp.sector_of(s["sic"])) for s in self.fx["stocks"]]
        for case in self.fx["scores"]:
            with self.subTest(case["name"]):
                weights = {k: float(v) for k, v in case["settings"]["weights"].items()}
                got = bhp.app_scores(stocks, weights, case["settings"]["rankWithin"])
                for ticker, want in case["expected"].items():
                    score, rank = got[ticker]
                    self.assertEqual(rank, want["rank"], ticker)
                    if want["score"] is None:
                        self.assertIsNone(score, ticker)
                    else:
                        self.assertAlmostEqual(score, want["score"], places=9, msg=ticker)

    def test_sector_table_is_the_apps(self):
        ts = (FIXTURE.parent / "sectors.ts").read_text(encoding="utf-8")
        body = ts.split("SIC_RANGES", 1)[1].split("];", 1)[0]
        ranges = [(int(a), int(b), s) for a, b, s in
                  re.findall(r"\[(\d+), (\d+), '([^']+)'\]", body)]
        self.assertEqual(ranges, bhp.SIC_RANGES)

    def test_rounding_and_units_follow_the_app(self):
        self.assertEqual(bhp.js_round(2.5), 3)  # JavaScript rounds halves up
        self.assertEqual(bhp.js_round(-2.5), -2)
        self.assertEqual(bhp.to_bps(0.123456), 1235)
        cols = bhp.app_columns({"bookToMarket": 3512, "earningsYield": 345, "prior11m": None})
        self.assertEqual(cols["Book-to-market"], 0.3512)
        self.assertEqual(cols["Earnings yield (%)"], 3.45)
        self.assertIsNone(cols["Return 12 to 1 months ago (%)"])
        self.assertEqual(bhp.APP_COLUMNS, [
            "Return 12 to 1 months ago (%)", "Volatility 1 year (%)", "Max drawdown 1 year (%)",
            "Earnings yield (%)", "Book-to-market", "FCF yield on EV (%)",
            "Gross profitability (%)", "Asset growth 1 year (%)",
        ])

    def test_the_panel_scores_each_quarter_across_its_stocks(self):
        rows = [
            {"Period": "2020-Q1", "_ticker": t, "Sector": None,
             "_figures": {"prior11m": m, "vol1y": 2000, "maxDrawdown1y": -1000,
                          "earningsYield": 300, "assetGrowth": 100}}
            for t, m in (("AAA", 3000), ("BBB", 1000))
        ] + [{"Period": "2020-Q2", "_ticker": "AAA", "Sector": None,
              "_figures": {"prior11m": 0, "vol1y": 2000, "maxDrawdown1y": -1000,
                           "earningsYield": 300, "assetGrowth": 100}}]
        bhp.add_scores(rows)
        self.assertEqual([r["Factor rank"] for r in rows], [1, 2, 1])
        self.assertEqual(rows[0]["Factor score"], 62.5)  # 30x50 + 25x50 + 25x100 + 20x50
        self.assertEqual(rows[2]["Factor score"], 50.0)  # alone in its quarter

