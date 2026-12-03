#!/usr/bin/env python3
"""Writes src/lib/designM.fixture.json: made-up companies with the figures the research code
(scripts/design_signals.py) gives for them.

Two tests hold to that file. src/lib/designM.test.ts runs the app's code on the cases and expects
these figures. scripts/test_design_signals.py works the figures out again and expects the file
to match, so the file can't drift from the research code. Change a case here, run this, and both
sides are checked against the new file.

The companies are invented to reach each rule: the three ways cash profit is read, a label that
changes part-way, a filing after the cutoff, a balance a few days off the year-before date, a
split, an impossible share count, and market factors missing for the latest months.

Usage:
  python scripts/make_design_m_fixture.py
"""
from __future__ import annotations

import json
import random
import sys
from datetime import date, timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import design_signals as ds  # noqa: E402
import design_test as dt  # noqa: E402

OUT = bhp.ROOT / "src" / "lib" / "designM.fixture.json"
M = 1_000_000
FIRST_MONTH = (2023, 5)
LAST_MONTH = (2026, 10)


def fact(end: str, val: float, filed: str, start: str | None = None, form: str = "10-Q"
         ) -> dict[str, Any]:
    out: dict[str, Any] = {"end": end, "val": val, "filed": filed, "form": form}
    if start:
        out["start"] = start
    return out


