#!/usr/bin/env python3
"""
Build a quarterly, point-in-time historical panel (2016 Q1 to the last quarter whose next quarter
has finished) for the Regression Explorer: data/historical_panel.csv, one row per stock per
quarter. A standalone offline tool: it doesn't touch the web app.

Usage (PowerShell, from the repo root):

    pip install -r scripts/requirements.txt
    $env:TIINGO_API_KEY = "<your Tiingo key>"          # read from the environment, never printed
    $env:SEC_USER_AGENT = "Your Name you@example.com"  # the SEC asks for a name and an email
    # In the app: Shares > Watchlist > Download CSV, saved as data/watchlist.csv
    python scripts/build_historical_panel.py
    python scripts/build_historical_panel.py --weights 30,25,25,20 --rank-within sector

Re-run until every ticker is cached. Tiingo's free plan allows 50 requests an hour per account,
and the app uses the same account, so the script stops at --per-hour (default 40) requests in the
last hour and says how far it got ("40/150 cached - re-run after 14:05"). Everything fetched is
kept in data/cache/ (prices, SEC company facts, SEC company info), so a re-run only asks for
what's missing. --offline builds from the cache alone; --refresh-prices 30 fetches again any
price file older than 30 days, so later quarters appear. data/ is gitignored.

Columns: Row (TICKER_YYYY-Q#), Period (YYYY-Q#), Sector, ten research features, the app's own
eight figures, Factor score, Factor rank, and Target_Fwd_1Q_VolScaled. Rows are ordered by
period, then ticker, so the Explorer reads periods in time order. In the Explorer, pick Period as
the Period / group column and blocked folds for time-ordered validation.

The app's own figures and score: the eight "More numbers" figures under the same names and in
the same units as the Explorer's watchlist table ("Earnings yield (%)", "Book-to-market", ...),
worked out by the app's rules (src/lib/fundamentals.ts), and the factor score and rank among that
quarter's stocks by the app's rules (src/lib/factorScore.ts), with --weights and --rank-within as
set in the app's Factor score settings. A setup fitted on these columns reads today's watchlist
table by the same names. src/lib/appAgreement.fixture.json holds cases the app's tests and this
script's tests must both reproduce exactly (CI runs both). The one intended difference: here a
figure is what was filed by the cutoff; the app uses the latest filing of each period.

Point in time: for a quarter ending on day t, a filing figure counts only if it was filed on or
before t minus 2 business days (a later restatement never rewrites an earlier quarter); prices are
the last close on or before t. Twelve-month flows are rebuilt from 10-K and 10-Q year-to-date
figures. Financials (SIC 6000-6799) leave FCF_EV and CBOP / GP_TA blank.

Features, each oriented so higher is "more" of what its name says:
  FCF_EV           (operating cash flow - capital spending, 12 months) / (market value + debt - cash)
  EP_Pos           max(net income over 12 months / market value, 0)
  Neg_E_Flag       1 when 12-month net income is below 0, else 0
  BM               stockholders' equity / market value
  CBOP             (revenue - cost of revenue - (SG&A - R&D) - change in receivables - change in
                   inventory + change in payables + change in deferred revenue) / total assets;
                   a simplified cash-based operating profitability. Where revenue, cost of revenue
                   or SG&A aren't reported: gross profit / total assets (GP_TA). Missing balance
                   changes and R&D count as 0.
  Neg_Accruals     -(12-month net income - operating cash flow) / average total assets
  Neg_AssetGrowth  -(total assets / total assets a year before - 1)
  Mom_12_1_Vol     return from 252 to 21 trading days before t / annualized 252-day volatility
  Neg_Vol252       -(annualized volatility of the last 252 daily returns)
  Neg_MaxDD12m     the largest fall from a high over the last 252 trading days (0 or below)

Target_Fwd_1Q_VolScaled: the stock's total return from t to the next quarter-end (adjusted
closes), less that quarter's mean across the stocks, divided by the stock's 252-day volatility
known at t (annualized, floored at 12%). The latest quarter, whose next quarter hasn't finished,
is left out.

Month-end scores (data/monthly_scores.csv, for scripts/evaluate_panel.py): the same eight app
figures, factor score and rank at every month-end, with Fwd_1M_Return, the stock's total return to
the next month-end (adjusted closes). The app checks its Review rule at month-ends, so this is
what tests that rule as the app runs it. Same point-in-time rules; built from the same cache, so
it needs no extra requests. Months whose next month hasn't finished are left out. Its quarter-end
months carry the same scores as the panel's quarters.

Caveats: the universe is today's watchlist, so stocks that were delisted or dropped before today
are missing (survivorship bias). Market value uses the latest filed share count, which some
companies with several share classes don't report as one number (those ratios are blank).
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import sys
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable

import numpy as np
import pandas as pd

try:  # requests is only needed when fetching; the tests run without the network.
    import requests
except ImportError:  # pragma: no cover
    requests = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_TICKERS = ROOT / "data" / "watchlist.csv"
DEFAULT_CACHE = ROOT / "data" / "cache"
DEFAULT_OUT = ROOT / "data" / "historical_panel.csv"
DEFAULT_MONTHLY_OUT = ROOT / "data" / "monthly_scores.csv"

FIRST_QUARTER = (2016, 1)
PRICE_START = "2014-06-01"  # a year of history before 2016 Q1, with room for holidays
TRADING_YEAR = 252
TRADING_MONTH = 21
VOL_FLOOR = 0.12
STALE_DAYS = 200
SEC_MIN_INTERVAL = 0.25  # seconds between SEC requests: at most 4 a second
TICKER_RE = re.compile(r"^[A-Z][A-Z0-9.-]{0,9}$")

FEATURES = [
    "FCF_EV",
    "EP_Pos",
    "Neg_E_Flag",
    "BM",
    "CBOP",
    "Neg_Accruals",
    "Neg_AssetGrowth",
    "Mom_12_1_Vol",
    "Neg_Vol252",
    "Neg_MaxDD12m",
]
TARGET = "Target_Fwd_1Q_VolScaled"

# XBRL tags, in order of preference ("dei:" in front for the cover page, else us-gaap).
TAGS: dict[str, list[str]] = {
    "net_income": ["NetIncomeLoss", "ProfitLoss"],
    "equity": [
        "StockholdersEquity",
        "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
    ],
    "ocf": [
        "NetCashProvidedByUsedInOperatingActivities",
        "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
    ],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
    "revenue": [
        "Revenues",
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        "SalesRevenueNet",
    ],
    "cogs": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"],
    "sga": ["SellingGeneralAndAdministrativeExpense"],
    "rnd": ["ResearchAndDevelopmentExpense"],
    "gross_profit": ["GrossProfit"],
    # scripts/design_signals.py reads these two (amendment 1 to the registration).
    "operating_income": ["OperatingIncomeLoss"],
    "rnd_other": [
        "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
        "ResearchAndDevelopmentExpenseSoftwareExcludingAcquiredInProcessCost",
    ],
    "assets": ["Assets"],
    "receivables": ["AccountsReceivableNetCurrent"],
    "inventory": ["InventoryNet"],
    "payables": ["AccountsPayableCurrent"],
    "deferred_revenue": ["ContractWithCustomerLiabilityCurrent", "DeferredRevenueCurrent"],
    "lt_debt": ["LongTermDebt"],
    "lt_debt_noncurrent": ["LongTermDebtNoncurrent"],
    "lt_debt_current": ["LongTermDebtCurrent"],
    "st_borrowings": ["ShortTermBorrowings"],
    "commercial_paper": ["CommercialPaper"],
    "cash": [
        "CashAndCashEquivalentsAtCarryingValue",
        "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    ],
    "shares": [
        "dei:EntityCommonStockSharesOutstanding",
        "CommonStockSharesOutstanding",
        "WeightedAverageNumberOfDilutedSharesOutstanding",  # several share classes
    ],
}

# A company that re-registered with the SEC under a new number (a new holding company, a merger)
# keeps its ticker, but the ticker's number then holds filings only from that day on. These are
# the numbers the same ticker filed under before, so its history isn't cut short. Checked
# against data.sec.gov/submissions on 2026-11-29; add a line when a ticker's filing figures
# start years after its prices do.
PREDECESSOR_CIKS: dict[str, list[int]] = {
    "XOM": [34088],  # Exxon Mobil Corp, until ExxonMobil Holdings Corp took the ticker in 2026
    "BLK": [1364742],  # BlackRock Inc. until October 2024 (now BlackRock Finance, Inc.)
    "APO": [1411494],  # Apollo Global Management until January 2022 (now Apollo Asset Management)
}


# --------------------------------------------------------------------------------------------
# Tickers


def read_tickers(path: Path) -> list[str]:
    """Tickers from the app's Watchlist CSV (a Ticker column) or a plain list (commas, spaces or
    new lines). Upper-cased, de-duplicated, in order; anything that isn't a ticker is skipped."""
    text = path.read_text(encoding="utf-8-sig")
    first = text.splitlines()[0] if text.strip() else ""
    if "Ticker" in [c.strip() for c in first.split(",")]:
        raw = [row.get("Ticker", "") for row in csv.DictReader(text.splitlines())]
    else:
        raw = re.split(r"[\s,]+", text)
    seen: list[str] = []
    for t in raw:
        t = t.strip().upper()
        if TICKER_RE.match(t) and t not in seen:
            seen.append(t)
    return seen


