"""Tests for design_signals.py: python -m unittest scripts/test_design_signals.py"""
from __future__ import annotations

import csv
import io
import json
import math
import sys
import tempfile
import unittest
from argparse import Namespace
from datetime import date, timedelta
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import build_universe as bu  # noqa: E402
import design_signals as ds  # noqa: E402
import fetch_universe as fu  # noqa: E402


def daily_bars(start: date, end: date, close=lambda d: 100.0, splits: dict[date, float] | None = None,
               dividends: dict[date, float] | None = None, adj=None) -> list[dict]:
    """One bar per weekday. `adj` defaults to the close."""
    out, d = [], start
    while d <= end:
        if d.weekday() < 5:
            c = close(d)
            out.append({"date": f"{d.isoformat()}T00:00:00.000Z", "close": c,
                        "adjClose": adj(d) if adj else c,
                        "splitFactor": (splits or {}).get(d, 1.0),
                        "divCash": (dividends or {}).get(d, 0.0)})
        d += timedelta(days=1)
    return out


def fact(end: str, filed: str, val: float, start: str | None = None, form: str = "10-K") -> dict:
    f = {"end": end, "filed": filed, "val": val, "form": form}
    if start:
        f["start"] = start
    return f


def company(year: int = 2012, *, shares_then: float = 100.0, shares_now: float = 90.0,
            sga: bool = True, operating: float | None = None) -> dict:
    """A company with full-year figures for `year` and `year`-1, filed the February after."""
    def yr(tag_vals: dict[str, tuple[float, float]], flow: bool) -> dict:
        out = {}
        for tag, (before, now) in tag_vals.items():
            entries = []
            for y, val in ((year - 1, before), (year, now)):
                kw = {"start": f"{y}-01-01"} if flow else {}
                entries.append(fact(f"{y}-12-31", f"{y + 1}-02-15", val, **kw))
            out[tag] = entries
        return out

    flows = {"Revenues": (900.0, 1000.0), "CostOfRevenue": (500.0, 600.0),
             "ResearchAndDevelopmentExpense": (40.0, 50.0), "GrossProfit": (400.0, 400.0)}
    if sga:
        flows["SellingGeneralAndAdministrativeExpense"] = (180.0, 200.0)
    if operating is not None:
        flows["OperatingIncomeLoss"] = (operating, operating)
    balances = {"Assets": (1800.0, 2000.0), "AccountsReceivableNetCurrent": (100.0, 130.0),
                "InventoryNet": (50.0, 60.0), "AccountsPayableCurrent": (70.0, 90.0),
                "ContractWithCustomerLiabilityCurrent": (10.0, 15.0),
                "StockholdersEquity": (700.0, 800.0)}
    facts = {**yr(flows, True), **yr(balances, False)}
    facts["dei:EntityCommonStockSharesOutstanding"] = [
        fact(f"{year - 1}-01-31", f"{year - 1}-02-15", shares_then * 1.1),
        fact(f"{year}-01-31", f"{year}-02-15", shares_then),
        fact(f"{year + 1}-01-31", f"{year + 1}-02-15", shares_now),
    ]
    return facts


class Joining(unittest.TestCase):
    def test_a_tickers_filings_run_on_across_its_sec_numbers(self):
        google = {"Assets": [fact("2013-12-31", "2014-02-12", 100.0),
                             fact("2015-09-30", "2015-10-29", 140.0, form="10-Q"),
                             # Still filing as a subsidiary after the handover:
                             fact("2015-12-31", "2016-02-11", 1.0)]}
        alphabet = {"Assets": [fact("2014-12-31", "2016-02-11", 129.0),
                               fact("2015-12-31", "2016-02-11", 147.0)]}
        load = {1: google, 2: alphabet, 3: None}.get
        joined = ds.joined_facts([2, 3, 1], load)  # any order: sorted by first report
        self.assertEqual([f["val"] for f in joined["Assets"]], [100.0, 140.0, 129.0, 147.0])
        self.assertIsNone(ds.joined_facts([3], load))
        # The same answer as the two-registrant join the panel uses.
        old = bhp.PREDECESSOR_CIKS.get("XOM")
        try:
            bhp.PREDECESSOR_CIKS["XOM"] = [1]
            two = bhp.join_predecessors("XOM", alphabet, lambda c: google)
        finally:
            bhp.PREDECESSOR_CIKS["XOM"] = old
        self.assertEqual(two["Assets"], joined["Assets"])

    def test_the_secs_current_number_is_not_trusted_for_a_ticker_from_the_hand_table(self):
        current = {"PX": 999, "GOOGL": 1652044}
        praxair = {"ciks": [884905], "from": "hand table, unchecked"}
        self.assertEqual(ds.ticker_ciks("PX", praxair, current), [884905])  # PX is someone else now
        google = {"ciks": [1288776], "from": "SEC list"}
        self.assertEqual(ds.ticker_ciks("GOOGL", google, current), [1288776, 1652044])
        exxon = {"ciks": [2115436], "from": "SEC list"}
        self.assertEqual(ds.ticker_ciks("XOM", exxon, {}), [2115436, 34088])


