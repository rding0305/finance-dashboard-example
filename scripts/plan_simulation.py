#!/usr/bin/env python3
"""The plan as traded, simulated (docs/PLAN_SIMULATION.md).

The registered test (scripts/design_test.py) bought 15 stocks at once and reviewed them every
September. The plan buys one stock a month and reviews each holding on its own anniversary. This
describes how that way of trading design M's score would have gone. It is not a test: it reads
the same years as the registered test, the sealed ones included, by the approval recorded in
docs/PLAN_SIMULATION.md, and its results choose nothing.

Two steps:

  python scripts/plan_simulation.py --build   design M's figures at every month-end, from the
                                              local cache, checked against the saved quarter-ends
  python scripts/plan_simulation.py           the simulation and its report

The plan, fixed before anything ran:

1. At each month-end, rank the list's non-financial companies (and anything held) by design M.
2. Buy the highest-ranked stock not held with the month's amount, at most 4 a sector, up to 15.
3. With 15 held, add the month's amount to the smallest holding still in the top half.
4. Review each holding 13 month-ends after it was bought, and every 12 after that: the month
   after its first anniversary, read at the month-end before. Sell it when it is outside the top
   half, has no score, is no longer in the pool, or its prices have ended. Each sale's proceeds
   buy the next highest-ranked stock not held.
5. No tax and no trading costs.
6. Beside it: the same dollars into VOO on the same days, and into the registered design M.

One comparison is declared in advance and can't be chosen on its return: buying the number 1 stock
every month whether or not it is held.

A second run compares exit rules (docs/EXIT_RULES.md), each written down before any was run:

  python scripts/plan_simulation.py --exits   eight exit rules, all else the plan

Output (data/designs/, not committed): signals_monthly.csv, plan_runs.csv, plan_report.md,
exit_runs.csv, exit_report.md.
"""
from __future__ import annotations

import argparse
import csv
import math
import statistics
import sys
from dataclasses import dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import design_signals as ds  # noqa: E402
import design_test as dt  # noqa: E402
import fetch_universe as fu  # noqa: E402

OUT = ds.DEFAULT_OUT
MONTHLY_SIGNALS = "signals_monthly.csv"
COLUMNS = ["Date", "Ticker", "On list", "SIC", "Sector", "Financial", *ds.SIGNALS]
WEIGHTS = dt.DESIGNS["M"]
HOLDINGS = 15
SECTOR_CAP = 4
SELL_LINE = 0.50
FIRST_REVIEW = 13  # month-ends after the purchase
REVIEW_EVERY = 12
MIN_YEARS = 3
FIVE_YEARS = 60
SEALED_FROM = dt.SEALED[0]




@dataclass(frozen=True)
class ExitRule:
    """When a holding is sold. The default is the plan's: at each yearly review, when its rank is
    outside the top half. A holding that has no score, has left the pool or has stopped trading is
    sold at a review under every rule."""
    name: str = "A. Your rule now"
    sell_line: float | None = SELL_LINE  # None: never sold on rank
    blind: bool = False  # sold at its first review whatever its rank
    wait: int = 0  # month-ends a sold stock can't be bought again (the blind rule's)
    monthly: bool = False  # from its first review on, reviewed at every month-end


PLAN_EXIT = ExitRule()
EXIT_RULES = [
    PLAN_EXIT,
    ExitRule("B. After a year, blind (6-month wait)", blind=True, wait=6),
    ExitRule("B3. After a year, blind (3-month wait)", blind=True, wait=3),
    ExitRule("B12. After a year, blind (12-month wait)", blind=True, wait=12),
    ExitRule("C. Never on rank", sell_line=None),
    ExitRule("D. Later (outside the top 60%)", sell_line=0.60),
    ExitRule("E. Sooner (outside the top 40%)", sell_line=0.40),
    ExitRule("F. Monthly after a year", monthly=True),
]
# The bar for a rule to replace A, set before any was run (docs/EXIT_RULES.md).
BAR_GAP = 0.01
BAR_AHEAD = 0.70


# --------------------------------------------------------------------------------------------
# Step 1: the figures at every month-end


def month_end(label: str) -> date:
    y, m = int(label[:4]), int(label[5:])
    first_of_next = date(y + (m == 12), m % 12 + 1, 1)
    return first_of_next - timedelta(days=1)