# --------------------------------------------------------------------------------------------
# Quarters and dates


def quarter_end(year: int, q: int) -> date:
    month = q * 3
    nxt = date(year + (month == 12), month % 12 + 1, 1)
    return nxt - timedelta(days=1)


def period_label(year: int, q: int) -> str:
    return f"{year}-Q{q}"


def quarters(first: tuple[int, int], today: date) -> list[tuple[int, int]]:
    """Calendar quarters from `first` to the last one ended by `today`."""
    out = []
    y, q = first
    while quarter_end(y, q) <= today:
        out.append((y, q))
        y, q = (y + (q == 4), q % 4 + 1)
    return out


def month_end(year: int, month: int) -> date:
    return date(year + (month == 12), month % 12 + 1, 1) - timedelta(days=1)


def month_label(year: int, month: int) -> str:
    return f"{year}-{month:02d}"


def months(first: tuple[int, int], today: date) -> list[tuple[int, int]]:
    """Calendar months from the first month of quarter `first` to the last one ended by `today`."""
    out = []
    y, m = first[0], (first[1] - 1) * 3 + 1
    while month_end(y, m) <= today:
        out.append((y, m))
        y, m = (y + (m == 12), m % 12 + 1)
    return out


def filing_cutoff(t: date) -> date:
    """The last filing date that counts for quarter-end t: two business days before it."""
    return np.busday_offset(np.datetime64(t), -2, roll="backward").astype(object)


# --------------------------------------------------------------------------------------------
# Prices


@dataclass
class Prices:
    dates: list[date]
    close: np.ndarray  # as traded
    adj: np.ndarray  # split- and dividend-adjusted
    split: np.ndarray  # 1 on most days; 10 on a 10-for-1 split day

    @staticmethod
    def from_tiingo(bars: list[dict[str, Any]]) -> "Prices":
        rows = sorted(
            (
                (date.fromisoformat(b["date"][:10]), float(b["close"]), float(b["adjClose"]),
                 float(b.get("splitFactor", 1) or 1))
                for b in bars
                if b.get("close") and b.get("adjClose")
            ),
            key=lambda r: r[0],
        )
        return Prices(
            dates=[r[0] for r in rows],
            close=np.array([r[1] for r in rows]),
            adj=np.array([r[2] for r in rows]),
            split=np.array([r[3] for r in rows]),
        )

    def index_on_or_before(self, d: date, max_gap: int = 7) -> int | None:
        """The last trading day on or before d (within max_gap days), as an index."""
        lo, hi = 0, len(self.dates) - 1
        found = None
        while lo <= hi:
            mid = (lo + hi) // 2
            if self.dates[mid] <= d:
                found = mid
                lo = mid + 1
            else:
                hi = mid - 1
        if found is None or (d - self.dates[found]).days > max_gap:
            return None
        return found

    def splits_between(self, after: date, through: date) -> float:
        """Splits after one date up to another, multiplied: today's shares per share then."""
        f = 1.0
        for d, s in zip(self.dates, self.split):
            if after < d <= through and s != 1:
                f *= s
        return f


def price_features(p: Prices, i: int) -> dict[str, float | None]:
    """Volatility, 12-1 momentum and 12-month drawdown at trading-day index i (adjusted)."""
    out: dict[str, float | None] = {"vol": None, "mom": None, "maxdd": None}
    if i >= TRADING_YEAR:
        window = p.adj[i - TRADING_YEAR : i + 1]
        r = window[1:] / window[:-1] - 1
        out["vol"] = float(np.std(r, ddof=1) * math.sqrt(TRADING_YEAR))
        out["mom"] = float(p.adj[i - TRADING_MONTH] / p.adj[i - TRADING_YEAR] - 1)
    if i >= TRADING_YEAR - 1:
        window = p.adj[i - TRADING_YEAR + 1 : i + 1]
        peak = np.maximum.accumulate(window)
        out["maxdd"] = float(np.min(window / peak - 1))
    return out


# --------------------------------------------------------------------------------------------
# Filings, point in time


