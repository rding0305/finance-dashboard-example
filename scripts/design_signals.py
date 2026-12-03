#!/usr/bin/env python3
"""The signals behind the two designs in docs/PREREGISTRATION.md, for every company on the
universe list at every quarter-end.

Third stage of the fair test. It reads only the cache (scripts/fetch_universe.py fills it) and
writes raw figures; it ranks nothing, scores nothing and looks at no result, so there is nothing
here to tune. scripts/design_test.py turns these into scores, portfolios and the report.

For each ticker and each quarter-end from March 2011, using filings filed at least two business
days before the date and prices up to it:

  Cash profitability   (operating income + R&D - change in receivables - change in
                       inventory + change in payables + change in deferred revenue) over 12
                       months / total assets. Where no operating income line is filed,
                       revenue - cost of revenue - SG&A takes the place of the first two terms.
                       Where that can't be had either, gross profit / total assets.
                       (Amendment 1 to the registration.)
  Cash value           the same 12-month cash operating profit / market value. Blank where the
                       gross-profit fallback was used.
  Net payout yield     dividends per share over the last 12 months / price, minus the change in
                       split-adjusted shares outstanding over those 12 months. The two share
                       counts come from the same XBRL tag, so a cover-page count is never
                       compared with a weighted average.
  Residual momentum    the stock's monthly returns above the Treasury-bill rate regressed on the
                       three Fama-French factors over the 36 months ending at the date; the sum
                       of the leftovers over the 11 months before the latest one, divided by
                       their standard deviation. All 36 months are required.

A ticker's filings are joined across every SEC number it filed under (Google Inc. then Alphabet),
each earlier registrant cut off at the next one's first 10-K or 10-Q.

Also written, for the test's bookkeeping: whether the company is on that date's list (year Y's
list runs from September 30 of Y to June 30 of Y+1), its sector and whether it is a financial
company, its market value beside the size its annual report stated, and its total return over
the next 1, 4 and 8 quarters. A company whose prices end (bought out, delisted) is held as cash
from its last price, and the date they ended is given.

Outputs:
  data/designs/signals.csv   one row per ticker per quarter-end
  data/designs/monthly.csv   one row per ticker (and the benchmark) per month: total return,
                             price-only return and the dividend paid, for the portfolio test
  data/designs/audit.csv     what a person should look at: one-day price moves beyond 25%, and
                             list dates where price x filed shares is far from the stated size

Usage:
  python scripts/design_signals.py
"""
from __future__ import annotations

import argparse
import csv
import math
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Callable

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import fetch_universe as fu  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "data" / "designs"
FIRST_QUARTER = (2011, 1)
REGRESSION_MONTHS = 36
MOMENTUM_MONTHS = 11  # the 11 months before the latest one
HORIZONS = {"Fwd 1Q": 1, "Fwd 4Q": 4, "Fwd 8Q": 8}
SIGNALS = ["Cash profitability", "Cash value", "Net payout yield", "Residual momentum"]
SIGNAL_COLUMNS = ["Date", "Ticker", "Name", "CIKs", "On list", "List rank", "Stated float ($M)",
                  "SIC", "Sector", "Financial", "Close", "Market value ($M)", *SIGNALS,
                  "Cash profit from", *HORIZONS, "Prices ended"]
# Which filed lines the cash profit came from (the "Cash profit from" column).
FROM_OPERATING = "operating income"
FROM_LINES = "revenue, cost and SG&A"
FROM_GROSS = "gross profit"
MONTHLY_COLUMNS = ["Ticker", "Month", "Total return", "Price return", "Dividend yield",
                   "Prices ended"]
AUDIT_COLUMNS = ["Ticker", "Date", "Check", "Value", "Detail"]
BIG_MOVE = 0.25  # a one-day move in the adjusted price beyond this is listed for a look
SIZE_RANGE = (0.4, 2.5)  # price x shares over the stated float, outside this, is listed
# A share count this many times above or below the middle one under the same label is a filing
# mistake (Oracle's September 2012 cover page says 4.8 quadrillion shares). No split is this big.
MISCOUNT = 500.0
MAX_FACTOR_GAP = 3  # months the live figure may fill in from the market's return

Facts = dict[str, list[dict[str, Any]]]