def figure_row(ticker: str, info: dict[str, Any], series: ds.Series, company: Any,
               sic: int | None, membership: dict[int, dict[int, dict[str, Any]]],
               factors: dict[str, list[float]], returns: dict[str, float], label: str
               ) -> dict[str, Any] | None:
    """One stock's design M figures at a month-end: ds.signal_rows' working, at any month."""
    p = series.prices
    t = month_end(label)
    i = p.index_on_or_before(t)
    if i is None:
        return None
    close = float(p.close[i])
    years = sorted(membership)
    ly = ds.list_year(t, years)
    on = next((membership[ly][c] for c in info["ciks"] if ly is not None
               and c in membership[ly]), None)
    row: dict[str, Any] = {
        "Date": t.isoformat(), "Ticker": ticker, "On list": 1 if on else 0, "SIC": sic,
        "Sector": bhp.sector_of(sic), "Financial": 1 if bhp.is_financial(sic) else 0,
    }
    if company is not None:
        mv = bhp.market_value(company, t, close, lambda filed: p.splits_between(filed, t))
        profit, assets, source = ds.cash_profit(company, t)
        if profit is not None and assets:
            row["Cash profitability"] = profit / assets
            if source != ds.FROM_GROSS and mv:
                row["Cash value"] = profit / mv
        change = ds.share_change(company, t, lambda a, b: p.splits_between(a, b))
        if change is not None and close > 0:
            paid = series.dividends_between(bhp._years(t, -1), p.dates[i])
            row["Net payout yield"] = paid / close - change
    row["Residual momentum"] = ds.residual_momentum(returns, factors, label)
    return row


def build(args: argparse.Namespace) -> int:
    rows = fu.read_universe(Path(args.universe))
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
    labels = dt.month_range("2011-06", ds.next_month(dt.SEALED[1]))
    out_rows: list[dict[str, Any]] = []
    for n, ticker in enumerate(sorted(tickers)):
        bars = cache.read(fu.LONG, f"{ticker}.json")
        if not bars or isinstance(bars, dict):
            continue
        series = ds.Series.from_bars(bars)
        if not series.prices.dates:
            continue
        info = tickers[ticker]
        ciks = ds.ticker_ciks(ticker, info, current)
        company = ds.joined_facts(ciks, lambda c: bhp.offline_facts(cache, c))
        if company is not None:
            company, _ = ds.without_miscounts(company)
        sic = None
        for c in reversed(ciks):
            sub = cache.read("sec", f"submissions_CIK{c:010d}.json")
            try:
                sic = int(sub["sic"]) if sub and sub.get("sic") else None
            except (TypeError, ValueError):
                sic = None
            if sic is not None:
                break
        returns = ds.monthly_returns(series)
        for label in labels:
            row = figure_row(ticker, info, series, company, sic, membership, factors, returns,
                             label)
            if row is not None:
                out_rows.append(row)
        if n % 50 == 0:
            print(f"  {n} of {len(tickers)} tickers", flush=True)
    out_rows.sort(key=lambda r: (r["Date"], r["Ticker"]))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    with (out / MONTHLY_SIGNALS).open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS)
        writer.writeheader()
        for r in out_rows:
            writer.writerow({k: ("" if r.get(k) is None else r.get(k)) for k in COLUMNS})
    print(f"{len(out_rows)} rows written to {out / MONTHLY_SIGNALS}")
    return check_against_quarters(out)


def check_against_quarters(out: Path) -> int:
    """The month-end figures at a quarter-end must be the ones the research run saved."""
    saved: dict[tuple[str, str], dict[str, str]] = {}
    with (out / "signals.csv").open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            saved[(r["Date"], r["Ticker"])] = r
    compared = different = 0
    with (out / MONTHLY_SIGNALS).open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            old = saved.get((r["Date"], r["Ticker"]))
            if old is None:
                continue
            for k in ("On list", "Financial", "Sector", *ds.SIGNALS):
                a, b = r[k], old[k]
                compared += 1
                if a == b:
                    continue
                try:
                    # The saved file keeps six significant figures.
                    same = float(f"{float(a):.6g}") == float(b)
                except ValueError:
                    same = False
                if not same:
                    different += 1
                    if different <= 5:
                        print(f"  differs: {r['Date']} {r['Ticker']} {k}: {a!r} vs saved {b!r}")
    print(f"checked against the saved quarter-ends: {compared} values compared, "
          f"{different} different")
    return 0 if different == 0 and compared > 0 else 1