def _days(a: date, b: date) -> int:
    return (b - a).days


def _from_reports(f: dict[str, Any]) -> bool:
    form = f.get("form")
    return form is None or bool(re.match(r"^10-[KQ]", str(form)))


def known_facts(facts: Iterable[dict[str, Any]], t: date, cutoff: date) -> list[dict[str, Any]]:
    """Facts for periods ending by t that were filed by the cutoff, one per period: the latest
    filing of it by then (a restatement filed later doesn't count)."""
    best: dict[tuple[str | None, str], dict[str, Any]] = {}
    for f in facts:
        if not _from_reports(f):
            continue
        end = date.fromisoformat(f["end"])
        filed = date.fromisoformat(f["filed"])
        if end > t or filed > cutoff:
            continue
        key = (f.get("start"), f["end"])
        if key not in best or f["filed"] > best[key]["filed"]:
            best[key] = f
    return list(best.values())


def market_value(
    company: dict[str, list[dict[str, Any]]],
    t: date,
    close: float,
    splits_since: Callable[[date], float],
) -> float | None:
    """The close at t times the latest share count of any kind filed by the cutoff and no more
    than STALE_DAYS old (the diluted weighted average too), adjusted for splits since it was
    filed. None where no count is filed, as for a company with several share classes."""
    cutoff = filing_cutoff(t)
    counts = [f for f in pick_tag(company, "shares", t, cutoff)
              if _days(date.fromisoformat(f["end"]), t) <= STALE_DAYS]
    if not counts:
        return None
    latest = max(counts, key=lambda f: f["end"])
    shares = float(latest["val"]) * splits_since(date.fromisoformat(latest["filed"]))
    return close * shares if shares > 0 else None


def pick_tag(company: dict[str, list[dict[str, Any]]], concept: str, t: date, cutoff: date):
    """The concept's known facts from whichever of its tags has the most recent period."""
    chosen: list[dict[str, Any]] = []
    latest = ""
    for tag in TAGS[concept]:
        facts = known_facts(company.get(tag, []), t, cutoff)
        end = max((f["end"] for f in facts), default="")
        if end > latest:
            chosen, latest = facts, end
    return chosen


def ttm(facts: list[dict[str, Any]], t: date) -> float | None:
    """Twelve months to the latest period: its year-to-date figure, plus the last full year, less
    the same months a year before. None without all three or when the latest period is stale."""
    periods = []
    for f in facts:
        if not f.get("start"):
            continue
        s, e = date.fromisoformat(f["start"]), date.fromisoformat(f["end"])
        days = _days(s, e)
        if 80 <= days <= 380:
            periods.append((s, e, days, float(f["val"])))
    if not periods:
        return None
    end = max(p[1] for p in periods)
    if _days(end, t) > STALE_DAYS:
        return None
    latest = max((p for p in periods if p[1] == end), key=lambda p: p[2])
    if latest[2] >= 350:
        return latest[3]
    start = latest[0]
    year = next(
        (p for p in periods if p[2] >= 350 and abs(_days(p[1], start - timedelta(days=1))) <= 7),
        None,
    )
    before = next(
        (
            p
            for p in periods
            if abs(p[2] - latest[2]) <= 15
            and abs(_days(p[0], _years(start, -1))) <= 10
            and abs(_days(p[1], _years(latest[1], -1))) <= 10
        ),
        None,
    )
    if year is None or before is None:
        return None
    return year[3] + latest[3] - before[3]


def _years(d: date, n: int) -> date:
    try:
        return d.replace(year=d.year + n)
    except ValueError:  # 29 February
        return d.replace(year=d.year + n, day=28)


def balance_date(company, t: date, cutoff: date) -> date | None:
    """The latest balance-sheet date known by the cutoff (within 200 days of t)."""
    ends = [
        date.fromisoformat(f["end"])
        for c in ("assets", "equity", "cash")
        for f in pick_tag(company, c, t, cutoff)
        if not f.get("start")
    ]
    if not ends:
        return None
    d = max(ends)
    return d if _days(d, t) <= STALE_DAYS else None


def balance(facts: list[dict[str, Any]], on: date, tolerance: int = 0) -> float | None:
    """The balance on a date (or within `tolerance` days of it), as known."""
    hits = [
        f
        for f in facts
        if not f.get("start") and abs(_days(date.fromisoformat(f["end"]), on)) <= tolerance
    ]
    if not hits:
        return None
    return float(min(hits, key=lambda f: abs(_days(date.fromisoformat(f["end"]), on)))["val"])


def is_financial(sic: int | None) -> bool:
    return sic is not None and 6000 <= sic <= 6799


def filing_features(
    company: dict[str, list[dict[str, Any]]],
    t: date,
    close: float,
    splits_since: Callable[[date], float],
    financial: bool,
) -> dict[str, float | None]:
    """The seven filing-based features at quarter-end t, from what was filed by the cutoff."""
    cutoff = filing_cutoff(t)
    out: dict[str, float | None] = {k: None for k in FEATURES if k not in
                                    ("Mom_12_1_Vol", "Neg_Vol252", "Neg_MaxDD12m")}
    d = balance_date(company, t, cutoff)
    if d is None:
        return out
    get = lambda c: pick_tag(company, c, t, cutoff)  # noqa: E731
    flow = lambda c: ttm(get(c), t)  # noqa: E731

    mv = market_value(company, t, close, splits_since)

    assets = balance(get("assets"), d)
    assets_before = balance(get("assets"), _years(d, -1), tolerance=20)
    equity = balance(get("equity"), d)
    cash = balance(get("cash"), d)
    ni = flow("net_income")
    ocf = flow("ocf")
    capex = flow("capex")

    if ni is not None:
        out["Neg_E_Flag"] = 1.0 if ni < 0 else 0.0
        if mv:
            out["EP_Pos"] = max(ni / mv, 0.0)
    if equity is not None and mv:
        out["BM"] = equity / mv
    if assets and assets_before and assets_before > 0:
        out["Neg_AssetGrowth"] = -(assets / assets_before - 1)
    if ni is not None and ocf is not None and assets and assets > 0:
        avg = (assets + assets_before) / 2 if assets_before else assets
        out["Neg_Accruals"] = -(ni - ocf) / avg

    if not financial:
        lt = balance(get("lt_debt"), d)
        if lt is None:
            nc, cur = balance(get("lt_debt_noncurrent"), d), balance(get("lt_debt_current"), d)
            lt = None if nc is None and cur is None else (nc or 0) + (cur or 0)
        stb, cp = balance(get("st_borrowings"), d), balance(get("commercial_paper"), d)
        debt = None if lt is None and stb is None and cp is None else (lt or 0) + (stb or 0) + (cp or 0)
        if mv and debt is not None and cash is not None and ocf is not None and capex is not None:
            ev = mv + debt - cash
            if ev > 0:
                out["FCF_EV"] = (ocf - capex) / ev

        rev, cogs, sga = flow("revenue"), flow("cogs"), flow("sga")
        if assets and assets > 0:
            if rev is not None and cogs is not None and sga is not None:
                rnd = flow("rnd") or 0.0

                def change(c: str) -> float:
                    now, then = balance(get(c), d), balance(get(c), _years(d, -1), tolerance=20)
                    return (now - then) if now is not None and then is not None else 0.0

                op = rev - cogs - (sga - rnd)
                accruals = change("receivables") + change("inventory") - change("payables") - change(
                    "deferred_revenue"
                )
                out["CBOP"] = (op - accruals) / assets
            else:
                # The filed gross-profit line, else revenue less its direct cost (as the app).
                gp = flow("gross_profit")
                if gp is None and rev is not None and cogs is not None:
                    gp = rev - cogs
                if gp is not None:
                    out["CBOP"] = gp / assets
    return out