# --------------------------------------------------------------------------------------------
# Prices


@dataclass
class Series:
    """A ticker's daily bars: the as-traded close, the adjusted close, splits and dividends."""
    prices: bhp.Prices
    div: np.ndarray  # dividend per share paid that day, in that day's share terms

    @staticmethod
    def from_bars(bars: list[dict[str, Any]]) -> "Series":
        rows = sorted(
            ((date.fromisoformat(b["date"][:10]), float(b["close"]), float(b["adjClose"]),
              float(b.get("splitFactor", 1) or 1), float(b.get("divCash", 0) or 0))
             for b in bars if b.get("close") and b.get("adjClose")),
            key=lambda r: r[0])
        prices = bhp.Prices(dates=[r[0] for r in rows], close=np.array([r[1] for r in rows]),
                            adj=np.array([r[2] for r in rows]),
                            split=np.array([r[3] for r in rows]))
        return Series(prices, np.array([r[4] for r in rows]))

    def month_ends(self) -> dict[str, int]:
        """Each month's last trading day, as an index: '2011-09' -> i."""
        out: dict[str, int] = {}
        for i, d in enumerate(self.prices.dates):
            out[f"{d.year}-{d.month:02d}"] = i
        return out

    def dividends_between(self, after: date, through: date) -> float:
        """Dividends per share paid after one date up to another, in the share terms of the
        later date (a dividend paid before a split is divided by it)."""
        total = 0.0
        for d, paid in zip(self.prices.dates, self.div):
            if after < d <= through and paid:
                total += paid / self.prices.splits_between(d, through)
        return total


def next_month(label: str, n: int = 1) -> str:
    y, m = int(label[:4]), int(label[5:])
    k = y * 12 + (m - 1) + n
    return f"{k // 12}-{k % 12 + 1:02d}"


# --------------------------------------------------------------------------------------------
# Filings


def first_report(facts: Facts) -> str | None:
    dates = [f["filed"] for tag in facts.values() for f in tag if bhp._from_reports(f)]
    return min(dates) if dates else None


def joined_facts(ciks: list[int], load: Callable[[int], Facts | None]) -> Facts | None:
    """A ticker's facts across every SEC number it filed under, in order: each registrant's
    filings up to the next one's first 10-K or 10-Q (the earlier one often keeps filing as a
    subsidiary, with numbers that are no longer the listed company's)."""
    parts = [f for f in (load(c) for c in ciks) if f]
    parts.sort(key=lambda f: first_report(f) or "9999")
    out: Facts = {}
    for k, facts in enumerate(parts):
        handover = first_report(parts[k + 1]) if k + 1 < len(parts) else None
        for tag, entries in facts.items():
            out.setdefault(tag, []).extend(
                f for f in entries if handover is None or f["filed"] < handover)
    return out or None


def twelve_months(company: Facts, concept: str, t: date, cutoff: date) -> float | None:
    """The figure's 12-month total from the periods of all its labels together. A company that
    changed label part-way (most did for revenue in 2018) has last year under the old label and
    this year under the new one, so neither label alone gives twelve months. Where one period
    is filed under two labels, the first in the panel's list is used. R&D is read under its
    plain label and the two that leave out bought-in research."""
    tags = bhp.TAGS[concept] + (bhp.TAGS["rnd_other"] if concept == "rnd" else [])
    periods: dict[tuple[str, str], dict[str, Any]] = {}
    for tag in tags:
        for f in bhp.known_facts(company.get(tag, []), t, cutoff):
            if f.get("start"):
                periods.setdefault((f["start"], f["end"]), f)
    return bhp.ttm(list(periods.values()), t)