class Signals(unittest.TestCase):
    T = date(2013, 3, 29)

    def test_cash_profit_is_operating_income_plus_r_and_d(self):
        # The three lines are filed too, and aren't used: the company's own subtotal comes first.
        profit, assets, source = ds.cash_profit(company(operating=140.0), self.T)
        # 140 + 50 of R&D = 190; accruals = 30 + 10 - 20 - 5 = 15.
        self.assertEqual((profit, assets, source), (175.0, 2000.0, ds.FROM_OPERATING))
        # With no R&D filed, operating income alone.
        c = company(operating=140.0)
        del c["ResearchAndDevelopmentExpense"]
        self.assertEqual(ds.cash_profit(c, self.T)[0], 125.0)
        # R&D under the label that leaves out bought-in research counts the same.
        c["ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost"] = [
            fact("2011-12-31", "2012-02-15", 40.0, start="2011-01-01"),
            fact("2012-12-31", "2013-02-15", 50.0, start="2012-01-01")]
        self.assertEqual(ds.cash_profit(c, self.T)[0], 175.0)

    def test_without_operating_income_it_is_revenue_less_cost_and_sga(self):
        profit, assets, source = ds.cash_profit(company(), self.T)
        # 1000 - 600 - 200 = 200, less the same accruals of 15. R&D (50) plays no part: the
        # filed SG&A line already leaves it out.
        self.assertEqual((profit, assets, source), (185.0, 2000.0, ds.FROM_LINES))

    def test_without_either_it_falls_back_to_gross_profit_and_says_so(self):
        c = company(sga=False)
        profit, assets, source = ds.cash_profit(c, self.T)
        self.assertEqual((profit, source), (400.0, ds.FROM_GROSS))
        self.assertEqual(ds.cash_profit({}, self.T), (None, None, None))
        del c["GrossProfit"], c["CostOfRevenue"]
        self.assertEqual(ds.cash_profit(c, self.T), (None, 2000.0, None))

    def test_a_figure_filed_under_two_labels_in_turn_is_read_across_both(self):
        # Nine months to September 2012 and the same months of 2011 under the new label; the
        # full year 2011 only under the old one. Neither label alone gives twelve months.
        c = {
            "Revenues": [fact("2011-12-31", "2012-02-15", 900.0, start="2011-01-01")],
            "RevenueFromContractWithCustomerExcludingAssessedTax": [
                fact("2011-09-30", "2012-10-25", 660.0, start="2011-01-01", form="10-Q"),
                fact("2012-09-30", "2012-10-25", 760.0, start="2012-01-01", form="10-Q"),
            ],
        }
        t = date(2012, 12, 31)
        cutoff = bhp.filing_cutoff(t)
        self.assertIsNone(bhp.ttm(bhp.pick_tag(c, "revenue", t, cutoff), t))
        self.assertEqual(ds.twelve_months(c, "revenue", t, cutoff), 900.0 + 760.0 - 660.0)
        # One period under both labels: the first label in the panel's list is the one used.
        c["RevenueFromContractWithCustomerExcludingAssessedTax"].append(
            fact("2011-12-31", "2012-10-25", 880.0, start="2011-01-01"))
        self.assertEqual(ds.twelve_months(c, "revenue", t, cutoff), 1000.0)

    def test_an_impossible_share_count_is_set_aside(self):
        tag = "dei:EntityCommonStockSharesOutstanding"
        c = company()
        c[tag].append(fact("2013-02-20", "2013-02-25", 90.0e6))  # a million times too many
        cleaned, dropped = ds.without_miscounts(c)
        self.assertEqual(cleaned[tag], company()[tag])
        self.assertEqual([(f["tag"], f["val"]) for f in dropped], [(tag, 90.0e6)])
        self.assertAlmostEqual(dropped[0]["middle"], 110.0)  # the middle of 90, 100, 110, 90m
        one = lambda a, b: 1.0  # noqa: E731
        self.assertAlmostEqual(ds.share_change(cleaned, self.T, one), 90 / 100 - 1)
        # A 20-for-1 split is nowhere near the line, and two counts are too few to judge.
        split = company()
        split[tag].append(fact("2013-02-20", "2013-02-25", 1800.0))
        self.assertEqual(ds.without_miscounts(split), (split, []))
        few = {tag: [fact("2012-01-31", "2012-02-15", 1.0), fact("2013-01-31", "2013-02-15", 1e9)]}
        self.assertEqual(ds.without_miscounts(few), (few, []))
        rows = ds.audit_rows("ALFA", {"from": "SEC list"},
                             ds.Series.from_bars(daily_bars(date(2013, 1, 2), date(2013, 1, 4))),
                             [], dropped)
        self.assertEqual([(r["Check"], r["Date"], r["Value"]) for r in rows],
                         [("share count set aside", "2013-02-20", 90.0e6)])

    def test_the_share_change_uses_one_tag_and_brings_both_counts_to_todays_terms(self):
        one = lambda a, b: 1.0  # noqa: E731
        self.assertAlmostEqual(ds.share_change(company(), self.T, one), 90 / 100 - 1)
        # A 2-for-1 split in June 2012: last year's 100 shares are 200 of today's; the count
        # filed in February 2013 (180) is already in today's terms.
        split = lambda a, b: 2.0 if a < date(2012, 6, 1) <= b else 1.0  # noqa: E731
        self.assertAlmostEqual(ds.share_change(company(shares_now=180.0), self.T, split),
                               180 / 200 - 1)
        # Only a weighted average this year and only a cover-page count last year: no pair.
        mixed = {"dei:EntityCommonStockSharesOutstanding": [fact("2012-01-31", "2012-02-15", 100.0)],
                 "WeightedAverageNumberOfDilutedSharesOutstanding": [
                     fact("2012-12-31", "2013-02-15", 95.0, start="2012-01-01")]}
        self.assertIsNone(ds.share_change(mixed, self.T, one))

    def test_dividends_are_summed_in_todays_share_terms(self):
        bars = daily_bars(date(2012, 1, 2), date(2013, 3, 29),
                          splits={date(2012, 6, 1): 2.0},
                          dividends={date(2012, 5, 1): 1.0, date(2012, 11, 1): 0.6,
                                     date(2012, 3, 1): 9.0})
        s = ds.Series.from_bars(bars)
        # After March 29, 2012: $1.00 before the split is $0.50 of today's, plus $0.60 after.
        self.assertAlmostEqual(s.dividends_between(date(2012, 3, 29), date(2013, 3, 29)), 1.1)