# --------------------------------------------------------------------------------------------
# Step 2: the plan


Rows = dict[str, dict[str, dict[str, Any]]]  # month label -> ticker -> its figures
Returns = dict[str, dict[str, float]]  # ticker -> month label -> total return to the next month-end


@dataclass
class Holding:
    ticker: str
    sector: str
    bought: int  # index of the month-end it was first bought at
    value: float


@dataclass
class PlanRun:
    start: str
    end: str
    months: int = 0
    value: float = 0.0
    benchmark: float = 0.0
    registered: float | None = None
    holdings_after: dict[int, int] = field(default_factory=dict)
    largest_share: float = 0.0
    largest_sector: float = 0.0
    sold: float = 0.0  # dollars sold at reviews
    average_value: float = 0.0
    idle: float = 0.0  # cash that found nothing to buy, at the end
    final_holdings: int = 0


def pool_at(rows: Rows, label: str, held: set[str]) -> dict[str, dict[str, Any]]:
    """As the registered test's pool: the list's non-financial companies, plus holdings."""
    return {t: r for t, r in rows.get(label, {}).items()
            if not r["Financial"] and (r["On list"] or t in held)}


def simulate_plan(rows: Rows, returns: Returns, labels: list[str], *, repeat_first: bool = False,
                  holdings: int = HOLDINGS, sector_cap: int = SECTOR_CAP,
                  benchmark: str = dt.BENCHMARK,
                  registered: dict[str, float] | None = None,
                  exit_rule: ExitRule = PLAN_EXIT) -> PlanRun:
    """One dollar a month from labels[0], valued at the month-end after labels[-1].

    `repeat_first` is the declared comparison: buy the number 1 stock every month, held or not,
    with no limit on a sector or on how many are held."""
    run = PlanRun(start=labels[0], end=ds.next_month(labels[-1]))
    held: dict[str, Holding] = {}
    barred: dict[str, int] = {}  # ticker -> the first month-end it may be bought again
    cash = bench = reg = 0.0
    values: list[float] = []
    for i, label in enumerate(labels):
        pool = pool_at(rows, label, set(held))
        order = dt.ranked(dt.design_scores(pool, WEIGHTS))
        place = {t: k + 1 for k, t in enumerate(order)}
        keep_to = math.ceil(SELL_LINE * len(order))
        sector = lambda t: str(pool[t].get("Sector") or "Unknown")  # noqa: E731

        # The yearly review of each holding.
        proceeds: list[float] = []
        for t in list(held):
            h = held[t]
            age = i - h.bought
            if age < FIRST_REVIEW:
                continue
            if not exit_rule.monthly and (age - FIRST_REVIEW) % REVIEW_EVERY:
                continue
            outside = (exit_rule.sell_line is not None
                       and place.get(t, 0) > math.ceil(exit_rule.sell_line * len(order)))
            if t not in place or exit_rule.blind or outside:
                proceeds.append(h.value)
                run.sold += h.value
                del held[t]
                if exit_rule.wait:
                    barred[t] = i + exit_rule.wait

        def next_new() -> str | None:
            per: dict[str, int] = {}
            for h in held.values():
                per[h.sector] = per.get(h.sector, 0) + 1
            for t in order:
                if t in held or barred.get(t, 0) > i:
                    continue
                if per.get(sector(t), 0) >= sector_cap:
                    continue
                return t
            return None

        def put(t: str, amount: float) -> None:
            if t in held:
                held[t].value += amount
            else:
                held[t] = Holding(t, sector(t), i, amount)

        cash += 1.0
        if repeat_first:
            cash += sum(proceeds)
            if order:
                put(order[0], cash)
                cash = 0.0
        else:
            # Each sale's proceeds buy one replacement; what finds none waits as cash.
            for amount in proceeds:
                t = next_new() if len(held) < holdings else None
                if t is None:
                    cash += amount
                else:
                    put(t, amount)
            t = next_new() if len(held) < holdings else None
            if t is None and held:
                in_top = [h for h in held.values() if place.get(h.ticker, 10**9) <= keep_to]
                t = min(in_top, key=lambda h: (h.value, h.ticker)).ticker if in_top else None
            if t is not None:
                put(t, cash)
                cash = 0.0

        month = i + 1
        if month in (6, 12, 24):
            run.holdings_after[month] = len(held)
        total = cash + sum(h.value for h in held.values())
        values.append(total)

        # The month's growth, to the next month-end. A stock with no return has stopped trading:
        # it stays at its last value and is sold at its next review.
        for h in held.values():
            r = returns.get(h.ticker, {}).get(label)
            if r is not None:
                h.value *= 1 + r
        bench = (bench + 1.0) * (1 + returns.get(benchmark, {}).get(label, 0.0))
        if registered is not None:
            reg = (reg + 1.0) * (1 + registered.get(label, 0.0))

    run.months = len(labels)
    run.value = cash + sum(h.value for h in held.values())
    run.benchmark = bench
    run.registered = reg if registered is not None else None
    run.idle = cash
    run.final_holdings = len(held)
    if held and run.value > 0:
        run.largest_share = max(h.value for h in held.values()) / run.value
        by_sector: dict[str, float] = {}
        for h in held.values():
            by_sector[h.sector] = by_sector.get(h.sector, 0.0) + h.value
        run.largest_sector = max(by_sector.values()) / run.value
    run.average_value = statistics.fmean(values) if values else 0.0
    return run