# --------------------------------------------------------------------------------------------
# The app's own figures and factor score
#
# The same eight figures as the app's Watchlist ("More numbers"), under the same column names and
# in the same units as the Regression Explorer's watchlist table, and the factor score worked out
# the same way (src/lib/fundamentals.ts, src/lib/factorScore.ts). A setup fitted on this panel
# therefore reads today's watchlist table by the same names. src/lib/appAgreement.fixture.json
# holds cases both this file and the app's tests must reproduce exactly.

APP_COLUMNS = [  # src/lib/csv.ts MORE_COLUMNS, in its order
    "Return 12 to 1 months ago (%)",
    "Volatility 1 year (%)",
    "Max drawdown 1 year (%)",
    "Earnings yield (%)",
    "Book-to-market",
    "FCF yield on EV (%)",
    "Gross profitability (%)",
    "Asset growth 1 year (%)",
]
SCORE_COLUMNS = ["Factor score", "Factor rank"]
APP_METRIC_KEYS = ["prior11m", "vol1y", "maxDrawdown1y", "earningsYield", "bookToMarket",
                   "fcfYield", "grossProfitability", "assetGrowth"]
# Each pillar's figures and whether higher is better (src/lib/factorScore.ts METRICS).
PILLARS: dict[str, list[tuple[str, bool]]] = {
    "value": [("earningsYield", True), ("bookToMarket", True), ("fcfYield", True)],
    "quality": [("grossProfitability", True), ("assetGrowth", False)],
    "momentum": [("prior11m", True)],
    "lowVol": [("vol1y", False), ("maxDrawdown1y", True)],
}
DEFAULT_WEIGHTS = {"value": 30.0, "quality": 25.0, "momentum": 25.0, "lowVol": 20.0}
ASSET_DROP_BPS = -2500  # asset growth below -25%: a spin-off or sale, not ranked
MIN_SECTOR = 5

# src/lib/sectors.ts SIC_RANGES, first match wins (a test checks the two tables agree).
SIC_RANGES: list[tuple[int, int, str]] = [
    (2830, 2836, "Health care"),
    (2840, 2844, "Consumer staples"),
    (3570, 3579, "Technology"),
    (3630, 3639, "Consumer discretionary"),
    (3660, 3699, "Technology"),
    (3710, 3716, "Consumer discretionary"),
    (3841, 3851, "Health care"),
    (4610, 4619, "Energy"),
    (5122, 5122, "Health care"),
    (5140, 5149, "Consumer staples"),
    (5311, 5399, "Consumer staples"),
    (5400, 5499, "Consumer staples"),
    (5912, 5912, "Consumer staples"),
    (7370, 7379, "Technology"),
    (7810, 7841, "Communication"),
    (100, 999, "Consumer staples"),
    (1000, 1299, "Materials"),
    (1300, 1399, "Energy"),
    (1400, 1499, "Materials"),
    (1500, 1799, "Industrials"),
    (2000, 2199, "Consumer staples"),
    (2200, 2399, "Consumer discretionary"),
    (2400, 2499, "Materials"),
    (2500, 2599, "Consumer discretionary"),
    (2600, 2699, "Materials"),
    (2700, 2799, "Communication"),
    (2800, 2899, "Materials"),
    (2900, 2999, "Energy"),
    (3000, 3199, "Consumer discretionary"),
    (3200, 3399, "Materials"),
    (3400, 3999, "Industrials"),
    (4000, 4799, "Industrials"),
    (4800, 4899, "Communication"),
    (4900, 4999, "Utilities"),
    (5000, 5199, "Industrials"),
    (5200, 5999, "Consumer discretionary"),
    (6000, 6799, "Financials"),
    (7000, 7099, "Consumer discretionary"),
    (7200, 7299, "Consumer discretionary"),
    (7300, 7399, "Industrials"),
    (7500, 7599, "Consumer discretionary"),
    (7900, 7999, "Consumer discretionary"),
    (8000, 8099, "Health care"),
    (8700, 8799, "Industrials"),
]


def sector_of(sic: int | None) -> str | None:
    if sic is None:
        return None
    return next((s for a, b, s in SIC_RANGES if a <= sic <= b), "Other")


def js_round(x: float) -> int:
    """JavaScript's Math.round: halves go up (Python's round() goes to the even number)."""
    return int(math.floor(x + 0.5))


def to_bps(r: float | None) -> int | None:
    """A ratio in hundredths of a percent, as the app stores it; None when not finite."""
    return js_round(r * 10_000) if r is not None and math.isfinite(r) else None


def ttm_with_end(facts: list[dict[str, Any]], t: date) -> tuple[float, date] | None:
    """ttm() and the date its latest period ends (for matching revenue with its cost)."""
    value = ttm(facts, t)
    if value is None:
        return None
    ends = [date.fromisoformat(f["end"]) for f in facts
            if f.get("start") and 80 <= _days(date.fromisoformat(f["start"]),
                                              date.fromisoformat(f["end"])) <= 380]
    return value, max(ends)