def cash_profit(company: Facts, t: date) -> tuple[float | None, float | None, str | None]:
    """Twelve-month cash operating profit, total assets, and which filed lines it came from
    (FROM_OPERATING, FROM_LINES or FROM_GROSS), as amendment 1 to the registration reads it:

      operating income + R&D - accruals                 where an operating income line is filed
      revenue - cost of revenue - SG&A - accruals       where it isn't and these three are
      gross profit                                      where neither can be had (no cash value)

    Operating income comes first because it is the company's own subtotal. The three lines are
    put together here from labels that are sometimes only part of the cost (products without
    services), which has given profits several times too high. The published measure is profit
    before R&D: the SG&A line companies file already leaves R&D out, so nothing is added back
    to the three lines, and R&D is added to operating income to match."""
    cutoff = bhp.filing_cutoff(t)
    d = bhp.balance_date(company, t, cutoff)
    if d is None:
        return None, None, None
    get = lambda c: bhp.pick_tag(company, c, t, cutoff)  # noqa: E731
    flow = lambda c: twelve_months(company, c, t, cutoff)  # noqa: E731
    assets = bhp.balance(get("assets"), d)
    if not assets or not assets > 0:
        return None, None, None
    operating = flow("operating_income")
    if operating is not None:
        before_accruals, source = operating + (flow("rnd") or 0.0), FROM_OPERATING
    else:
        rev, cogs, sga = flow("revenue"), flow("cogs"), flow("sga")
        if rev is None or cogs is None or sga is None:
            gp = flow("gross_profit")
            if gp is None and rev is not None and cogs is not None:
                gp = rev - cogs
            return gp, assets, FROM_GROSS if gp is not None else None
        before_accruals, source = rev - cogs - sga, FROM_LINES

    def change(c: str) -> float:
        now = bhp.balance(get(c), d)
        then = bhp.balance(get(c), bhp._years(d, -1), tolerance=20)
        return (now - then) if now is not None and then is not None else 0.0

    accruals = (change("receivables") + change("inventory") - change("payables")
                - change("deferred_revenue"))
    return before_accruals - accruals, assets, source