def yearly_rate(final: float, months: int) -> float | None:
    """The yearly return that turns one dollar at the start of each month into `final`."""
    if months <= 0 or final <= 0:
        return None

    def grown(r: float) -> float:
        return sum((1 + r) ** (months - k) for k in range(months))

    lo, hi = -0.9, 1.0
    if grown(hi) < final:
        return None
    for _ in range(80):
        mid = (lo + hi) / 2
        if grown(mid) < final:
            lo = mid
        else:
            hi = mid
    return (1 + (lo + hi) / 2) ** 12 - 1


# --------------------------------------------------------------------------------------------
# Reading the data and writing the report


def load_rows(out: Path) -> Rows:
    rows: Rows = {}
    number = lambda v: float(v) if v not in ("", None) else None  # noqa: E731
    with (out / MONTHLY_SIGNALS).open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            row: dict[str, Any] = {"On list": r["On list"] == "1",
                                   "Financial": r["Financial"] == "1",
                                   "Sector": r["Sector"] or None}
            for s in ds.SIGNALS:
                row[s] = number(r[s])
            rows.setdefault(r["Date"][:7], {})[r["Ticker"]] = row
    return rows


def load_returns(out: Path) -> Returns:
    returns: Returns = {}
    with (out / "monthly.csv").open(encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            returns.setdefault(r["Ticker"], {})[r["Month"]] = float(r["Total return"])
    return returns


def registered_returns(out: Path) -> dict[str, float]:
    """The registered design M's monthly returns, from the values the test saved for its two
    windows (each starts at 1 at its first review)."""
    result: dict[str, float] = {}
    for name, start in (("values_debug_M.csv", dt.DEBUG[0]), ("values_sealed_M.csv", dt.SEALED[0])):
        path = out / name
        if not path.exists():
            continue
        prev_label, prev = start, 1.0
        with path.open(encoding="utf-8", newline="") as f:
            for r in csv.DictReader(f):
                value = float(r["Value"])
                result[prev_label] = value / prev - 1
                prev_label, prev = r["Month end"], value
    return result


def spread(xs: list[float]) -> tuple[float, float, float]:
    """The worst tenth's edge, the middle and the best tenth's edge."""
    s = sorted(xs)
    at = lambda q: s[min(len(s) - 1, max(0, round(q * (len(s) - 1))))]  # noqa: E731
    return at(0.1), statistics.median(s), at(0.9)


def pct(x: float | None) -> str:
    return "n/a" if x is None else f"{x * 100:+.1f}%"


def summarize(runs: list[PlanRun], name: str) -> list[str]:
    """One table row per comparison for a set of runs."""
    lines = []
    gaps = [(yearly_rate(r.value, r.months), yearly_rate(r.benchmark, r.months),
             yearly_rate(r.registered, r.months) if r.registered else None) for r in runs]
    vs_voo = [a - b for a, b, _ in gaps if a is not None and b is not None]
    vs_reg = [a - c for a, _, c in gaps if a is not None and c is not None]
    for label, xs in (("VOO", vs_voo), ("registered design M", vs_reg)):
        if not xs:
            continue
        low, mid, high = spread(xs)
        lines.append(f"| {name} | {label} | {len(xs)} | {pct(mid)} | {pct(low)} | {pct(high)} | "
                     f"{sum(x > 0 for x in xs) / len(xs) * 100:.0f}% |")
    return lines


def report(args: argparse.Namespace) -> int:
    out = Path(args.out)
    if not (out / MONTHLY_SIGNALS).exists():
        print(f"{out / MONTHLY_SIGNALS} not found. Build it first: "
              "python scripts/plan_simulation.py --build", file=sys.stderr)
        return 2
    rows = load_rows(out)
    returns = load_returns(out)
    reg = registered_returns(out)
    end = dt.SEALED[1]
    # A start needs ranks to buy from: the first month with at least 30 ranked stocks.
    usable = [m for m in sorted(rows)
              if len(dt.design_scores(pool_at(rows, m, set()), WEIGHTS)) >= 30]
    first = max(usable[0], dt.DEBUG[0])
    starts = [m for m in dt.month_range(first, end)
              if len(dt.month_range(m, end)) >= MIN_YEARS * 12]

    def runs_for(repeat: bool, months: int | None) -> list[PlanRun]:
        result = []
        for s in starts:
            labels = dt.month_range(s, end)
            if months is not None:
                if len(labels) < months:
                    continue
                labels = labels[:months]
            registered = reg if all(m in reg for m in labels) else None
            result.append(simulate_plan(rows, returns, labels, repeat_first=repeat,
                                        registered=registered))
        return result

    plan_full, first_full = runs_for(False, None), runs_for(True, None)
    plan_five, first_five = runs_for(False, FIVE_YEARS), runs_for(True, FIVE_YEARS)
    touches = lambda r: r.end > SEALED_FROM  # noqa: E731

    with (out / "plan_runs.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Version", "Window", "Start", "End", "Months", "Value", "VOO",
                    "Registered M", "Yearly", "VOO yearly", "Registered yearly", "Stocks at end",
                    "Largest holding", "Largest sector", "Touches sealed years"])
        for version, window, runs in (("plan", "to the end", plan_full),
                                      ("plan", "five years", plan_five),
                                      ("number 1 every month", "to the end", first_full),
                                      ("number 1 every month", "five years", first_five)):
            for r in runs:
                w.writerow([version, window, r.start, r.end, r.months, round(r.value, 4),
                            round(r.benchmark, 4),
                            "" if r.registered is None else round(r.registered, 4),
                            yearly_rate(r.value, r.months), yearly_rate(r.benchmark, r.months),
                            yearly_rate(r.registered, r.months) if r.registered else "",
                            r.final_holdings, round(r.largest_share, 4),
                            round(r.largest_sector, 4), int(touches(r))])

    med = lambda xs: statistics.median(xs) if xs else float("nan")  # noqa: E731
    turnover = [r.sold / (r.months / 12) / r.average_value for r in plan_full
                if r.average_value > 0]
    lines = [
        "# The plan as traded, simulated",
        "",
        f"Made {date.today().isoformat()} by scripts/plan_simulation.py, by the plan in "
        "docs/PLAN_SIMULATION.md.",
        "",
        "**Read with care.** This describes; it doesn't test. It uses the same years as the "
        "registered test, the sealed ones included, so a good result is weak evidence. Start "
        "months a month apart share almost all their history, so the spread below shows how much "
        "the start date matters, not how many independent tries there were. Nothing here chooses "
        "a rule.",
        "",
        "One dollar goes in at each month-end. A yearly figure is the yearly return that turns "
        "those dollars into the ending value; a gap is that figure less the same for VOO, or "
        "for the registered design M, with the same dollars on the same days. No tax, no costs.",
        "",
        "## The spread of yearly gaps",
        "",
        "| Runs | Against | Starts | Middle gap a year | Worst tenth | Best tenth | Starts "
        "ahead |",
        "|---|---|---|---|---|---|---|",
        *summarize(plan_five, "The plan, five years from each start"),
        *summarize([r for r in plan_five if not touches(r)],
                   "The plan, five years, before the sealed years"),
        *summarize([r for r in plan_five if touches(r)],
                   "The plan, five years, touching the sealed years"),
        *summarize(plan_full, f"The plan, each start to {end}"),
        *summarize(first_five, "Number 1 every month, five years"),
        *summarize(first_full, f"Number 1 every month, each start to {end}"),
        "",
        "## The mechanics of the plan",
        "",
        "| | Middle start | Lowest | Highest |",
        "|---|---|---|---|",
    ]
    for month in (6, 12, 24):
        xs = [r.holdings_after[month] for r in plan_full if month in r.holdings_after]
        lines.append(f"| Stocks held after {month} months | {med(xs):.0f} | {min(xs)} | "
                     f"{max(xs)} |")
    for label, xs in (("Stocks held at the end", [r.final_holdings for r in plan_full]),):
        lines.append(f"| {label} | {med(xs):.0f} | {min(xs)} | {max(xs)} |")
    for label, xs in (
            ("Largest holding's share at the end", [r.largest_share for r in plan_full]),
            ("Largest sector's share at the end", [r.largest_sector for r in plan_full]),
            ("Sold at reviews in a year, as a share of the holdings", turnover),
            ("Cash that found nothing to buy, share of the ending value",
             [r.idle / r.value for r in plan_full if r.value > 0])):
        lines.append(f"| {label} | {med(xs) * 100:.0f}% | {min(xs) * 100:.0f}% | "
                     f"{max(xs) * 100:.0f}% |")
    xs = [r.final_holdings for r in first_full]
    ys = [r.largest_share for r in first_full]
    lines += [
        "",
        "## What the rule against buying what you hold does",
        "",
        f"Buying the number 1 stock every month, held or not, ended with {med(xs):.0f} stocks in "
        f"the middle start ({min(xs)} to {max(xs)}), and its largest holding was "
        f"{med(ys) * 100:.0f}% of the total ({min(ys) * 100:.0f}% to {max(ys) * 100:.0f}%). "
        "It is shown to say what the rule does and can't be chosen on its return.",
        "",
        "## What would make us revisit a rule (set before the run)",
        "",
    ]
    held24 = [r.holdings_after[24] for r in plan_full if 24 in r.holdings_after]
    checks = [
        ("The plan typically holds fewer than 10 stocks after two years", med(held24) < 10,
         f"middle start: {med(held24):.0f}"),
        ("One sector is typically more than half of the holdings",
         med([r.largest_sector for r in plan_full]) > 0.5,
         f"middle start: {med([r.largest_sector for r in plan_full]) * 100:.0f}%"),
        ("More than a quarter of the holdings are sold in a typical year", med(turnover) > 0.25,
         f"middle start: {med(turnover) * 100:.0f}%"),
    ]
    for text, tripped, detail in checks:
        lines.append(f"- {'Yes' if tripped else 'No'}: {text} ({detail}).")
    lines += ["", f"Every run is in plan_runs.csv ({len(plan_full)} starts, "
                  f"{starts[0]} to {starts[-1]}).", ""]
    (out / "plan_report.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    return 0


def exits(args: argparse.Namespace) -> int:
    """The exit-rule comparison of docs/EXIT_RULES.md: every rule, five years from every start."""
    out = Path(args.out)
    if not (out / MONTHLY_SIGNALS).exists():
        print(f"{out / MONTHLY_SIGNALS} not found. Build it first: "
              "python scripts/plan_simulation.py --build", file=sys.stderr)
        return 2
    rows = load_rows(out)
    returns = load_returns(out)
    end = dt.SEALED[1]
    usable = [m for m in sorted(rows)
              if len(dt.design_scores(pool_at(rows, m, set()), WEIGHTS)) >= 30]
    first = max(usable[0], dt.DEBUG[0])
    starts = [m for m in dt.month_range(first, end) if len(dt.month_range(m, end)) >= FIVE_YEARS]
    touches = lambda r: r.end > SEALED_FROM  # noqa: E731
    med = lambda xs: statistics.median(xs) if xs else float("nan")  # noqa: E731

    results: dict[str, list[PlanRun]] = {}
    for rule in EXIT_RULES:
        results[rule.name] = [
            simulate_plan(rows, returns, dt.month_range(s, end)[:FIVE_YEARS], exit_rule=rule)
            for s in starts]
    base = results[PLAN_EXIT.name]
    yearly = lambda r: yearly_rate(r.value, r.months) or 0.0  # noqa: E731
    voo = lambda r: yearly_rate(r.benchmark, r.months) or 0.0  # noqa: E731

    with (out / "exit_runs.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["Rule", "Start", "End", "Value", "VOO", "Yearly", "VOO yearly", "Rule A yearly",
                    "Sold a year", "Stocks at end", "Largest holding", "Touches sealed years"])
        for name, runs in results.items():
            for r, a in zip(runs, base):
                w.writerow([name, r.start, r.end, round(r.value, 4), round(r.benchmark, 4),
                            yearly(r), voo(r), yearly(a),
                            r.sold / (r.months / 12) / r.average_value if r.average_value else "",
                            r.final_holdings, round(r.largest_share, 4), int(touches(r))])

    lines = [
        "# Exit rules compared",
        "",
        f"Made {date.today().isoformat()} by scripts/plan_simulation.py --exits, by "
        "docs/EXIT_RULES.md.",
        "",
        "**Read with care.** This compares; it doesn't prove. It uses the same years as everything "
        "before it, so the best rule here looks better than it is, and start months a month apart "
        "share almost all their history. The bar for changing the rule was set before any run.",
        "",
        "Everything but the exit is the plan: one dollar a month into the highest-ranked stock not "
        "held, at most 4 a sector, up to 15 stocks, no tax, five years from each start month. A "
        "gap to rule A sets each start month under the rule against the same start under A.",
        "",
        f"## Every rule, {len(starts)} start months",
        "",
        "| Rule | Middle gap to VOO | Worst tenth | Best tenth | Middle gap to rule A | Starts "
        "ahead of A | Sold in a year | Stocks at the end |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for name, runs in results.items():
        to_voo = [yearly(r) - voo(r) for r in runs]
        to_a = [yearly(r) - yearly(a) for r, a in zip(runs, base)]
        low, mid, high = spread(to_voo)
        sold = med([r.sold / (r.months / 12) / r.average_value for r in runs if r.average_value])
        ahead = "n/a" if name == PLAN_EXIT.name else \
            f"{sum(x > 0 for x in to_a) / len(to_a) * 100:.0f}%"
        lines.append(f"| {name} | {pct(mid)} | {pct(low)} | {pct(high)} | "
                     f"{'n/a' if name == PLAN_EXIT.name else pct(med(to_a))} | {ahead} | "
                     f"{sold * 100:.0f}% | {med([r.final_holdings for r in runs]):.0f} |")

    lines += ["", "## The two halves, and the bar", "",
              f"A rule replaces A only if its middle gap to A is at least {pct(BAR_GAP)} a year "
              f"and it is ahead of A in at least {BAR_AHEAD * 100:.0f}% of start months, in both "
              "halves.", "",
              "| Rule | Before the sealed years: middle gap to A | Starts ahead | Touching the "
              "sealed years: middle gap to A | Starts ahead | Clears the bar |",
              "|---|---|---|---|---|---|"]
    cleared = []
    for name, runs in results.items():
        if name == PLAN_EXIT.name:
            continue
        cells, ok = [], True
        for half in (False, True):
            gaps = [yearly(r) - yearly(a) for r, a in zip(runs, base) if touches(r) == half]
            share = sum(x > 0 for x in gaps) / len(gaps)
            ok = ok and med(gaps) >= BAR_GAP and share >= BAR_AHEAD
            cells += [pct(med(gaps)), f"{share * 100:.0f}%"]
        if ok:
            cleared.append(name)
        lines.append(f"| {name} | {' | '.join(cells)} | {'Yes' if ok else 'No'} |")
    n_before = sum(not touches(r) for r in base)
    lines += ["", f"{n_before} starts end before the sealed years and {len(base) - n_before} "
                  "touch them.", "",
              ("**No rule clears the bar. Rule A stays.**" if not cleared else
               f"**Clears the bar: {', '.join(cleared)}.** It goes to you as an amendment; the "
               "live record judges it from there."), "",
              "Every run is in exit_runs.csv.", ""]
    (out / "exit_report.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--build", action="store_true",
                        help="work out the month-end figures from the local cache first")
    parser.add_argument("--exits", action="store_true",
                        help="compare the exit rules of docs/EXIT_RULES.md")
    parser.add_argument("--universe", default=str(bhp.ROOT / "data" / "universe.csv"))
    parser.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    parser.add_argument("--out", default=str(OUT))
    args = parser.parse_args(argv)
    if args.build:
        return build(args)
    if args.exits:
        return exits(args)
    return report(args)


if __name__ == "__main__":
    sys.exit(main())