def app_filing_figures(
    company: dict[str, list[dict[str, Any]]],
    t: date,
    close: float,
    splits_since: Callable[[date], float],
    financial: bool,
) -> dict[str, int | None]:
    """The app's five filing figures in hundredths of a percent (src/lib/fundamentals.ts), from
    what was filed by the cutoff."""
    out: dict[str, int | None] = {k: None for k in
                                  ("earningsYield", "bookToMarket", "fcfYield",
                                   "grossProfitability", "assetGrowth")}
    cutoff = filing_cutoff(t)
    d = balance_date(company, t, cutoff)
    if d is None:
        return out
    get = lambda c: pick_tag(company, c, t, cutoff)  # noqa: E731
    flow = lambda c: ttm(get(c), t)  # noqa: E731

    mv = market_value(company, t, close, splits_since)

    def over(a: float | None, b: float | None) -> int | None:
        return None if a is None or b is None or not b > 0 else to_bps(a / b)

    assets = balance(get("assets"), d)
    before = balance(get("assets"), _years(d, -1), tolerance=20)
    equity = balance(get("equity"), d)
    cash = balance(get("cash"), d)
    ni, ocf, capex = flow("net_income"), flow("ocf"), flow("capex")

    out["earningsYield"] = over(ni, mv)
    out["bookToMarket"] = over(equity, mv)
    if assets is not None and before is not None and before > 0:
        out["assetGrowth"] = to_bps(assets / before - 1)
    if financial:
        return out

    lt = balance(get("lt_debt"), d)
    if lt is None:
        nc, cur = balance(get("lt_debt_noncurrent"), d), balance(get("lt_debt_current"), d)
        lt = None if nc is None and cur is None else (nc or 0) + (cur or 0)
    stb, cp = balance(get("st_borrowings"), d), balance(get("commercial_paper"), d)
    debt = None if lt is None and stb is None and cp is None else (lt or 0) + (stb or 0) + (cp or 0)
    ev = mv + debt - cash if mv is not None and debt is not None and cash is not None else None
    if ocf is not None and capex is not None:
        out["fcfYield"] = over(ocf - capex, ev)

    filed = ttm_with_end(get("gross_profit"), t)
    rev, cost = ttm_with_end(get("revenue"), t), ttm_with_end(get("cogs"), t)
    worked = (rev[0] - cost[0], rev[1]) if rev and cost and rev[1] == cost[1] else None
    gp = filed[0] if filed and (worked is None or filed[1] >= worked[1]) else (
        worked[0] if worked else None)
    out["grossProfitability"] = over(gp, assets)
    return out


def app_price_figures(p: Prices, i: int) -> dict[str, int | None]:
    """The app's three price-history figures in hundredths of a percent."""
    pf = price_features(p, i)
    return {"prior11m": to_bps(pf["mom"]), "vol1y": to_bps(pf["vol"]),
            "maxDrawdown1y": to_bps(pf["maxdd"])}


def app_columns(figures: dict[str, int | None]) -> dict[str, float | None]:
    """The figures as the Explorer's watchlist table shows them: percent, book-to-market as is."""
    out: dict[str, float | None] = {}
    for name, key in zip(APP_COLUMNS, APP_METRIC_KEYS):
        v = figures.get(key)
        out[name] = None if v is None else (v / 10_000 if key == "bookToMarket" else v / 100)
    return out


def percentiles(values: list[float | None], higher: bool) -> list[float | None]:
    """0-100 among the values present, ties sharing the average; one value alone is 50."""
    present = sorted((v, i) for i, v in enumerate(values) if v is not None)
    out: list[float | None] = [None] * len(values)
    m = len(present)
    k = 0
    while k < m:
        j = k
        while j + 1 < m and present[j + 1][0] == present[k][0]:
            j += 1
        pct = 50.0 if m == 1 else ((k + j) / 2) / (m - 1) * 100
        for tt in range(k, j + 1):
            out[present[tt][1]] = pct if higher else 100 - pct
        k = j + 1
    return out


def app_scores(
    stocks: list[tuple[str, dict[str, int | None], str | None]],
    weights: dict[str, float] = DEFAULT_WEIGHTS,
    rank_within: str = "list",
) -> dict[str, tuple[float | None, int | None]]:
    """Factor score and rank for one quarter's stocks (ticker, figures in bps, sector), as the app
    works them out: percentiles (within the sector when asked and it has five figures), averaged
    into pillars, weighted; scored only with every weighted pillar."""
    n = len(stocks)
    pillar_scores: dict[str, list[float | None]] = {}
    for pillar, metrics in PILLARS.items():
        columns = []
        for key, higher in metrics:
            raw = [f.get(key) for _, f, _ in stocks]
            if key == "assetGrowth":
                raw = [None if v is not None and v < ASSET_DROP_BPS else v for v in raw]
            pct = percentiles(raw, higher)
            if rank_within == "sector":
                for sector in {s for _, _, s in stocks if s is not None}:
                    inside = [v if stocks[i][2] == sector else None for i, v in enumerate(raw)]
                    if sum(v is not None for v in inside) >= MIN_SECTOR:
                        own = percentiles(inside, higher)
                        pct = [own[i] if stocks[i][2] == sector else pct[i] for i in range(n)]
            columns.append(pct)
        pillar_scores[pillar] = [
            (sum(have) / len(have)) if (have := [c[i] for c in columns if c[i] is not None])
            else None
            for i in range(n)
        ]
    weighted = [p for p in PILLARS if weights.get(p, 0) > 0]
    total = sum(weights[p] for p in weighted)
    scores: list[float | None] = []
    for i in range(n):
        vals = [pillar_scores[p][i] for p in weighted]
        if not weighted or any(v is None for v in vals):
            scores.append(None)
        else:
            scores.append(sum(weights[p] * v for p, v in zip(weighted, vals)) / total)
    order = sorted((i for i in range(n) if scores[i] is not None),
                   key=lambda i: (-scores[i], stocks[i][0]))  # type: ignore[operator]
    rank = {i: k + 1 for k, i in enumerate(order)}
    return {stocks[i][0]: (scores[i], rank.get(i)) for i in range(n)}


# --------------------------------------------------------------------------------------------
# Panel


def build_rows(
    ticker: str,
    prices: Prices,
    company: dict[str, list[dict[str, Any]]] | None,
    sic: int | None,
    periods: list[tuple[int, int]],
) -> list[dict[str, Any]]:
    """One row per quarter with a price at its end: features, the forward return and the
    volatility the target is scaled by (the target itself needs the whole cross-section)."""
    rows = []
    for y, q in periods:
        t = quarter_end(y, q)
        i = prices.index_on_or_before(t)
        if i is None:
            continue
        pf = price_features(prices, i)
        ny, nq = (y + (q == 4), q % 4 + 1)
        j = prices.index_on_or_before(quarter_end(ny, nq))
        fwd = float(prices.adj[j] / prices.adj[i] - 1) if j is not None and j > i else None
        row: dict[str, Any] = {
            "Row": f"{ticker}_{period_label(y, q)}",
            "Period": period_label(y, q),
            "Sector": sector_of(sic),
            "_ticker": ticker,
            "_fwd": fwd,
            "_vol": pf["vol"],
        }
        splits = lambda filed, t=t: prices.splits_between(filed, t)  # noqa: E731
        close = float(prices.close[i])
        ff = (
            filing_features(company, t, close, splits, is_financial(sic))
            if company is not None
            else {}
        )
        row.update({k: ff.get(k) for k in FEATURES})
        mv = market_value(company, t, close, splits) if company is not None else None
        row[SIZE_COLUMN] = mv / 1e6 if mv is not None else None
        figures = app_figures(prices, i, company, sic, t)
        row["_figures"] = figures
        row.update(app_columns(figures))
        if pf["vol"]:
            row["Mom_12_1_Vol"] = pf["mom"] / pf["vol"] if pf["mom"] is not None else None
            row["Neg_Vol252"] = -pf["vol"]
        row["Neg_MaxDD12m"] = pf["maxdd"]
        rows.append(row)
    return rows