def without_miscounts(company: Facts) -> tuple[Facts, list[dict[str, Any]]]:
    """The company's facts with impossible share counts set aside, and the counts set aside:
    any more than MISCOUNT times above or below the middle count under the same label."""
    out, dropped = dict(company), []
    for tag in bhp.TAGS["shares"]:
        facts = company.get(tag, [])
        counts = sorted(float(f["val"]) for f in facts if float(f["val"]) > 0)
        if len(counts) < 3:
            continue
        middle = counts[len(counts) // 2]
        wrong = [f for f in facts if float(f["val"]) > 0
                 and not middle / MISCOUNT <= float(f["val"]) <= middle * MISCOUNT]
        if wrong:
            out[tag] = [f for f in facts if f not in wrong]
            dropped += [{**f, "tag": tag, "middle": middle} for f in wrong]
    return out, dropped


def shares_on(company: Facts, tag: str, t: date, splits_to: Callable[[date, date], float]
              ) -> float | None:
    """The latest share count under one tag known at t (filed by the cutoff, no more than
    STALE_DAYS old), in t's share terms."""
    cutoff = bhp.filing_cutoff(t)
    counts = [f for f in bhp.known_facts(company.get(tag, []), t, cutoff)
              if bhp._days(date.fromisoformat(f["end"]), t) <= bhp.STALE_DAYS]
    if not counts:
        return None
    latest = max(counts, key=lambda f: f["end"])
    shares = float(latest["val"]) * splits_to(date.fromisoformat(latest["filed"]), t)
    return shares if shares > 0 else None


def share_change(company: Facts, t: date, splits_to: Callable[[date, date], float]
                 ) -> float | None:
    """Shares outstanding at t over shares a year before, less 1, both in t's share terms and
    both under the same tag (the first of the preferred tags that has both)."""
    before = bhp._years(t, -1)
    for tag in bhp.TAGS["shares"]:
        now, then = shares_on(company, tag, t, splits_to), shares_on(company, tag, before, splits_to)
        if now is not None and then is not None:
            return now / (then * splits_to(before, t)) - 1
    return None


# --------------------------------------------------------------------------------------------
# Residual momentum


def monthly_returns(series: Series) -> dict[str, float]:
    """Total return of each month, from adjusted closes at successive month-ends."""
    ends = series.month_ends()
    adj = series.prices.adj
    out = {}
    for label, i in ends.items():
        prev = ends.get(next_month(label, -1))
        if prev is not None and adj[prev] > 0:
            out[label] = float(adj[i] / adj[prev] - 1)
    return out


def residual_momentum(returns: dict[str, float], factors: dict[str, list[float]], month: str
                      ) -> float | None:
    """See the top of the file. `month` is the month ending at the date; `factors` maps a month
    to Mkt-RF, SMB, HML and RF in percent."""
    window = [next_month(month, -k) for k in range(REGRESSION_MONTHS - 1, -1, -1)]
    if any(m not in returns or m not in factors for m in window):
        return None
    y = np.array([returns[m] - factors[m][3] / 100 for m in window])
    X = np.array([[1.0, *(f / 100 for f in factors[m][:3])] for m in window])
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    leftover = y - X @ beta
    used = leftover[-(MOMENTUM_MONTHS + 1):-1]  # the 11 months before the latest
    spread = float(np.std(used, ddof=1))
    return float(used.sum() / spread) if spread > 0 else None


def residual_momentum_live(returns: dict[str, float], factors: dict[str, list[float]],
                           month: str, market: dict[str, float]
                           ) -> tuple[float | None, int]:
    """Residual momentum for the window ending `month` as the app works it out on the day, and
    how many months of it were estimated. Not part of the test: the test had every month's
    factors. The factor file comes out some weeks after a month ends, so on the day the latest
    month or two are missing.

    With every month's factors there, this is residual_momentum. Otherwise, when no more than
    MAX_FACTOR_GAP months are missing: the regression runs over the 36 months ending with the
    latest published one, and each missing month's leftover is the stock's return above the bill
    rate, less the regression's constant and its market slope times the market's own return
    above the bill rate (`market` maps a month to the market's total return; the bill rate is the
    latest published one; size and value are taken as 0 for those months). The sum is still
    over the 11 months before `month`."""
    exact = residual_momentum(returns, factors, month)
    window = [next_month(month, -k) for k in range(REGRESSION_MONTHS - 1, -1, -1)]
    if exact is not None or all(m in factors for m in window):
        return exact, 0
    published = max((m for m in factors if m <= month), default=None)
    if published is None:
        return None, 0
    missing = []
    m = next_month(published)
    while m <= month:
        missing.append(m)
        m = next_month(m)
    if not 1 <= len(missing) <= MAX_FACTOR_GAP:
        return None, 0
    base = [next_month(published, -k) for k in range(REGRESSION_MONTHS - 1, -1, -1)]
    if (any(m not in returns or m not in factors for m in base)
            or any(m not in returns or m not in market for m in missing)):
        return None, 0
    y = np.array([returns[m] - factors[m][3] / 100 for m in base])
    X = np.array([[1.0, *(f / 100 for f in factors[m][:3])] for m in base])
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    leftover = list(y - X @ beta)
    bill = factors[published][3] / 100
    for m in missing:
        leftover.append(returns[m] - bill - beta[0] - beta[1] * (market[m] - bill))
    used = np.array(leftover[-(MOMENTUM_MONTHS + 1):-1])
    spread = float(np.std(used, ddof=1))
    return (float(used.sum() / spread), len(missing)) if spread > 0 else (None, 0)


def momentum_on_the_day(returns: dict[str, float], factors: dict[str, list[float]],
                        month: str, market: dict[str, float]
                        ) -> tuple[float | None, str | None, int]:
    """What the app shows for residual momentum at a month-end: the figure for `month` where it
    can be worked out or estimated (residual_momentum_live), else the figure as it stood at the
    latest month the factors are published for. Returns the figure, the month its window ends
    with, and how many months were estimated."""
    value, estimated = residual_momentum_live(returns, factors, month, market)
    if value is not None:
        return value, month, estimated
    published = max((m for m in factors if m < month), default=None)
    if published is not None:
        value = residual_momentum(returns, factors, published)
        if value is not None:
            return value, published, 0
    return None, None, 0


# --------------------------------------------------------------------------------------------
# One ticker


def list_year(t: date, years: list[int]) -> int | None:
    """The list in force at t: year Y's runs from September 30 of Y to June 30 of Y+1; after the
    last list's run, the last list stays in force."""
    y = t.year if t.month >= 9 else t.year - 1
    if not years or y < years[0]:
        return None
    return min(y, years[-1])


def forward(series: Series, i: int, target: date, gone: bool) -> tuple[float | None, bool]:
    """Total return from trading day i to the last close on or before `target`, and whether the
    prices had ended by then. `gone` says the ticker has stopped trading: its position is then
    cash from its last price. For a ticker still trading, a target beyond its history is
    simply not known yet."""
    p = series.prices
    j = p.index_on_or_before(target)
    if j is not None:
        return (float(p.adj[j] / p.adj[i] - 1) if j > i else None), False
    last = len(p.dates) - 1
    if gone and p.dates[last] < target and last >= i:
        return float(p.adj[last] / p.adj[i] - 1), True
    return None, False


def signal_rows(ticker: str, info: dict[str, Any], series: Series, company: Facts | None,
                sic: int | None, membership: dict[int, dict[int, dict[str, Any]]],
                factors: dict[str, list[float]], quarters: list[tuple[int, int]],
                still_trading_after: date) -> list[dict[str, Any]]:
    """`membership` is year -> CIK -> that year's universe row. `still_trading_after`: a ticker
    whose prices reach this date is still trading; one whose prices stop earlier has ended."""
    p = series.prices
    if not p.dates:
        return []
    returns = monthly_returns(series)
    ended = p.dates[-1] if p.dates[-1] < still_trading_after else None
    years = sorted(membership)
    financial = bhp.is_financial(sic)
    rows = []
    for y, q in quarters:
        t = bhp.quarter_end(y, q)
        i = p.index_on_or_before(t)
        if i is None:
            continue
        close = float(p.close[i])
        splits_to = lambda a, b: p.splits_between(a, b)  # noqa: E731
        ly = list_year(t, years)
        on = next((membership[ly][c] for c in info["ciks"] if ly is not None
                   and c in membership[ly]), None)
        row: dict[str, Any] = {
            "Date": t.isoformat(), "Ticker": ticker, "Name": info["names"][-1],
            "CIKs": " ".join(str(c) for c in info["ciks"]),
            "On list": 1 if on else 0, "List rank": on["Rank"] if on else None,
            "Stated float ($M)": on["Float ($M)"] if on else None,
            "SIC": sic, "Sector": bhp.sector_of(sic), "Financial": 1 if financial else 0,
            "Close": close, "Prices ended": ended.isoformat() if ended else None,
        }
        if company is not None:
            mv = bhp.market_value(company, t, close, lambda filed: p.splits_between(filed, t))
            row["Market value ($M)"] = mv / 1e6 if mv is not None else None
            profit, assets, source = cash_profit(company, t)
            if profit is not None and assets:
                row["Cash profitability"] = profit / assets
                row["Cash profit from"] = source
                if source != FROM_GROSS and mv:
                    row["Cash value"] = profit / mv
            change = share_change(company, t, splits_to)
            if change is not None and close > 0:
                paid = series.dividends_between(bhp._years(t, -1), p.dates[i])
                row["Net payout yield"] = paid / close - change
        row["Residual momentum"] = residual_momentum(returns, factors, f"{t.year}-{t.month:02d}")
        for name, n in HORIZONS.items():
            k = y * 4 + (q - 1) + n
            row[name], _ = forward(series, i, bhp.quarter_end(k // 4, k % 4 + 1),
                                   ended is not None)
        rows.append(row)
    return rows


def monthly_rows(ticker: str, series: Series, still_trading_after: date) -> list[dict[str, Any]]:
    """Each month's total return, price-only return and dividend yield (the dividend over the
    price at the month before's end), to the next month-end. A ticker that stopped trading
    part-way through a month is covered: a month's "end" is its last trading day, so the final
    row runs to the final price."""
    p = series.prices
    ends = series.month_ends()
    ended = p.dates[-1] if p.dates and p.dates[-1] < still_trading_after else None
    rows = []
    for label in sorted(ends):
        nxt = ends.get(next_month(label))
        if nxt is None:
            continue
        i = ends[label]
        split = p.splits_between(p.dates[i], p.dates[nxt])
        paid = series.dividends_between(p.dates[i], p.dates[nxt])  # in the later date's terms
        rows.append({
            "Ticker": ticker, "Month": label,
            "Total return": float(p.adj[nxt] / p.adj[i] - 1),
            "Price return": float(p.close[nxt] * split / p.close[i] - 1),
            "Dividend yield": float(paid * split / p.close[i]),
            "Prices ended": ended.isoformat() if ended else None,
        })
    return rows


def audit_rows(ticker: str, info: dict[str, Any], series: Series, rows: list[dict[str, Any]],
               miscounts: list[dict[str, Any]] | tuple = ()) -> list[dict[str, Any]]:
    """What a person should look at for this ticker: one-day moves beyond BIG_MOVE in the
    adjusted price (a spin-off the price source didn't adjust for looks like a crash), and
    list dates where the market value worked out from price and filed shares is far from the
    size the annual report stated (the wrong ticker, or the wrong share count). `miscounts`
    are the share counts without_miscounts set aside."""
    out = [{"Ticker": ticker, "Date": f["end"], "Check": "share count set aside",
            "Value": float(f["val"]),
            "Detail": f"{f['tag']} filed {f['filed']}: {float(f['val']):,.0f} shares against a "
                      f"usual {f['middle']:,.0f}"} for f in miscounts]
    p = series.prices
    for i in range(1, len(p.dates)):
        if p.adj[i - 1] > 0:
            move = float(p.adj[i] / p.adj[i - 1] - 1)
            if abs(move) > BIG_MOVE:
                out.append({"Ticker": ticker, "Date": p.dates[i].isoformat(), "Check": "one-day move",
                            "Value": move, "Detail": f"adjusted close {p.adj[i - 1]:.2f} to "
                                                     f"{p.adj[i]:.2f}"})
    for r in rows:
        mv, stated = r.get("Market value ($M)"), r.get("Stated float ($M)")
        if not r["On list"] or r["Date"][5:7] != "09" or not mv or not stated:
            continue
        ratio = float(mv) / float(stated)
        if not SIZE_RANGE[0] <= ratio <= SIZE_RANGE[1]:
            out.append({"Ticker": ticker, "Date": r["Date"], "Check": "size against stated float",
                        "Value": ratio,
                        "Detail": f"price x shares ${float(mv) / 1000:,.1f}B against stated "
                                  f"${float(stated) / 1000:,.1f}B; ticker from the {info['from']}"})
    return out


# --------------------------------------------------------------------------------------------
# Command line


def ticker_ciks(ticker: str, info: dict[str, Any], current: dict[str, int]) -> list[int]:
    """Every SEC number to read for a ticker: the list's own, any earlier ones in the script's
    table, and the SEC's current one. The current one is left out for a ticker from the hand
    table: an old ticker may since have been given to a different company."""
    ciks = list(info["ciks"])
    for c in bhp.PREDECESSOR_CIKS.get(ticker.upper().replace(".", "-"), []):
        if c not in ciks:
            ciks.append(c)
    if info["from"] != "hand table, unchecked" and ticker in current and current[ticker] not in ciks:
        ciks.append(current[ticker])
    return ciks


def run(args: argparse.Namespace, today: date | None = None) -> int:
    today = today or date.today()
    universe = Path(args.universe)
    if not universe.exists():
        print(f"{universe} not found. Build it first: python scripts/build_universe.py",
              file=sys.stderr)
        return 2
    rows = fu.read_universe(universe)
    tickers = fu.by_ticker(rows)
    membership: dict[int, dict[int, dict[str, Any]]] = {}
    for r in rows:
        membership.setdefault(int(r["Year"]), {})[int(r["CIK"])] = r
    cache = bhp.Cache(Path(args.cache))
    factors = cache.read("french", fu.FRENCH_FILE) or {}
    table = cache.read("sec", "company_tickers.json") or {}
    current: dict[str, int] = {}
    for entry in table.values():
        try:
            current.setdefault(str(entry["ticker"]).upper(), int(entry["cik_str"]))
        except (KeyError, TypeError, ValueError):
            continue

    quarters = bhp.quarters(FIRST_QUARTER, today)
    latest = date.min
    loaded: dict[str, Series] = {}
    for ticker in [*sorted(tickers), *([args.benchmark.upper()] if args.benchmark else [])]:
        bars = cache.read(fu.LONG, f"{ticker}.json")
        if bars and not isinstance(bars, dict):
            loaded[ticker] = Series.from_bars(bars)
            if loaded[ticker].prices.dates:
                latest = max(latest, loaded[ticker].prices.dates[-1])
    if not loaded:
        print("No prices in the cache yet. Fetch them first: python scripts/fetch_universe.py",
              file=sys.stderr)
        return 2
    # A ticker whose prices stop more than ten days before the latest close anyone has is gone.
    still_trading_after = date.fromordinal(latest.toordinal() - 10)

    signals: list[dict[str, Any]] = []
    monthly: list[dict[str, Any]] = []
    audit: list[dict[str, Any]] = []
    no_filings = []
    for ticker in sorted(tickers):
        series = loaded.get(ticker)
        if series is None:
            continue
        info = tickers[ticker]
        ciks = ticker_ciks(ticker, info, current)
        company = joined_facts(ciks, lambda c: bhp.offline_facts(cache, c))
        sic = None
        for c in reversed(ciks):  # the latest registrant's industry code
            sub = cache.read("sec", f"submissions_CIK{c:010d}.json")
            try:
                sic = int(sub["sic"]) if sub and sub.get("sic") else None
            except (TypeError, ValueError):
                sic = None
            if sic is not None:
                break
        miscounts: list[dict[str, Any]] = []
        if company is None:
            no_filings.append(ticker)
        else:
            company, miscounts = without_miscounts(company)
        mine = signal_rows(ticker, info, series, company, sic, membership, factors,
                           quarters, still_trading_after)
        signals += mine
        monthly += monthly_rows(ticker, series, still_trading_after)
        audit += audit_rows(ticker, info, series, mine, miscounts)
    bench = args.benchmark.upper() if args.benchmark else ""
    if bench in loaded:
        monthly += monthly_rows(bench, loaded[bench], still_trading_after)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    signals.sort(key=lambda r: (r["Date"], r["Ticker"]))
    monthly.sort(key=lambda r: (r["Month"], r["Ticker"]))
    audit.sort(key=lambda r: (r["Check"], r["Ticker"], r["Date"]))
    for name, columns, data in (("signals.csv", SIGNAL_COLUMNS, signals),
                                ("monthly.csv", MONTHLY_COLUMNS, monthly),
                                ("audit.csv", AUDIT_COLUMNS, audit)):
        with (out_dir / name).open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=columns)
            writer.writeheader()
            for r in data:
                writer.writerow({k: ("" if r.get(k) is None or (isinstance(r.get(k), float)
                                                               and math.isnan(r[k]))
                                     else (f"{r[k]:.6g}" if isinstance(r[k], float) else r[k]))
                                 for k in columns})

    priced = len([t for t in tickers if t in loaded])
    dates = sorted({r["Date"] for r in signals})
    print(f"{priced} of {len(tickers)} tickers have prices; {len(signals)} rows over "
          f"{len(dates)} quarter-ends ({dates[0]} to {dates[-1]}) written to "
          f"{out_dir / 'signals.csv'}, and {len(monthly)} monthly rows to {out_dir / 'monthly.csv'}.")
    missing = [t for t in sorted(tickers) if t not in loaded]
    if missing:
        print(f"No prices yet for {len(missing)} tickers (run scripts/fetch_universe.py again): "
              f"{', '.join(missing[:30])}{' ...' if len(missing) > 30 else ''}")
    if no_filings:
        print(f"No filed figures in the cache for: {', '.join(no_filings)}.")
    if not factors:
        print("No Fama-French factors in the cache, so residual momentum is blank throughout.")
    if bench and bench not in loaded:
        print(f"No prices for the benchmark {bench}.")
    count = lambda check: sum(1 for r in audit if r["Check"] == check)  # noqa: E731
    print(f"For a look ({out_dir / 'audit.csv'}): {count('one-day move')} one-day moves beyond "
          f"{BIG_MOVE:.0%}, {count('size against stated float')} list dates where price x "
          f"shares is far from the stated size, {count('share count set aside')} impossible "
          "share counts set aside.")
    on_list = [r for r in signals if r["On list"] and not r["Financial"]]
    for s in SIGNALS:
        have = sum(1 for r in on_list if r.get(s) is not None)
        print(f"  {s}: {have} of {len(on_list)} non-financial list rows have it.")
    for source in (FROM_OPERATING, FROM_LINES, FROM_GROSS):
        have = sum(1 for r in on_list if r.get("Cash profit from") == source)
        print(f"    cash profit from {source}: {have}")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--universe", default=str(fu.DEFAULT_UNIVERSE))
    p.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    p.add_argument("--out", default=str(DEFAULT_OUT))
    p.add_argument("--benchmark", default="VOO")
    return p.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