def last_business_day(year: int, month: int) -> date:
    d = date(year + month // 12, month % 12 + 1, 1) - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


def months() -> list[tuple[int, int]]:
    out, (y, m) = [], FIRST_MONTH
    while (y, m) <= LAST_MONTH:
        out.append((y, m))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def market_factors(rng: random.Random) -> dict[str, list[float]]:
    return {f"{y}-{m:02d}": [round(rng.gauss(0.8, 4.0), 2), round(rng.gauss(0.1, 2.5), 2),
                             round(rng.gauss(0.0, 2.5), 2), 0.35]
            for y, m in months()}


def bars_for(rng: random.Random, factors: dict[str, list[float]], close_at_end: float,
             dividends: dict[str, float], split: tuple[str, float] | None) -> list[list[Any]]:
    """One bar at each month's last business day, and on each dividend and split day. The
    adjusted close follows the market factors plus noise; the traded close is level, lower by
    the split factor from the split day on."""
    adj = 20.0
    days: dict[str, list[Any]] = {}
    for y, m in months():
        f = factors[f"{y}-{m:02d}"]
        r = 0.003 + (1.1 * f[0] + 0.4 * f[1] - 0.2 * f[2] + f[3]) / 100 + rng.gauss(0, 0.03)
        adj *= 1 + r
        days[last_business_day(y, m).isoformat()] = [round(adj, 4), 0.0, 1.0]
    for day, paid in dividends.items():
        days.setdefault(day, [None, 0.0, 1.0])[1] = paid
    if split:
        days.setdefault(split[0], [None, 0.0, 1.0])[2] = split[1]
    out, last_adj = [], 20.0
    for day in sorted(days):
        a, paid, factor = days[day]
        last_adj = a if a is not None else last_adj
        after = split is None or day >= split[0]
        close = close_at_end if after else close_at_end * (split[1] if split else 1)
        out.append([day, close, last_adj, paid, factor])
    return out


def companies(rng: random.Random, factors: dict[str, list[float]]) -> list[dict[str, Any]]:
    y25, h25, h26 = ("2025-01-01", "2025-12-31"), ("2025-01-01", "2025-06-30"), ("2026-01-01", "2026-06-30")

    def flows(tag_25: str, tag_26: str, year: float, half_25: float, half_26: float
              ) -> dict[str, list[dict[str, Any]]]:
        """A year, its first half and this year's first half: twelve months is the year plus
        this half less last year's half. The 2026 half may sit under a newer label."""
        out: dict[str, list[dict[str, Any]]] = {}
        out.setdefault(tag_25, []).extend([
            fact(y25[1], year * M, "2026-02-10", y25[0], "10-K"),
            fact(h25[1], half_25 * M, "2025-07-29", h25[0]),
        ])
        out.setdefault(tag_26, []).append(fact(h26[1], half_26 * M, "2026-07-28", h26[0]))
        return out

    def balances(tag: str, now: float, then: float, then_date: str = "2025-06-30"
                 ) -> dict[str, list[dict[str, Any]]]:
        return {tag: [fact("2026-06-30", now * M, "2026-07-28"),
                      fact(then_date, then * M, "2025-07-29")]}

    alder: dict[str, list[dict[str, Any]]] = {}
    for part in (
        flows("OperatingIncomeLoss", "OperatingIncomeLoss", 1000, 480, 560),
        # R&D moved from the label that leaves out bought-in research to the plain one.
        flows("ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
              "ResearchAndDevelopmentExpense", 200, 90, 110),
        balances("Assets", 5000, 4600),
        balances("AccountsReceivableNetCurrent", 700, 640),
        balances("InventoryNet", 300, 310),
        balances("AccountsPayableCurrent", 420, 380),
        balances("ContractWithCustomerLiabilityCurrent", 150, 120),
    ):
        for tag, facts in part.items():
            alder.setdefault(tag, []).extend(facts)
    # The second quarter alone is filed too: the longer period to the same end is the one used.
    alder["OperatingIncomeLoss"].append(fact("2026-06-30", 290 * M, "2026-07-28", "2026-04-01"))
    # A restatement filed inside the two business days before September 30 doesn't count yet.
    alder["Assets"].append(fact("2026-06-30", 9999 * M, "2026-09-29"))
    alder["dei:EntityCommonStockSharesOutstanding"] = [
        fact("2025-07-21", 104 * M, "2025-07-29"),
        fact("2025-10-20", 101_500, "2025-10-28"),  # filed in thousands: set aside
        fact("2026-01-30", 102 * M, "2026-02-10", form="10-K"),
        fact("2026-07-20", 100 * M, "2026-07-28"),
    ]

    birch: dict[str, list[dict[str, Any]]] = {}
    for part in (
        # No operating income line: revenue (under a label that changed), cost and SG&A.
        flows("SalesRevenueNet", "RevenueFromContractWithCustomerExcludingAssessedTax",
              2000, 950, 1050),
        flows("CostOfRevenue", "CostOfRevenue", 1200, 580, 620),
        flows("SellingGeneralAndAdministrativeExpense", "SellingGeneralAndAdministrativeExpense",
              400, 190, 210),
        balances("Assets", 3000, 2800),
        # Last year's balance sheet was dated two days earlier.
        balances("InventoryNet", 250, 230, "2025-06-28"),
    ):
        for tag, facts in part.items():
            birch.setdefault(tag, []).extend(facts)
    # Counts filed before the 4-for-1 split of March 2, 2026 are in the old share terms.
    birch["CommonStockSharesOutstanding"] = [
        fact("2025-06-30", 21 * M, "2025-07-29"),
        fact("2025-12-31", 20.5 * M, "2026-02-10", form="10-K"),
        fact("2026-06-30", 80 * M, "2026-07-28"),
    ]

    cedar: dict[str, list[dict[str, Any]]] = {}
    for part in (
        # Only a gross profit line: cash profitability from it, and no cash value.
        flows("GrossProfit", "GrossProfit", 300, 140, 160),
        flows("Revenues", "Revenues", 900, 430, 470),
        balances("Assets", 1600, 1500),
    ):
        for tag, facts in part.items():
            cedar.setdefault(tag, []).extend(facts)
    # Several share classes: only the weighted average is filed, for periods.
    cedar["WeightedAverageNumberOfDilutedSharesOutstanding"] = [
        fact(h25[1], 50 * M, "2025-07-29", h25[0]),
        fact(y25[1], 50 * M, "2026-02-10", y25[0], "10-K"),
        fact(h26[1], 48 * M, "2026-07-28", h26[0]),
    ]

    quarterly = {"2025-11-14": 0.25, "2026-02-13": 0.25, "2026-05-15": 0.25, "2026-08-14": 0.25}
    around_split = {"2025-12-10": 0.40, "2026-02-20": 0.40, "2026-06-10": 0.10, "2026-09-10": 0.10}
    return [
        {"name": "Alder: operating income, R&D under two labels, a share count filed in thousands",
         "bars": bars_for(rng, factors, 40.0, quarterly, None), "filings": alder},
        {"name": "Birch: revenue, cost and SG&A, with a 4-for-1 split in the year",
         "bars": bars_for(rng, factors, 25.0, around_split, ("2026-03-02", 4.0)),
         "filings": birch},
        {"name": "Cedar: gross profit only, and only a weighted share count",
         "bars": bars_for(rng, factors, 12.0, {}, None), "filings": cedar},
        {"name": "Dogwood: no filings that can be used",
         "bars": bars_for(rng, factors, 8.0, {}, None),
         "filings": {"Assets": [fact("2024-06-30", 100 * M, "2024-07-30")]}},
    ]


def expected(case: dict[str, Any], day: str, factors: dict[str, list[float]],
             market: dict[str, float]) -> dict[str, Any]:
    """The figures the research code gives for one made-up company at one date, as
    scripts/design_signals.py works out a row, with the app's on-the-day momentum."""
    t = date.fromisoformat(day)
    series = ds.Series.from_bars([
        {"date": d, "close": c, "adjClose": a, "divCash": v, "splitFactor": s}
        for d, c, a, v, s in case["bars"]])
    p = series.prices
    i = p.index_on_or_before(t)
    assert i is not None
    close = float(p.close[i])
    company, dropped = ds.without_miscounts(case["filings"])
    row: dict[str, Any] = {"cashProfitability": None, "cashValue": None,
                           "netPayoutYield": None, "source": None}
    mv = bhp.market_value(company, t, close, lambda filed: p.splits_between(filed, t))
    profit, assets, source = ds.cash_profit(company, t)
    if profit is not None and assets:
        row["cashProfitability"], row["source"] = profit / assets, source
        if source != ds.FROM_GROSS and mv:
            row["cashValue"] = profit / mv
    change = ds.share_change(company, t, lambda a, b: p.splits_between(a, b))
    if change is not None and close > 0:
        paid = series.dividends_between(bhp._years(t, -1), p.dates[i])
        row["netPayoutYield"] = paid / close - change
    value, month, estimated = ds.momentum_on_the_day(
        ds.monthly_returns(series), factors, f"{t.year}-{t.month:02d}", market)
    row.update(residualMomentum=value, momentumMonth=month, momentumEstimatedMonths=estimated,
               shareCountsSetAside=len(dropped))
    return row


NAMES = {"cashProfitability": "Cash profitability", "cashValue": "Cash value",
         "netPayoutYield": "Net payout yield", "residualMomentum": "Residual momentum"}


def ranking(rng: random.Random) -> dict[str, Any]:
    """A made-up list and the score and rank the test's code (scripts/design_test.py) gives each
    stock: ties in a figure, ties in the score, a stock missing a figure, a financial company
    with every figure, and an odd count so the top half's edge is tested."""
    stocks = []
    for i in range(14):
        stocks.append({
            "ticker": f"S{i:02d}", "sic": 3570,
            "figures": {
                "cashProfitability": round(rng.uniform(0.02, 0.45), 4),
                "cashValue": round(rng.uniform(0.01, 0.2), 4),
                "netPayoutYield": round(rng.uniform(-0.03, 0.09), 4),
                "residualMomentum": round(rng.gauss(0, 1.5), 4),
            }})
    # Two stocks alike in every figure: the same score, ranked by ticker.
    stocks[5]["figures"] = dict(stocks[2]["figures"])
    # A tie in one figure only.
    stocks[7]["figures"]["cashValue"] = stocks[3]["figures"]["cashValue"]
    # No cash value (its cash profit was read from gross profit): no score.
    stocks[9]["figures"]["cashValue"] = None
    # No market factors yet for this one: no score either.
    stocks[11]["figures"]["residualMomentum"] = None
    # A bank with every figure is still not ranked, and doesn't count in anyone's percentile.
    stocks.append({"ticker": "BANK", "sic": 6021,
                   "figures": {"cashProfitability": 0.9, "cashValue": 0.9,
                               "netPayoutYield": 0.9, "residualMomentum": 9.0}})
    # No industry code yet: ranked like any other.
    stocks.append({"ticker": "NOSIC", "sic": None,
                   "figures": {"cashProfitability": 0.3, "cashValue": 0.1,
                               "netPayoutYield": 0.02, "residualMomentum": 0.4}})
    pool = {s["ticker"]: {NAMES[k]: v for k, v in s["figures"].items()}
            for s in stocks if not bhp.is_financial(s["sic"])}
    scores = dt.design_scores(pool, dt.DESIGNS["M"])
    order = dt.ranked(scores)
    return {
        "stocks": stocks,
        "expected": {t: {"score": scores[t], "rank": order.index(t) + 1} for t in order},
        "scored": len(order),
        # The test's sell line: ranks 1 to this many are inside the top half.
        "topHalf": __import__("math").ceil(dt.Rules().sell_line * len(order)),
    }


def build() -> dict[str, Any]:
    rng = random.Random(20261130)
    factors = market_factors(rng)
    # The market's own return in the months a factor file may still be missing.
    market = {m: round((factors[m][0] + factors[m][3]) / 100 + rng.gauss(0, 0.002), 6)
              for m in ("2026-07", "2026-08", "2026-09")}
    cases = companies(rng, factors)
    day = "2026-09-30"
    published = {
        "every month published": "2026-09",
        "the latest month missing": "2026-08",
        "the latest two months missing": "2026-07",
        "four months missing: the figure as it last stood": "2026-05",
    }
    for case in cases:
        case["expected"] = {
            label: expected(case, day, {m: f for m, f in factors.items() if m <= through}, market)
            for label, through in published.items()}
    return {
        "note": "Written by scripts/make_design_m_fixture.py. Don't edit by hand.",
        "date": day,
        "factors": factors,
        "market": market,
        "publishedThrough": published,
        "cases": cases,
        "ranking": ranking(random.Random(45151525)),
    }


def main() -> int:
    OUT.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"Wrote {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