# Not a signal: it lets the evaluation ask how a result looks among the stocks that were already
# large at the time (scripts/evaluate_panel.py, "the largest then").
SIZE_COLUMN = "Market value ($M)"
OUT_COLUMNS = ["Row", "Period", "Sector", SIZE_COLUMN, *FEATURES, *APP_COLUMNS, *SCORE_COLUMNS]
MONTHLY_TARGET = "Fwd_1M_Return"
MONTHLY_COLUMNS = ["Ticker", "Month", "Sector", *APP_COLUMNS, *SCORE_COLUMNS, MONTHLY_TARGET]


def app_figures(
    prices: Prices,
    i: int,
    company: dict[str, list[dict[str, Any]]] | None,
    sic: int | None,
    t: date,
) -> dict[str, int | None]:
    """The app's eight figures at period-end t (prices to trading day i), in hundredths of a
    percent."""
    figures = app_price_figures(prices, i)
    if company is not None:
        splits = lambda filed: prices.splits_between(filed, t)  # noqa: E731
        figures.update(app_filing_figures(company, t, float(prices.close[i]), splits,
                                          is_financial(sic)))
    return figures


def build_month_rows(
    ticker: str,
    prices: Prices,
    company: dict[str, list[dict[str, Any]]] | None,
    sic: int | None,
    month_list: list[tuple[int, int]],
) -> list[dict[str, Any]]:
    """One row per month-end with a price: the app's figures and the return to the next
    month-end (scores need the whole month, so they come later)."""
    rows = []
    for y, m in month_list:
        t = month_end(y, m)
        i = prices.index_on_or_before(t)
        if i is None:
            continue
        ny, nm = (y + (m == 12), m % 12 + 1)
        j = prices.index_on_or_before(month_end(ny, nm))
        fwd = float(prices.adj[j] / prices.adj[i] - 1) if j is not None and j > i else None
        figures = app_figures(prices, i, company, sic, t)
        rows.append({"Ticker": ticker, "Month": month_label(y, m), "Sector": sector_of(sic),
                     "_figures": figures, MONTHLY_TARGET: fwd, **app_columns(figures)})
    return rows


def monthly_scores(
    rows: list[dict[str, Any]],
    weights: dict[str, float] = DEFAULT_WEIGHTS,
    rank_within: str = "list",
) -> pd.DataFrame:
    """Each month's factor score and rank over every stock priced at its end, as the panel
    scores quarters; months whose next month hasn't finished are dropped."""
    by_month: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_month.setdefault(r["Month"], []).append(r)
    for group in by_month.values():
        result = app_scores([(r["Ticker"], r["_figures"], r["Sector"]) for r in group],
                            weights, rank_within)
        for r in group:
            score, rank = result[r["Ticker"]]
            r["Factor score"] = None if score is None else js_round(score * 10) / 10
            r["Factor rank"] = rank
    df = pd.DataFrame(rows, columns=[*MONTHLY_COLUMNS, "_figures"])
    df = df[df[MONTHLY_TARGET].notna()]
    return df.sort_values(["Month", "Ticker"], kind="stable")[MONTHLY_COLUMNS].reset_index(drop=True)


def add_scores(
    rows: list[dict[str, Any]],
    weights: dict[str, float] = DEFAULT_WEIGHTS,
    rank_within: str = "list",
) -> None:
    """The app's factor score and rank within each quarter, over every stock priced then."""
    by_period: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_period.setdefault(r["Period"], []).append(r)
    for group in by_period.values():
        result = app_scores([(r["_ticker"], r["_figures"], r["Sector"]) for r in group],
                            weights, rank_within)
        for r in group:
            score, rank = result[r["_ticker"]]
            r["Factor score"] = None if score is None else js_round(score * 10) / 10
            r["Factor rank"] = rank


def add_target(
    rows: list[dict[str, Any]],
    weights: dict[str, float] = DEFAULT_WEIGHTS,
    rank_within: str = "list",
) -> pd.DataFrame:
    """The app's score per quarter, then the forward return less the quarter's mean, over the
    lagged volatility (floored). Quarters whose next quarter hasn't finished are dropped."""
    if rows and "_figures" in rows[0]:
        add_scores(rows, weights, rank_within)
    df = pd.DataFrame(rows)
    if df.empty:
        return pd.DataFrame(columns=[*OUT_COLUMNS, TARGET])
    for c in OUT_COLUMNS:
        if c not in df:
            df[c] = None
    df = df[df["_fwd"].notna()].copy()
    df["_mean"] = df.groupby("Period")["_fwd"].transform("mean")
    vol = df["_vol"].clip(lower=VOL_FLOOR)
    df[TARGET] = np.where(df["_vol"].notna(), (df["_fwd"] - df["_mean"]) / vol, np.nan)
    df = df.sort_values(["Period", "Row"], kind="stable")
    return df[[*OUT_COLUMNS, TARGET]].reset_index(drop=True)


# --------------------------------------------------------------------------------------------
# Fetching and the cache


class BudgetExhausted(Exception):
    pass


class Cache:
    def __init__(self, root: Path):
        self.root = root
        (root / "tiingo").mkdir(parents=True, exist_ok=True)
        (root / "sec").mkdir(parents=True, exist_ok=True)

    def path(self, *parts: str) -> Path:
        return self.root.joinpath(*parts)

    def read(self, *parts: str) -> Any | None:
        p = self.path(*parts)
        return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None

    def write(self, data: Any, *parts: str) -> None:
        p = self.path(*parts)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data), encoding="utf-8")
        tmp.replace(p)  # a run stopped mid-write leaves no half file


class TiingoBudget:
    """Requests in the last hour, remembered across runs in the cache."""

    def __init__(self, cache: Cache, per_hour: int, now: Callable[[], float] = time.time):
        self.cache, self.per_hour, self.now = cache, per_hour, now

    def _log(self) -> list[float]:
        t = self.now()
        return [s for s in (self.cache.read("tiingo_requests.json") or []) if t - s < 3600]

    def take(self) -> None:
        log = self._log()
        if len(log) >= self.per_hour:
            raise BudgetExhausted(datetime.fromtimestamp(min(log) + 3600).strftime("%H:%M"))
        self.cache.write([*log, self.now()], "tiingo_requests.json")