class Momentum(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(2)
        self.months = [ds.next_month("2009-01", k) for k in range(48)]
        self.factors = {m: [float(rng.normal(0.8, 4)), float(rng.normal(0.1, 2)),
                            float(rng.normal(0.0, 2)), 0.1] for m in self.months}
        self.noise = rng.normal(0, 0.02, 48)

    def returns(self, extra) -> dict[str, float]:
        """A stock that is 1.2 times the market, plus noise, plus `extra` per month."""
        return {m: 1.2 * self.factors[m][0] / 100 + self.factors[m][3] / 100 + self.noise[k] + extra(k)
                for k, m in enumerate(self.months)}

    def test_it_is_what_the_market_does_not_explain(self):
        month = self.months[-1]
        flat = ds.residual_momentum(self.returns(lambda k: 0.0), self.factors, month)
        # 3% a month above what its market exposure explains, over the 11 months before the last.
        up = ds.residual_momentum(self.returns(lambda k: 0.03 if 36 <= k <= 46 else 0.0),
                                  self.factors, month)
        self.assertGreater(up, flat + 3)
        # The same stock in a market that rose 5% every month scores the same: only leftovers count.
        boom = {m: [f[0] + 5.0, *f[1:]] for m, f in self.factors.items()}
        rets = {m: r + 1.2 * 0.05 for m, r in self.returns(lambda k: 0.0).items()}
        self.assertAlmostEqual(ds.residual_momentum(rets, boom, month), flat, places=6)

    def test_all_36_months_are_needed(self):
        rets = self.returns(lambda k: 0.0)
        del rets[self.months[20]]
        self.assertIsNone(ds.residual_momentum(rets, self.factors, self.months[-1]))
        self.assertIsNone(ds.residual_momentum(self.returns(lambda k: 0.0), {}, self.months[-1]))


class Bookkeeping(unittest.TestCase):
    def test_a_years_list_runs_from_september_to_the_june_after(self):
        years = [2010, 2011, 2012]
        self.assertEqual(ds.list_year(date(2011, 9, 30), years), 2011)
        self.assertEqual(ds.list_year(date(2012, 6, 30), years), 2011)
        self.assertEqual(ds.list_year(date(2010, 6, 30), years), None)  # before the first list
        self.assertEqual(ds.list_year(date(2015, 3, 31), years), 2012)  # the last one stays

    def test_a_company_bought_out_is_cash_from_its_last_price(self):
        bars = daily_bars(date(2012, 1, 2), date(2012, 8, 15), close=lambda d: 50.0 + d.month)
        s = ds.Series.from_bars(bars)
        i = s.prices.index_on_or_before(date(2012, 6, 29))
        ret, ended = ds.forward(s, i, date(2012, 9, 28), True)
        self.assertTrue(ended)
        self.assertAlmostEqual(ret, 58.0 / 56.0 - 1)
        # A ticker still trading whose history just doesn't reach that far yet: unknown.
        self.assertEqual(ds.forward(s, i, date(2012, 9, 28), False), (None, False))
        within, ended = ds.forward(s, i, date(2012, 7, 31), True)
        self.assertFalse(ended)
        self.assertAlmostEqual(within, 57.0 / 56.0 - 1)

    def test_a_months_return_is_split_into_price_and_dividend(self):
        bars = daily_bars(date(2012, 1, 2), date(2012, 4, 30),
                          close=lambda d: 100.0 if d < date(2012, 3, 1) else 104.0,
                          adj=lambda d: 100.0 if d < date(2012, 3, 1) else 105.0,
                          dividends={date(2012, 3, 15): 1.0})
        rows = {r["Month"]: r for r in ds.monthly_rows("AAA", ds.Series.from_bars(bars),
                                                       date(2012, 4, 20))}
        march = rows["2012-02"]  # from the end of February to the end of March
        self.assertAlmostEqual(march["Price return"], 0.04)
        self.assertAlmostEqual(march["Dividend yield"], 0.01)
        self.assertAlmostEqual(march["Total return"], 0.05)
        self.assertNotIn("2012-04", rows)  # no month after it yet
        self.assertIsNone(march["Prices ended"])


class CommandLine(unittest.TestCase):
    def test_it_writes_both_files_from_the_cache_alone(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            cache = bhp.Cache(tmp / "cache")
            for folder in (fu.LONG, "french"):
                cache.path(folder).mkdir(parents=True)
            rows = []
            for y in (2011, 2012):
                rows += [{"Year": y, "Rank": 1, "CIK": 11, "Name": "Alpha Corp", "Float ($M)": 900,
                          "As of": f"{y}-06-30", "Ticker": "ALFA", "Ticker from": "SEC list"},
                         {"Year": y, "Rank": 2, "CIK": 22, "Name": "Bank Co", "Float ($M)": 800,
                          "As of": f"{y}-06-30", "Ticker": "BANK", "Ticker from": "SEC list"}]
            rows.append({"Year": 2011, "Rank": 3, "CIK": 33, "Name": "Gone Inc", "Float ($M)": 700,
                         "As of": "2011-06-30", "Ticker": "GONE", "Ticker from": "hand table, unchecked"})
            with (tmp / "universe.csv").open("w", newline="", encoding="utf-8") as f:
                w = csv.DictWriter(f, fieldnames=bu.COLUMNS)
                w.writeheader()
                w.writerows(rows)
            end = date(2013, 6, 28)
            cache.write(daily_bars(date(2008, 6, 2), end, close=lambda d: 10.0 + (d - date(2008, 6, 2)).days / 400,
                                   dividends={date(2012, 12, 3): 0.2}), fu.LONG, "ALFA.json")
            cache.write(daily_bars(date(2008, 6, 2), end), fu.LONG, "BANK.json")
            cache.write(daily_bars(date(2008, 6, 2), date(2012, 5, 15)), fu.LONG, "GONE.json")
            cache.write(daily_bars(date(2010, 9, 9), end), fu.LONG, "VOO.json")
            raw = {"facts": {"us-gaap": {tag: {"units": {"USD": entries}} for tag, entries in company().items()
                                         if not tag.startswith("dei:")},
                             "dei": {"EntityCommonStockSharesOutstanding": {"units": {
                                 "shares": company()["dei:EntityCommonStockSharesOutstanding"]}}}}}
            cache.write(raw, "sec", "CIK0000000011.json")
            cache.write({"sic": "3571"}, "sec", "submissions_CIK0000000011.json")
            cache.write({"sic": "6021"}, "sec", "submissions_CIK0000000022.json")
            months = [ds.next_month("2008-01", k) for k in range(70)]
            cache.write({m: [1.0, 0.2, -0.1, 0.05] for m in months}, "french", fu.FRENCH_FILE)

            args = Namespace(universe=str(tmp / "universe.csv"), cache=str(tmp / "cache"),
                             out=str(tmp / "designs"), benchmark="VOO")
            buf = io.StringIO()
            old, sys.stdout = sys.stdout, buf
            try:
                code = ds.run(args, today=date(2013, 7, 15))
            finally:
                sys.stdout = old
            self.assertEqual(code, 0)
            out = buf.getvalue()
            self.assertIn("3 of 3 tickers have prices", out)
            self.assertIn("No filed figures in the cache for: BANK, GONE.", out)

            sig = list(csv.DictReader((tmp / "designs" / "signals.csv").read_text(encoding="utf-8").splitlines()))
            self.assertEqual(list(sig[0].keys()), ds.SIGNAL_COLUMNS)
            row = next(r for r in sig if r["Ticker"] == "ALFA" and r["Date"] == "2013-03-31")
            self.assertEqual((row["On list"], row["List rank"], row["Sector"], row["Financial"]),
                             ("1", "1", "Technology", "0"))
            close = float(row["Close"])
            self.assertAlmostEqual(float(row["Cash profitability"]), 185 / 2000, places=5)
            self.assertEqual(row["Cash profit from"], ds.FROM_LINES)
            self.assertAlmostEqual(float(row["Market value ($M)"]), close * 90 / 1e6, places=7)
            self.assertAlmostEqual(float(row["Cash value"]), 185 / (close * 90), places=4)
            self.assertAlmostEqual(float(row["Net payout yield"]), 0.2 / close - (90 / 100 - 1), places=4)
            self.assertNotEqual(row["Residual momentum"], "")
            self.assertNotEqual(row["Fwd 1Q"], "")
            self.assertEqual(row["Fwd 4Q"], "")  # a year on is beyond the prices
            # Before its first list (September 2011) a company isn't on one.
            early = next(r for r in sig if r["Ticker"] == "ALFA" and r["Date"] == "2011-06-30")
            self.assertEqual(early["On list"], "0")
            bank = next(r for r in sig if r["Ticker"] == "BANK" and r["Date"] == "2013-03-31")
            self.assertEqual((bank["Financial"], bank["Cash profitability"]), ("1", ""))
            # Gone Inc. stopped trading in May 2012: its last rows say so, and its return over
            # the quarter it vanished in runs to its last price.
            gone = [r for r in sig if r["Ticker"] == "GONE"]
            self.assertEqual(gone[-1]["Date"], "2012-03-31")
            self.assertEqual(gone[-1]["Prices ended"], "2012-05-15")
            self.assertEqual(float(gone[-1]["Fwd 1Q"]), 0.0)
            self.assertEqual(next(r for r in gone if r["Date"] == "2011-09-30")["On list"], "1")

            monthly = list(csv.DictReader((tmp / "designs" / "monthly.csv").read_text(encoding="utf-8").splitlines()))
            self.assertEqual(list(monthly[0].keys()), ds.MONTHLY_COLUMNS)
            self.assertEqual({r["Ticker"] for r in monthly}, {"ALFA", "BANK", "GONE", "VOO"})
            dec = next(r for r in monthly if r["Ticker"] == "ALFA" and r["Month"] == "2012-11")
            self.assertGreater(float(dec["Dividend yield"]), 0)

    def test_it_says_what_to_run_first(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            args = Namespace(universe=str(tmp / "universe.csv"), cache=str(tmp / "cache"),
                             out=str(tmp / "designs"), benchmark="VOO")
            err = io.StringIO()
            old, sys.stderr = sys.stderr, err
            try:
                self.assertEqual(ds.run(args), 2)
            finally:
                sys.stderr = old
            self.assertIn("build_universe.py", err.getvalue())


class TheAppsSharedCases(unittest.TestCase):
    """src/lib/designM.fixture.json is what the app's code is tested against. It has to be what
    this code gives, or the app would be matching something else."""

    def test_the_fixture_is_what_this_code_gives(self):
        import make_design_m_fixture as fixture

        saved = json.loads(fixture.OUT.read_text(encoding="utf-8"))
        fresh = json.loads(json.dumps(fixture.build()))
        self.assertEqual(saved["factors"], fresh["factors"])
        self.assertEqual(saved["market"], fresh["market"])
        self.assertEqual([c["name"] for c in saved["cases"]], [c["name"] for c in fresh["cases"]])
        for was, now in zip(saved["cases"], fresh["cases"]):
            self.assertEqual(was["bars"], now["bars"], was["name"])
            self.assertEqual(was["filings"], now["filings"], was["name"])
            for label, want in was["expected"].items():
                got = now["expected"][label]
                self.assertEqual(set(want), set(got))
                for key, value in want.items():
                    if isinstance(value, float):
                        self.assertAlmostEqual(value, got[key], places=9, msg=f"{was['name']} {label} {key}")
                    else:
                        self.assertEqual(value, got[key], f"{was['name']} {label} {key}")

    def test_the_ranking_case_is_what_the_test_gives(self):
        import make_design_m_fixture as fixture

        saved = json.loads(fixture.OUT.read_text(encoding="utf-8"))["ranking"]
        fresh = json.loads(json.dumps(fixture.build()["ranking"]))
        self.assertEqual(saved["stocks"], fresh["stocks"])
        self.assertEqual(saved["scored"], fresh["scored"])
        self.assertEqual(saved["topHalf"], fresh["topHalf"])
        self.assertEqual(list(saved["expected"]), list(fresh["expected"]))
        for ticker, want in saved["expected"].items():
            self.assertEqual(want["rank"], fresh["expected"][ticker]["rank"], ticker)
            self.assertAlmostEqual(want["score"], fresh["expected"][ticker]["score"], places=9)
        # The cases that matter are in it: a bank and two stocks short a figure are unranked,
        # two stocks share a score, and an odd count makes the top half's edge ceil(n / 2).
        self.assertNotIn("BANK", saved["expected"])
        self.assertNotIn("S09", saved["expected"])
        self.assertNotIn("S11", saved["expected"])
        self.assertEqual(saved["expected"]["S02"]["score"], saved["expected"]["S05"]["score"])
        self.assertEqual(saved["expected"]["S05"]["rank"], saved["expected"]["S02"]["rank"] + 1)
        self.assertEqual(saved["scored"] % 2, 1)
        self.assertEqual(saved["topHalf"], -(-saved["scored"] // 2))

    def test_the_cases_reach_every_rule(self):
        import make_design_m_fixture as fixture

        cases = fixture.build()["cases"]
        full = [c["expected"]["every month published"] for c in cases]
        self.assertEqual([e["source"] for e in full],
                         [ds.FROM_OPERATING, ds.FROM_LINES, ds.FROM_GROSS, None])
        # Worked by hand in the generator's comments.
        self.assertAlmostEqual(full[0]["cashProfitability"], 0.264)
        self.assertAlmostEqual(full[0]["cashValue"], 0.33)
        self.assertAlmostEqual(full[1]["netPayoutYield"], 0.4 / 25 - (80 / 84 - 1))
        self.assertIsNone(full[2]["cashValue"])
        self.assertEqual(full[0]["shareCountsSetAside"], 1)
        estimated = [c["expected"]["the latest two months missing"] for c in cases]
        self.assertTrue(all(e["momentumEstimatedMonths"] == 2 for e in estimated))
        stale = [c["expected"]["four months missing: the figure as it last stood"] for c in cases]
        self.assertTrue(all(e["momentumMonth"] == "2026-05" for e in stale))


class OnTheDay(unittest.TestCase):
    """The live estimate of residual momentum: not part of the test, which had every month."""

    def setUp(self):
        import make_design_m_fixture as fixture
        import random

        self.factors = fixture.market_factors(random.Random(3))
        rng = random.Random(4)
        self.returns = {m: (1.2 * f[0] + f[3]) / 100 + rng.gauss(0, 0.02)
                        for m, f in self.factors.items()}
        self.market = {m: (f[0] + f[3]) / 100 for m, f in self.factors.items()}

    def test_with_every_month_published_it_is_the_tests_figure(self):
        exact = ds.residual_momentum(self.returns, self.factors, "2026-09")
        self.assertEqual(ds.residual_momentum_live(self.returns, self.factors, "2026-09", {}),
                         (exact, 0))

    def test_missing_months_are_estimated_from_the_market(self):
        import random

        through_july = {m: f for m, f in self.factors.items() if m <= "2026-07"}
        value, estimated = ds.residual_momentum_live(self.returns, through_july, "2026-09",
                                                     self.market)
        self.assertEqual(estimated, 2)
        self.assertIsNotNone(value)
        # No market return for a missing month: nothing to estimate from.
        self.assertEqual(ds.residual_momentum_live(self.returns, through_july, "2026-09", {}),
                         (None, 0))

        # Across many stocks the estimate ranks them much as the true figure does, which is
        # what it is for. (On real companies the rank correlation is about 0.95.)
        rng = random.Random(5)
        true, live = [], []
        for _ in range(80):
            b = [rng.uniform(0.6, 1.5), rng.uniform(-0.5, 0.8), rng.uniform(-0.6, 0.6)]
            r = {m: (b[0] * f[0] + b[1] * f[1] + b[2] * f[2] + f[3]) / 100 + rng.gauss(0, 0.04)
                 for m, f in self.factors.items()}
            true.append(ds.residual_momentum(r, self.factors, "2026-09"))
            live.append(ds.residual_momentum_live(r, through_july, "2026-09", self.market)[0])
        rank = lambda xs: np.argsort(np.argsort(xs))  # noqa: E731
        self.assertGreater(float(np.corrcoef(rank(true), rank(live))[0, 1]), 0.85)

    def test_too_many_missing_months_fall_back_to_the_last_figure(self):
        through_may = {m: f for m, f in self.factors.items() if m <= "2026-05"}
        self.assertEqual(ds.residual_momentum_live(self.returns, through_may, "2026-09",
                                                   self.market), (None, 0))
        value, month, estimated = ds.momentum_on_the_day(self.returns, through_may, "2026-09",
                                                         self.market)
        self.assertEqual((month, estimated), ("2026-05", 0))
        self.assertEqual(value, ds.residual_momentum(self.returns, through_may, "2026-05"))


if __name__ == "__main__":
    unittest.main()