def tiingo_bars(
    ticker: str,
    cache: Cache,
    budget: TiingoBudget,
    session,
    key: str,
    refresh_days: int | None = None,
) -> list | None:
    """The cached daily bars, or one Tiingo request for them. None for a ticker Tiingo doesn't
    know (remembered, so it isn't asked again). With refresh_days, a price file older than that
    is fetched again (within the same hourly allowance), so later quarters appear."""
    name = f"{ticker}.json"
    hit = cache.read("tiingo", name)
    stale = (
        refresh_days is not None
        and cache.path("tiingo", name).exists()
        and time.time() - cache.path("tiingo", name).stat().st_mtime > refresh_days * 86400
    )
    if hit is not None and not stale:
        return None if isinstance(hit, dict) and hit.get("notFound") else hit
    budget.take()
    symbol = ticker.replace(".", "-").lower()
    res = session.get(
        f"https://api.tiingo.com/tiingo/daily/{symbol}/prices",
        params={"startDate": PRICE_START},
        headers={"Authorization": f"Token {key}", "Accept": "application/json"},
        timeout=30,
    )
    if res.status_code == 429:
        raise BudgetExhausted("the next hour (Tiingo says the hourly limit is reached)")
    if res.status_code == 404:
        cache.write({"notFound": True}, "tiingo", name)
        return None
    res.raise_for_status()
    bars = res.json()
    cache.write(bars, "tiingo", name)
    return bars


class Sec:
    """SEC requests: a named User-Agent, at most four a second, everything cached."""

    def __init__(self, cache: Cache, session, user_agent: str, sleep=time.sleep, now=time.monotonic):
        self.cache, self.session, self.ua = cache, session, user_agent
        self.sleep, self.now, self.last = sleep, now, -1e9

    def _get(self, url: str):
        wait = SEC_MIN_INTERVAL - (self.now() - self.last)
        if wait > 0:
            self.sleep(wait)
        self.last = self.now()
        res = self.session.get(url, headers={"User-Agent": self.ua, "Accept": "application/json"},
                               timeout=60)
        return res

    def cik(self, ticker: str) -> int | None:
        table = self.cache.read("sec", "company_tickers.json")
        if table is None:
            res = self._get("https://www.sec.gov/files/company_tickers.json")
            res.raise_for_status()
            table = res.json()
            self.cache.write(table, "sec", "company_tickers.json")
        wanted = ticker.replace(".", "-")
        for row in table.values():
            if str(row.get("ticker", "")).upper() == wanted:
                return int(row["cik_str"])
        return None

    def _cached_json(self, name: str, url: str) -> Any | None:
        hit = self.cache.read("sec", name)
        if hit is not None:
            return None if isinstance(hit, dict) and hit.get("notFound") else hit
        res = self._get(url)
        if res.status_code == 404:
            self.cache.write({"notFound": True}, "sec", name)
            return None
        res.raise_for_status()
        data = res.json()
        self.cache.write(data, "sec", name)
        return data

    def facts(self, cik: int) -> dict[str, list[dict[str, Any]]] | None:
        padded = f"{cik:010d}"
        raw = self._cached_json(
            f"CIK{padded}.json", f"https://data.sec.gov/api/xbrl/companyfacts/CIK{padded}.json"
        )
        return company_tags(raw) if raw else None

    def sic(self, cik: int) -> int | None:
        padded = f"{cik:010d}"
        raw = self._cached_json(
            f"submissions_CIK{padded}.json", f"https://data.sec.gov/submissions/CIK{padded}.json"
        )
        try:
            return int(raw["sic"]) if raw and raw.get("sic") else None
        except (TypeError, ValueError):
            return None


def company_tags(raw: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """The tags the features read, from a company-facts file (shares in shares, the rest USD)."""
    out: dict[str, list[dict[str, Any]]] = {}
    facts = raw.get("facts", {})
    for names in TAGS.values():
        for name in names:
            taxonomy, tag = ("dei", name[4:]) if name.startswith("dei:") else ("us-gaap", name)
            unit = "shares" if tag.endswith("SharesOutstanding") else "USD"
            entries = ((facts.get(taxonomy) or {}).get(tag) or {}).get("units", {}).get(unit)
            if isinstance(entries, list):
                out[name] = [
                    e for e in entries
                    if isinstance(e, dict) and "end" in e and "val" in e and "filed" in e
                ]
    return out


# --------------------------------------------------------------------------------------------
# Main


def run(args: argparse.Namespace, session=None, today: date | None = None) -> int:
    tickers = read_tickers(Path(args.tickers))
    if not tickers:
        print(f"No tickers found in {args.tickers}.", file=sys.stderr)
        return 2
    cache = Cache(Path(args.cache))
    key = os.environ.get("TIINGO_API_KEY", "").strip()
    ua = os.environ.get("SEC_USER_AGENT", "").strip()
    if not args.offline:
        if not key:
            print("Set TIINGO_API_KEY (or use --offline to build from the cache).", file=sys.stderr)
            return 2
        if not re.search(r"\S+@\S+\.\S+", ua):
            print('Set SEC_USER_AGENT to "Your Name you@example.com" (the SEC asks for one).',
                  file=sys.stderr)
            return 2
        if session is None:
            if requests is None:
                print("pip install -r scripts/requirements.txt", file=sys.stderr)
                return 2
            session = requests.Session()
    budget = TiingoBudget(cache, args.per_hour)
    sec = Sec(cache, session, ua) if not args.offline else None

    periods = quarters(FIRST_QUARTER, today or date.today())
    month_list = months(FIRST_QUARTER, today or date.today())
    rows: list[dict[str, Any]] = []
    month_rows: list[dict[str, Any]] = []
    cached = 0
    stopped: str | None = None
    unlisted: list[str] = []  # not in the SEC's list of tickers
    for ticker in tickers:
        try:
            if args.offline:
                hit = cache.read("tiingo", f"{ticker}.json")
                bars = None if hit is None or isinstance(hit, dict) else hit
            else:
                bars = tiingo_bars(ticker, cache, budget, session, key, args.refresh_prices)
        except BudgetExhausted as e:
            stopped = str(e)
            break
        if not bars:  # unknown to the price source, or known with no prices at all
            continue
        cached += 1
        company, sic = None, None
        if sec is not None:
            try:
                cik = sec.cik(ticker)
                if cik is None:
                    unlisted.append(ticker)
                else:
                    company, sic = sec.facts(cik), sec.sic(cik)
                    company = join_predecessors(ticker, company, sec.facts)
            except Exception as e:  # SEC trouble shouldn't lose the price work
                print(f"  {ticker}: SEC figures skipped ({type(e).__name__})", file=sys.stderr)
        else:
            company, sic = offline_company(cache, ticker)
        prices = Prices.from_tiingo(bars)
        rows.extend(build_rows(ticker, prices, company, sic, periods))
        month_rows.extend(build_month_rows(ticker, prices, company, sic, month_list))

    # An index fund's prices, for the evaluation's yardstick: cached like any ticker's, and in
    # neither output file.
    benchmark = str(getattr(args, "benchmark", "") or "").upper()
    if stopped is None and benchmark and not args.offline:
        try:
            if tiingo_bars(benchmark, cache, budget, session, key, args.refresh_prices) is None:
                print(f"The price source doesn't know {benchmark}: no index-fund yardstick.")
        except BudgetExhausted as e:
            print(f"{benchmark}'s prices (the index-fund yardstick) wait for {e}: run this "
                  "again then.")

    if stopped is not None:
        done = sum(1 for t in tickers if cache.read("tiingo", f"{t}.json") is not None)
        print(f"{done}/{len(tickers)} cached - re-run after {stopped} for the rest.")
        print("Nothing written yet: the panel is built once every ticker is cached.")
        return 1
    raw_weights = getattr(args, "weights", "30,25,25,20")
    weights = dict(zip(PILLARS, (float(w) for w in raw_weights.split(","))))
    rank_within = getattr(args, "rank_within", "list")
    panel = add_target(rows, weights, rank_within)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    panel.to_csv(out, index=False, float_format="%.6g")
    print(f"{cached}/{len(tickers)} tickers with prices; {len(panel)} rows in "
          f"{panel['Period'].nunique() if len(panel) else 0} quarters written to {out}.")
    in_panel = set(panel["Row"].str.rsplit("_", n=1).str[0]) if len(panel) else set()
    absent = [t for t in tickers if t not in in_panel]
    if absent:
        print(f"Not in the panel (too little price history): {', '.join(absent)}. A ticker that "
              "was renamed looks like this: put its current ticker on the Watchlist instead.")
    if unlisted:
        print(f"Not in the SEC's list of tickers, so no filing figures: {', '.join(unlisted)}. "
              "Also a sign of a renamed ticker.")
    monthly = monthly_scores(month_rows, weights, rank_within)
    monthly_out = Path(getattr(args, "monthly_out", None) or out.with_name("monthly_scores.csv"))
    monthly_out.parent.mkdir(parents=True, exist_ok=True)
    monthly.to_csv(monthly_out, index=False, float_format="%.6g")
    print(f"{len(monthly)} month-end rows in {monthly['Month'].nunique() if len(monthly) else 0} "
          f"months written to {monthly_out}.")
    return 0


def join_predecessors(
    ticker: str,
    company: dict[str, list[dict[str, Any]]] | None,
    load: Callable[[int], dict[str, list[dict[str, Any]]] | None],
) -> dict[str, list[dict[str, Any]]] | None:
    """The company's facts with those its ticker filed under an earlier SEC number in front
    (PREDECESSOR_CIKS). The earlier registrant often keeps filing as a subsidiary, with numbers
    that are no longer the listed company's, so only what it filed before the current
    registrant's first 10-K or 10-Q is taken (a prospectus or registration statement from the
    new registrant doesn't end the earlier one's run). Until the current registrant has
    reported at all, the earlier one's filings are the company's."""
    earlier = PREDECESSOR_CIKS.get(ticker.upper().replace(".", "-"))
    if not earlier:
        return company
    reports = [f["filed"] for facts in (company or {}).values() for f in facts if _from_reports(f)]
    first = min(reports) if reports else None
    joined = {tag: list(facts) for tag, facts in (company or {}).items()}
    for cik in earlier:
        for tag, facts in (load(cik) or {}).items():
            before = [f for f in facts if first is None or f["filed"] < first]
            joined[tag] = before + joined.get(tag, [])
    return joined or company


def offline_facts(cache: Cache, cik: int) -> dict[str, list[dict[str, Any]]] | None:
    raw = cache.read("sec", f"CIK{cik:010d}.json")
    return company_tags(raw) if raw and not raw.get("notFound") else None


def offline_company(cache: Cache, ticker: str):
    """Company facts and SIC from the cache alone (no requests)."""
    table = cache.read("sec", "company_tickers.json")
    if not table:
        return None, None
    wanted = ticker.replace(".", "-")
    cik = next((int(r["cik_str"]) for r in table.values()
                if str(r.get("ticker", "")).upper() == wanted), None)
    if cik is None:
        return None, None
    sub = cache.read("sec", f"submissions_CIK{cik:010d}.json")
    company = join_predecessors(ticker, offline_facts(cache, cik),
                                lambda c: offline_facts(cache, c))
    try:
        sic = int(sub["sic"]) if sub and sub.get("sic") else None
    except (TypeError, ValueError):
        sic = None
    return company, sic


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--tickers", default=str(DEFAULT_TICKERS),
                   help="the Watchlist CSV from the app, or a plain list (default data/watchlist.csv)")
    p.add_argument("--cache", default=str(DEFAULT_CACHE))
    p.add_argument("--out", default=str(DEFAULT_OUT))
    p.add_argument("--monthly-out", default=str(DEFAULT_MONTHLY_OUT),
                   help="the month-end scores for scripts/evaluate_panel.py "
                        "(default data/monthly_scores.csv)")
    p.add_argument("--per-hour", type=int, default=40,
                   help="Tiingo requests allowed in any hour (the free plan's 50 is shared with the app)")
    p.add_argument("--offline", action="store_true", help="build from the cache only")
    p.add_argument("--benchmark", default="VOO",
                   help="an index fund whose prices are fetched too, for the evaluation's "
                        "yardstick ('' for none)")
    p.add_argument("--refresh-prices", type=int, metavar="DAYS", default=None,
                   help="fetch again any price file older than DAYS (for newer quarters)")
    p.add_argument("--weights", default="30,25,25,20", type=_weights,
                   help="the factor score's pillar weights, Value,Quality,Momentum,Low volatility "
                        "(as in the app's Factor score settings)")
    p.add_argument("--rank-within", choices=["list", "sector"], default="list",
                   help="rank each figure against the whole list or within its sector, as the app")
    return p.parse_args(argv)


def _weights(text: str) -> str:
    parts = text.split(",")
    try:
        values = [float(x) for x in parts]
    except ValueError:
        values = []
    if len(values) != 4 or any(not 0 <= v <= 100 for v in values) or sum(values) <= 0:
        raise argparse.ArgumentTypeError("four weights from 0 to 100, not all 0, like 30,25,25,20")
    return text


if __name__ == "__main__":
    sys.exit(run(parse_args()))
