#!/usr/bin/env python3
"""Test the two designs in docs/PREREGISTRATION.md, by the rules written down there.

Last stage of the fair test. It reads data/designs/signals.csv and monthly.csv (from
scripts/design_signals.py) and writes data/designs/report.md with the CSVs behind it. Every
weight, rule and threshold here comes from the registration; none is a setting.

The windows:
- Debugging: reviews from September 2011 to September 2020 (returns to September 30, 2021). This
  is what runs by default. It is for finding mistakes; nothing may be changed because of it.
- Sealed: a fresh portfolio started September 30, 2021, run to September 30, 2026. It is read
  only with --sealed, and every such run is added to data/designs/sealed_runs.log. Without the
  flag, no figure dated after September 30, 2021 is loaded at all.

What a run does, for each design (Q: cash profitability 50, cash value 25, net payout yield 25;
M: 45, 15, 15 and residual momentum 25):
- Scores the ranking pool at each review (the list's non-financial companies plus anything
  held): each signal as a percentile across the pool, weighted; every signal must be present.
- Runs the portfolio: 15 stocks in equal amounts, reviewed each September, sold only when out of
  the top half (or financial, or unscored), at most 4 per sector, kept holdings left alone, a
  company whose prices end held as cash until the next review.
- Measures it against VOO before and after tax, against 1,000 random portfolios under the same
  rules, and by rank correlation across the whole pool, then applies the four pass rules (on
  the sealed window only).
- Adds the comparisons of section 9, none of which can change the verdict.

Usage:
  python scripts/design_test.py              debugging window only
  python scripts/design_test.py --sealed     also the sealed window (once, when debugging is done)
"""
from __future__ import annotations

import argparse
import math
import sys
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import design_signals as ds  # noqa: E402
import evaluate_panel as ep  # noqa: E402

DEFAULT_DIR = ds.DEFAULT_OUT

# ---- The registration, as numbers (docs/PREREGISTRATION.md). Not settings. ----
DESIGNS: dict[str, dict[str, float]] = {
    "Q": {"Cash profitability": 50, "Cash value": 25, "Net payout yield": 25},
    "M": {"Cash profitability": 45, "Cash value": 15, "Net payout yield": 15,
          "Residual momentum": 25},
}
DESIGN_NAMES = {"Q": "Design Q (no momentum)", "M": "Design M (with momentum)"}
DEBUG = ("2011-09", "2021-09")  # first review month, and the month the window's returns end at
SEALED = ("2021-09", "2026-09")
TAX = 0.15
HIGH_TAX = 0.238
RANDOM_PORTFOLIOS = 1000
PASS_PERCENTILE = 75
PASS_IC = 0.025
HARVEST_BELOW = 0.85  # a holding under this share of its cost is harvested (the tax variant)
PRIOR_MEAN, PRIOR_SD = -0.008, 0.015  # the sceptical starting view of the true yearly gap
BENCHMARK = "VOO"


@dataclass(frozen=True)
class Rules:
    """The portfolio rules. The defaults are the registered ones; the grid of variants in
    section 9 changes one field at a time, for the fragility check only."""
    holdings: int = 15
    sell_line: float = 0.50
    sector_cap: int = 4
    review_month: int = 9
    weighting: str = "equal"  # or "size": by the square root of market value
    harvest: bool = False
    tax: float = 0.0


@dataclass
class Data:
    """What the test reads, already cut to what the run is allowed to see."""
    rows: dict[str, dict[str, dict[str, Any]]]  # quarter label -> ticker -> signals row
    monthly: dict[str, dict[str, tuple[float, float, float]]]  # ticker -> month -> returns
    last_month: dict[str, str]  # ticker -> its last month with a row
    ended: set[str]  # tickers whose prices have stopped for good


def load(directory: Path, sealed: bool) -> Data:
    """The lock is here: without `sealed`, nothing dated after the debugging window is kept, and
    a forward return that would reach past its end is blanked."""
    sig = pd.read_csv(directory / "signals.csv", dtype={"Ticker": str, "Sector": str})
    mon = pd.read_csv(directory / "monthly.csv", dtype={"Ticker": str})
    last_label = SEALED[1] if sealed else DEBUG[1]
    last_day = f"{last_label[:4]}-09-30"
    sig = sig[sig["Date"] <= last_day].copy()
    mon = mon[mon["Month"] < last_label].copy()
    for name, quarters in ds.HORIZONS.items():
        reach = sig["Date"].map(lambda d, n=quarters: ds.next_month(d[:7], 3 * n))
        sig.loc[reach > last_label, name] = np.nan
    rows: dict[str, dict[str, dict[str, Any]]] = {}
    for r in sig.to_dict("records"):
        rows.setdefault(r["Date"][:7], {})[r["Ticker"]] = r
    monthly: dict[str, dict[str, tuple[float, float, float]]] = {}
    for t, m, tot, price, div in zip(mon["Ticker"], mon["Month"], mon["Total return"],
                                     mon["Price return"], mon["Dividend yield"]):
        monthly.setdefault(t, {})[m] = (float(tot), float(price), float(div))
    ended = set(mon.loc[mon["Prices ended"].notna(), "Ticker"])
    return Data(rows, monthly, {t: max(m) for t, m in monthly.items()}, ended)


def has(value: Any) -> bool:
    return value is not None and not (isinstance(value, float) and math.isnan(value))


# --------------------------------------------------------------------------------------------
# Scores


def percentiles(values: dict[str, float]) -> dict[str, float]:
    """0 (lowest) to 100 (highest) across the given stocks; ties share their average place."""
    if len(values) < 2:
        return {t: 50.0 for t in values}
    names = list(values)
    ranks = pd.Series([values[t] for t in names]).rank(method="average").to_numpy()
    return {t: float((r - 1) / (len(names) - 1) * 100) for t, r in zip(names, ranks)}


def design_scores(pool: dict[str, dict[str, Any]], weights: dict[str, float]) -> dict[str, float]:
    """Each pool member's weighted average percentile, for those with every signal in the design."""
    pct = {s: percentiles({t: float(r[s]) for t, r in pool.items() if has(r.get(s))})
           for s in weights}
    total = sum(weights.values())
    return {t: sum(w * pct[s][t] for s, w in weights.items()) / total
            for t in pool if all(t in pct[s] for s in weights)}


def ranked(scores: dict[str, float]) -> list[str]:
    """Best first; ties by ticker so a run is repeatable."""
    return sorted(scores, key=lambda t: (-scores[t], t))


def pool_at(data: Data, label: str, held: set[str] = frozenset()) -> dict[str, dict[str, Any]]:
    """The ranking pool at a quarter-end: the list's non-financial companies, plus holdings."""
    rows = data.rows.get(label, {})
    return {t: r for t, r in rows.items()
            if not r["Financial"] and (r["On list"] or t in held)}


Ranker = Callable[[str, dict[str, dict[str, Any]]], dict[str, float]]


def design_ranker(weights: dict[str, float]) -> Ranker:
    return lambda label, pool: design_scores(pool, weights)


def random_ranker(weights: dict[str, float], rng: np.random.Generator) -> Ranker:
    """Random scores for exactly the stocks the design could score, so only the order differs."""
    def rank(label: str, pool: dict[str, dict[str, Any]]) -> dict[str, float]:
        able = sorted(design_scores(pool, weights))
        return dict(zip(able, rng.random(len(able)).tolist()))
    return rank


# --------------------------------------------------------------------------------------------
# The portfolio


@dataclass
class Position:
    ticker: str
    sector: str
    bought: str
    value: float
    basis: float
    start_value: float


@dataclass
class Run:
    months: list[str] = field(default_factory=list)  # each value is at the END of that month...
    values: list[float] = field(default_factory=list)  # ...starting with 1.0 at the start
    closed: list[dict[str, Any]] = field(default_factory=list)  # finished positions
    open: list[dict[str, Any]] = field(default_factory=list)  # positions held at the end
    sold_value: dict[str, float] = field(default_factory=dict)  # review label -> value sold
    cash_events: list[dict[str, Any]] = field(default_factory=list)  # prices ended while held
    tax_paid: float = 0.0
    final: float = 1.0  # after any tax due on selling everything at the end
    unfilled: int = 0  # slots left empty at some review for want of a candidate


def month_range(start: str, end: str) -> list[str]:
    out, m = [], start
    while m < end:
        out.append(m)
        m = ds.next_month(m)
    return out


def grow(value: float, basis: float, returns: tuple[float, float, float] | None, tax: float
         ) -> tuple[float, float]:
    """A month's growth. Before tax: the total return. After tax: the price move, plus the
    dividend less its tax reinvested (which raises the cost)."""
    if returns is None:
        return value, basis
    total, price, dividend = returns
    if tax == 0:
        return value * (1 + total), basis
    kept = value * dividend * (1 - tax)
    return value * (1 + price) + kept, basis + kept


def simulate(data: Data, ranker: Ranker, rules: Rules, start: str, end: str,
             neutral: frozenset[str] = frozenset()) -> Run:
    """One portfolio from the review at `start` to the month `end`. `neutral` tickers earn the
    benchmark's return while held (pass rule 4: the result without its best contributors)."""
    run = Run()
    held: dict[str, Position] = {}
    cash = 1.0
    carry = 0.0  # realized losses not yet used against gains
    bench = data.monthly.get(BENCHMARK, {})
    scores: dict[str, float] = {}
    order: list[str] = []
    recently_sold: dict[str, str] = {}

    def close(pos: Position, label: str, why: str) -> float:
        run.closed.append({"Ticker": pos.ticker, "Sector": pos.sector, "Bought": pos.bought,
                           "Sold": label, "Why": why, "Start value": pos.start_value,
                           "End value": pos.value, "Return": pos.value / pos.start_value - 1})
        return pos.value - pos.basis

    def settle(realized: float) -> float:
        """Tax due on a net realized gain after losses carried forward; updates the carry."""
        nonlocal carry
        taxable = realized - carry
        carry = max(0.0, -taxable)
        due = rules.tax * max(0.0, taxable)
        run.tax_paid += due
        return due

    def buy(ticker: str, amount: float, label: str, pool: dict[str, dict[str, Any]]) -> None:
        held[ticker] = Position(ticker, str(pool[ticker].get("Sector") or "Unknown"), label,
                                amount, amount, amount)

    for label in month_range(start, end):
        month = int(label[5:])
        quarter_end = month in (3, 6, 9, 12)
        if quarter_end and (label == start or month == rules.review_month):
            pool = pool_at(data, label, set(held))
            scores = ranker(label, pool)
            order = ranked(scores)
            place = {t: k + 1 for k, t in enumerate(order)}
            keep_to = math.ceil(rules.sell_line * len(order))
            realized = sold = 0.0
            for t in list(held):
                pos = held[t]
                gone = t not in data.rows.get(label, {})
                why = ("prices ended" if gone else "now a financial company" if t not in pool
                       else "no score" if t not in place
                       else "out of the top half" if place[t] > keep_to else None)
                if why:
                    realized += close(pos, label, why)
                    cash += pos.value
                    sold += pos.value
                    del held[t]
            total = cash + sum(p.value for p in held.values())
            run.sold_value[label] = sold / total if total > 0 else 0.0
            cash -= settle(realized)
            wanted = []
            per_sector: dict[str, int] = {}
            for p in held.values():
                per_sector[p.sector] = per_sector.get(p.sector, 0) + 1
            for t in order:
                if len(held) + len(wanted) >= rules.holdings:
                    break
                if t in held:
                    continue
                sector = str(pool[t].get("Sector") or "Unknown")
                if per_sector.get(sector, 0) >= rules.sector_cap:
                    continue
                per_sector[sector] = per_sector.get(sector, 0) + 1
                wanted.append(t)
            run.unfilled += rules.holdings - len(held) - len(wanted)
            if wanted and cash > 0:
                if rules.weighting == "size":
                    w = np.array([math.sqrt(float(pool[t]["Market value ($M)"]))
                                  if has(pool[t].get("Market value ($M)")) else 0.0 for t in wanted])
                    w = w / w.sum() if w.sum() > 0 else np.full(len(wanted), 1 / len(wanted))
                else:
                    w = np.full(len(wanted), 1 / len(wanted))
                spend = cash
                for t, share in zip(wanted, w):
                    buy(t, spend * float(share), label, pool)
                cash = 0.0
        elif rules.harvest and rules.tax > 0 and order:
            # The tax variant: a holding well under its cost is sold for the loss and replaced
            # by the best-ranked stock in its sector that isn't held or just sold.
            latest = max((q for q in data.rows if q <= label), default=None)
            pool = pool_at(data, latest, set(held)) if latest else {}
            for t in list(held):
                pos = held[t]
                if pos.value >= HARVEST_BELOW * pos.basis or t not in data.monthly \
                        or label not in data.monthly[t]:
                    continue
                swap = next((c for c in order if c not in held and c in pool
                             and str(pool[c].get("Sector") or "Unknown") == pos.sector
                             and recently_sold.get(c) not in (label, ds.next_month(label, -1))
                             and label in data.monthly.get(c, {})), None)
                if swap is None:
                    continue
                settle(close(pos, label, "loss harvested"))
                recently_sold[t] = label
                del held[t]
                buy(swap, pos.value, label, pool)

        for t, pos in held.items():
            returns = data.monthly.get(t, {}).get(label)
            if returns is None and t in data.ended and label > data.last_month.get(t, ""):
                if not any(e["Ticker"] == t and e["Bought"] == pos.bought for e in run.cash_events):
                    run.cash_events.append({"Ticker": t, "Bought": pos.bought,
                                            "Last month with a price": data.last_month.get(t, ""),
                                            "Held as cash from": label})
                continue
            if t in neutral and label in bench:
                returns = bench[label]
            pos.value, pos.basis = grow(pos.value, pos.basis, returns, rules.tax)
        run.months.append(label)
        run.values.append(cash + sum(p.value for p in held.values()))

    unrealized = 0.0
    for pos in held.values():
        run.open.append({"Ticker": pos.ticker, "Sector": pos.sector, "Bought": pos.bought,
                         "Sold": "", "Why": "still held", "Start value": pos.start_value,
                         "End value": pos.value, "Return": pos.value / pos.start_value - 1})
        unrealized += pos.value - pos.basis
    value = run.values[-1] if run.values else 1.0
    run.final = value - rules.tax * max(0.0, unrealized - carry)
    return run


def fund(data: Data, ticker: str, start: str, end: str, tax: float = 0.0) -> tuple[list[float], float]:
    """A fund bought at `start` and held: its value each month, and what is left after tax on
    selling at the end."""
    value = basis = 1.0
    values = []
    for label in month_range(start, end):
        value, basis = grow(value, basis, data.monthly.get(ticker, {}).get(label), tax)
        values.append(value)
    return values, (value - tax * max(0.0, value - basis)) if values else 1.0


def basket(data: Data, start: str, end: str, by_size: bool) -> list[float]:
    """Every stock in the ranking pool, re-formed each September: in equal amounts, or weighted
    by market value. Before tax."""
    value, weights = 1.0, {}
    values = []
    for label in month_range(start, end):
        if label == start or label[5:] == "09":
            pool = {t: r for t, r in pool_at(data, label).items() if label in data.monthly.get(t, {})}
            if by_size:
                sized = {t: float(r["Market value ($M)"]) for t, r in pool.items()
                         if has(r.get("Market value ($M)"))}
                total = sum(sized.values())
                weights = {t: value * v / total for t, v in sized.items()} if total > 0 else {}
            else:
                weights = {t: value / len(pool) for t in pool} if pool else {}
        for t in weights:
            returns = data.monthly.get(t, {}).get(label)
            if returns is not None:
                weights[t] *= 1 + returns[0]
        value = sum(weights.values()) if weights else value
        values.append(value)
    return values


# --------------------------------------------------------------------------------------------
# Measures


def yearly(values: list[float], months: int) -> float:
    """The yearly rate that turns 1 into the last value over that many months."""
    return float(values[-1] ** (12 / months) - 1) if values and months > 0 and values[-1] > 0 else math.nan


def quarterly_returns(values: list[float]) -> np.ndarray:
    v = np.array([1.0, *values])
    ends = v[::3]
    return ends[1:] / ends[:-1] - 1


def gap_range(a: list[float], b: list[float], rng: np.random.Generator, draws: int = 2000
              ) -> dict[str, float]:
    """The average yearly gap between two value series from their quarterly returns, with a 90%
    range from resampling whole years (four quarters kept together)."""
    d = quarterly_returns(a) - quarterly_returns(b)
    years = [d[k:k + 4] for k in range(0, len(d) - len(d) % 4, 4)]
    if len(years) < 2:
        return {"mean": float(d.mean() * 4) if len(d) else math.nan, "low": math.nan,
                "high": math.nan, "years": len(years)}
    block = np.array([y.sum() for y in years])
    picks = rng.integers(0, len(block), size=(draws, len(block)))
    means = block[picks].mean(axis=1)
    return {"mean": float(block.mean()), "low": float(np.percentile(means, 5)),
            "high": float(np.percentile(means, 95)), "years": len(years),
            "sd": float(block.std(ddof=1))}


def overlap_t(series: pd.Series, quarters: int) -> float:
    """t for the average of a quarterly series whose values each look `quarters` ahead, so
    neighbours share most of their months: the plain t divided by the square root of
    `quarters`. Forty quarters of two-year returns are five separate stretches, not forty. The
    plain t goes beyond 2 about half the time when nothing is there; this one about one time in
    eleven (one in sixteen for a year ahead). For one quarter ahead it is the plain t."""
    return ep.summarize(series)["t"] / math.sqrt(quarters)


def deepest_fall(values: list[float]) -> float:
    v = np.array([1.0, *values])
    return float(np.min(v / np.maximum.accumulate(v) - 1))


def ic_table(data: Data, start: str, end: str) -> pd.DataFrame:
    """Rank correlation across the on-list non-financial pool, each quarter-end, between each
    signal or score and the return over the next 1, 4 and 8 quarters."""
    composites = {DESIGN_NAMES[k]: w for k, w in DESIGNS.items()}
    for k, w in DESIGNS.items():
        for left in w:
            composites[f"{DESIGN_NAMES[k]} without {left.lower()}"] = {
                s: x for s, x in w.items() if s != left}
    out = []
    for label in sorted(q for q in data.rows if start <= q < end):
        pool = pool_at(data, label)
        series = {s: {t: float(r[s]) for t, r in pool.items() if has(r.get(s))} for s in ds.SIGNALS}
        series.update({name: design_scores(pool, w) for name, w in composites.items()})
        for name, values in series.items():
            row = {"Quarter": label, "Signal": name, "Stocks": len(values)}
            for horizon in ds.HORIZONS:
                x, y = [], []
                for t, v in values.items():
                    if has(pool[t].get(horizon)):
                        x.append(v)
                        y.append(float(pool[t][horizon]))
                row[horizon] = ep.spearman(np.array(x), np.array(y)) if len(x) >= 20 else None
            out.append(row)
    return pd.DataFrame(out)


def fifths(data: Data, weights: dict[str, float], start: str, end: str) -> pd.DataFrame:
    """The pool cut into fifths by score each September, with each fifth's average return over
    the following year."""
    rows = []
    for label in sorted(q for q in data.rows if start <= q < end and q[5:] == "09"):
        pool = pool_at(data, label)
        scores = design_scores(pool, weights)
        order = [t for t in ranked(scores) if has(pool[t].get("Fwd 4Q"))]
        if len(order) < 25:
            continue
        row: dict[str, Any] = {"Review": label}
        for k in range(5):
            part = order[k * len(order) // 5:(k + 1) * len(order) // 5]
            row[f"Fifth {k + 1}"] = float(np.mean([float(pool[t]["Fwd 4Q"]) for t in part]))
        rows.append(row)
    return pd.DataFrame(rows)


def contributions(run: Run, data: Data) -> pd.DataFrame:
    """Each position against the benchmark over its own months: what it ended at, and what the
    same money would have ended at in the benchmark."""
    bench = data.monthly.get(BENCHMARK, {})
    end = ds.next_month(run.months[-1]) if run.months else ""
    out = []
    for p in [*run.closed, *run.open]:
        months = month_range(p["Bought"], p["Sold"] or end)
        grown = float(np.prod([1 + bench[m][0] for m in months if m in bench])) if months else 1.0
        out.append({**p, "Months": len(months), "Benchmark return": grown - 1,
                    "Gained over benchmark": p["End value"] - p["Start value"] * grown})
    return pd.DataFrame(out)


def sector_split(data: Data, run_positions: pd.DataFrame, start: str, end: str) -> dict[str, float]:
    """The portfolio's gap to the equal-amounts pool, year by year, split into sector tilt and
    stock choice within sectors (summed over the years)."""
    tilt = choice = 0.0
    for label in [m for m in month_range(start, end) if m == start or m[5:] == "09"]:
        year_end = min(ds.next_month(label, 12), end)
        months = month_range(label, year_end)

        def year_return(t: str) -> float | None:
            rs = [data.monthly.get(t, {}).get(m) for m in months]
            return float(np.prod([1 + r[0] for r in rs if r is not None]) - 1) if any(rs) else None

        pool = {t: (str(r.get("Sector") or "Unknown"), year_return(t))
                for t, r in pool_at(data, label).items()}
        pool = {t: v for t, v in pool.items() if v[1] is not None}
        if not pool:
            continue
        held = run_positions[(run_positions["Bought"] <= label)
                             & ((run_positions["Sold"] == "") | (run_positions["Sold"] > label))]
        mine = {t: pool[t] for t in held["Ticker"] if t in pool}
        if not mine:
            continue
        pool_ret = float(np.mean([r for _, r in pool.values()]))
        sectors = sorted({s for s, _ in pool.values()})
        for s in sectors:
            in_pool = [r for sec, r in pool.values() if sec == s]
            in_mine = [r for sec, r in mine.values() if sec == s]
            w_pool, w_mine = len(in_pool) / len(pool), len(in_mine) / len(mine)
            sector_ret = float(np.mean(in_pool))
            tilt += (w_mine - w_pool) * (sector_ret - pool_ret)
            if in_mine:
                choice += w_mine * (float(np.mean(in_mine)) - sector_ret)
    return {"tilt": tilt, "choice": choice}


def belief(gap: float, sd: float, years: float) -> float:
    """The chance the true yearly gap is above zero, starting from the sceptical view
    (PRIOR_MEAN, PRIOR_SD) and updating with an observed average `gap` over `years` whose
    year-to-year spread is `sd`."""
    if not years > 0 or not sd > 0 or math.isnan(gap):
        return math.nan
    se2 = sd * sd / years
    precision = 1 / PRIOR_SD ** 2 + 1 / se2
    mean = (PRIOR_MEAN / PRIOR_SD ** 2 + gap / se2) / precision
    return float(0.5 * (1 + math.erf(mean * math.sqrt(precision) / math.sqrt(2))))


VARIANTS = [Rules(holdings=n, sell_line=s, sector_cap=c, review_month=m, weighting=w)
            for m in (9, 3) for n in (10, 15, 20) for s in (0.40, 0.50, 0.60)
            for c in (3, 4, 5) for w in ("equal", "size")]


def variant_start(start: str, rules: Rules) -> str:
    """A March-review variant starts at the March after the window's September start."""
    return start if rules.review_month == 9 else ds.next_month(start, 6)


@dataclass
class Outcome:
    """Everything measured for one design on one window."""
    design: str
    run: Run
    after_tax: Run
    months: int
    random_finals: np.ndarray
    percentile: float
    positions: pd.DataFrame
    without_best: dict[int, float]
    gap: dict[str, float]
    after_tax_gap: dict[str, float]
    split: dict[str, float]
    hit_rate: float
    random_hit_rate: float
    variants: pd.DataFrame
    tax_table: list[dict[str, Any]]
    turnover: float
    mean_ic: float
    rules_passed: dict[str, bool] | None = None


def measure(data: Data, design: str, window: tuple[str, str], bench_values: list[float],
            bench_after_tax: float, ics: pd.DataFrame, seed: int, randoms: int) -> Outcome:
    weights = DESIGNS[design]
    start, end = window
    rules = Rules()
    run = simulate(data, design_ranker(weights), rules, start, end)
    after = simulate(data, design_ranker(weights), replace(rules, tax=TAX), start, end)
    months = len(run.months)
    rng = np.random.default_rng(seed)
    finals, hits = [], []
    for _ in range(randoms):
        r = simulate(data, random_ranker(weights, rng), rules, start, end)
        finals.append(r.values[-1] if r.values else 1.0)
        c = contributions(r, data)
        hits.append(float((c["Gained over benchmark"] > 0).mean()) if len(c) else math.nan)
    finals_arr = np.array(finals)
    final = run.values[-1] if run.values else 1.0
    positions = contributions(run, data)
    by_ticker = (positions.groupby("Ticker")["Gained over benchmark"].sum()
                 .sort_values(ascending=False) if len(positions) else pd.Series(dtype=float))
    without = {}
    for k in (1, 2, 3):
        best = frozenset(by_ticker.index[:k])
        r = simulate(data, design_ranker(weights), rules, start, end, neutral=best)
        without[k] = r.values[-1] if r.values else 1.0
    brng = np.random.default_rng(seed + 1)
    bench_tax_values, _ = fund(data, BENCHMARK, start, end, TAX)
    grid = []
    for v in VARIANTS:
        s = variant_start(start, v)
        r = simulate(data, design_ranker(weights), v, s, end)
        b, _ = fund(data, BENCHMARK, s, end)
        grid.append({"Review month": "September" if v.review_month == 9 else "March",
                     "Stocks": v.holdings, "Sell line": v.sell_line, "Sector cap": v.sector_cap,
                     "Amounts": v.weighting, "Yearly return": yearly(r.values, len(r.months)),
                     "Benchmark": yearly(b, len(r.months)),
                     "Registered": v == rules})
    grid_df = pd.DataFrame(grid)
    grid_df["Gap"] = grid_df["Yearly return"] - grid_df["Benchmark"]
    tax_table = []
    for rate in (TAX, HIGH_TAX):
        for harvest in (False, True):
            r = simulate(data, design_ranker(weights), replace(rules, tax=rate, harvest=harvest),
                         start, end)
            _, b_final = fund(data, BENCHMARK, start, end, rate)
            tax_table.append({"Rate": rate, "Harvesting": harvest, "Ending value": r.final,
                              "Benchmark": b_final, "Tax paid": r.tax_paid,
                              "Harvests": sum(1 for p in r.closed if p["Why"] == "loss harvested")})
    mine = ics[(ics["Signal"] == DESIGN_NAMES[design])]["Fwd 1Q"].dropna()
    reviews = [v for k, v in run.sold_value.items() if k != start]
    return Outcome(
        design=design, run=run, after_tax=after, months=months, random_finals=finals_arr,
        percentile=float((finals_arr < final).mean() * 100) if len(finals_arr) else math.nan,
        positions=positions, without_best=without,
        gap=gap_range(run.values, bench_values, brng),
        after_tax_gap=gap_range(after.values, bench_tax_values, brng),
        split=sector_split(data, positions, start, end),
        hit_rate=float((positions["Gained over benchmark"] > 0).mean()) if len(positions) else math.nan,
        random_hit_rate=float(np.nanmean(hits)) if hits else math.nan,
        variants=grid_df, tax_table=tax_table,
        turnover=float(np.mean(reviews)) if reviews else 0.0,
        mean_ic=float(mine.mean()) if len(mine) else math.nan,
    )


def apply_rules(o: Outcome, bench_final: float, bench_after_tax: float) -> dict[str, bool]:
    """The four pass rules of section 7, on a sealed outcome."""
    final = o.run.values[-1] if o.run.values else 1.0
    return {
        "1. After-tax ending value above VOO's": o.after_tax.final > bench_after_tax,
        f"2. Before-tax return above the {PASS_PERCENTILE}th percentile of random portfolios":
            bool(len(o.random_finals)) and final > float(np.percentile(o.random_finals, PASS_PERCENTILE)),
        f"3. Average quarterly IC across the list at least +{PASS_IC}":
            not math.isnan(o.mean_ic) and o.mean_ic >= PASS_IC,
        "4. Still above VOO before tax without its two best contributors":
            o.without_best[2] > bench_final,
    }


# --------------------------------------------------------------------------------------------
# The report


def pct(x: float | None, digits: int = 1) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:+.{digits}f}%"


def rate(x: float | None) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:.0f}%"


def spread(x: float) -> str:
    return "n/a" if math.isnan(x) else f"{100 * x:.1f}%"


def money(x: float) -> str:
    return "n/a" if math.isnan(x) else f"${x:,.2f}"


def window_report(name: str, window: tuple[str, str], data: Data, outcomes: dict[str, Outcome],
                  ics: pd.DataFrame, sealed: bool) -> list[str]:
    start, end = window
    months = len(month_range(start, end))
    bench, bench_final_tax = fund(data, BENCHMARK, start, end, 0.0)
    _, bench_after = fund(data, BENCHMARK, start, end, TAX)
    equal, sized = basket(data, start, end, False), basket(data, start, end, True)
    have = len(next(iter(outcomes.values())).run.months)
    out = [f"## {name}: first review at the end of {start}, returns to the end of {end}", ""]
    if have < months:
        out += [f"**Only {have} of {months} months have prices so far**, so every figure below "
                "covers a shorter stretch than the window.", ""]

    out += ["### What $1 became", "",
            "Before tax, with dividends, from the first review to the end of the window.", ""]
    rows = []
    for k, o in outcomes.items():
        rows.append([DESIGN_NAMES[k], money(o.run.values[-1]), pct(yearly(o.run.values, o.months)),
                     money(o.after_tax.final), pct(deepest_fall(o.run.values), 0)])
    rows.append(["VOO", money(bench[-1]), pct(yearly(bench, have)), money(bench_after),
                 pct(deepest_fall(bench), 0)])
    rows.append(["Every pool stock, equal amounts", money(equal[-1]), pct(yearly(equal, have)),
                 "n/a", pct(deepest_fall(equal), 0)])
    rows.append(["Every pool stock, by size", money(sized[-1]), pct(yearly(sized, have)), "n/a",
                 pct(deepest_fall(sized), 0)])
    for k, o in outcomes.items():
        r = o.random_finals
        if len(r):
            rows.append([f"Random portfolios, {DESIGN_NAMES[k][:8]} rules (middle; 25th to 75th)",
                         f"{money(float(np.median(r)))} ({money(float(np.percentile(r, 25)))} to "
                         f"{money(float(np.percentile(r, 75)))})",
                         pct(float(np.median(r)) ** (12 / o.months) - 1), "n/a", "n/a"])
    out += ep.table(["", "Ending value", "A year", f"After tax at {TAX:.0%}, all sold at the end",
                     "Deepest fall"], rows)

    if sealed:
        out += ["### The verdict", "",
                "The four pass rules, fixed in advance. A design passes only if all four hold, and "
                "its average IC on the debugging window was above 0.", ""]
        for k, o in outcomes.items():
            rules = o.rules_passed or {}
            out += [f"**{DESIGN_NAMES[k]}: {'PASSES' if rules and all(rules.values()) else 'does not pass'}**", ""]
            out += [f"- {'Yes' if ok else 'No'}: {rule}" for rule, ok in rules.items()]
            out += [""]
    else:
        out += ["No verdict here: the pass rules apply to the sealed window only.", ""]

    out += ["### Is the gap real, or noise?", "",
            "The average yearly gap to VOO from quarterly returns, with a 90% range from "
            "resampling whole years. A range that straddles 0 means these years can't tell the "
            "design from VOO.", ""]
    rows = [[DESIGN_NAMES[k], pct(o.gap["mean"]), f"{pct(o.gap['low'])} to {pct(o.gap['high'])}",
             pct(o.after_tax_gap["mean"]), str(o.gap["years"])] for k, o in outcomes.items()]
    if len(outcomes) == 2:
        a, b = (outcomes[k] for k in outcomes)
        g = gap_range(a.run.values, b.run.values, np.random.default_rng(5))
        rows.append([f"{DESIGN_NAMES[a.design][:8]} minus {DESIGN_NAMES[b.design][:8]}",
                     pct(g["mean"]), f"{pct(g['low'])} to {pct(g['high'])}", "n/a", str(g["years"])])
    out += ep.table(["", "Gap a year, before tax", "90% range", "Gap a year, after tax",
                     "Whole years"], rows)

    out += ["### Was it the picking, or the list?", "",
            "The gap to VOO split in two: what holding the whole pool in equal amounts gave, "
            "and what choosing these 15 added on top. The second part is split again, year by "
            "year, into leaning towards sectors that did well and picking well within sectors.", ""]
    rows = []
    for k, o in outcomes.items():
        mine, eq, vo = yearly(o.run.values, o.months), yearly(equal, have), yearly(bench, have)
        rows.append([DESIGN_NAMES[k], pct(mine - vo), pct(eq - vo), pct(mine - eq),
                     pct(o.split["tilt"] / max(o.months / 12, 1)),
                     pct(o.split["choice"] / max(o.months / 12, 1)),
                     rate(o.percentile / 100)])
    out += ep.table(["", "Gap to VOO a year", "From the pool in equal amounts", "From the picking",
                     "of which sector tilt", "of which stock choice",
                     "Random portfolios it beat"], rows)

    out += ["### Signal by signal", "",
            "Each quarter-end, across every scored stock in the pool (not just the 15 held), the "
            "rank correlation between the signal and the return that followed. Typical good "
            "signals average 0.02 to 0.05. The t for a year and two years ahead is cut down "
            "because neighbouring quarters share most of their months: forty quarters of "
            "two-year returns are five separate stretches, not forty.", ""]
    part = ics[(ics["Quarter"] >= start) & (ics["Quarter"] < end)]
    rows = []
    for signal in part["Signal"].drop_duplicates():
        s = part[part["Signal"] == signal]
        cells = [signal]
        for horizon, quarters in ds.HORIZONS.items():
            values = s[horizon].astype(float)
            cells += [ep.num(ep.summarize(values)["mean"]), ep.num(overlap_t(values, quarters), 2)]
        rows.append([*cells, str(int(s["Fwd 1Q"].notna().sum()))])
    out += ep.table(["Signal or score", "Next quarter: IC", "t", "Next year: IC", "t",
                     "Next 2 years: IC", "t", "Quarters"], rows)

    out += ["### Top to bottom", "",
            "The pool cut into fifths by score each September; each fifth's average return over "
            "the following year. A score that works steps down from the first to the fifth.", ""]
    rows = []
    for k in outcomes:
        f = fifths(data, DESIGNS[k], start, end)
        if f.empty:
            rows.append([DESIGN_NAMES[k], *["n/a"] * 6])
            continue
        means = [float(f[f"Fifth {j}"].mean()) for j in range(1, 6)]
        rows.append([DESIGN_NAMES[k], *[pct(m) for m in means], pct(means[0] - means[4])])
    out += ep.table(["", "Top fifth", "2nd", "3rd", "4th", "Bottom fifth", "Top minus bottom"], rows)

    out += ["### Who carried it", ""]
    for k, o in outcomes.items():
        p = o.positions
        if p.empty:
            continue
        final = o.run.values[-1]
        out += [f"**{DESIGN_NAMES[k]}.** {len(p)} positions; {rate(o.hit_rate)} beat VOO over "
                f"their own months (random portfolios: {rate(o.random_hit_rate)}). Ending value "
                f"{money(final)}; with the best contributor earning VOO's return instead "
                f"{money(o.without_best[1])}, the best two {money(o.without_best[2])}, the best "
                f"three {money(o.without_best[3])} (VOO: {money(bench[-1])}).", ""]
        top = p.sort_values("Gained over benchmark", ascending=False)
        rows = [[r["Ticker"], r["Sector"], r["Bought"], r["Sold"] or "held", str(r["Months"]),
                 pct(r["Return"], 0), pct(r["Benchmark return"], 0), r["Why"]]
                for _, r in pd.concat([top.head(5), top.tail(5)]).drop_duplicates().iterrows()]
        out += ep.table(["Stock", "Sector", "Bought", "Sold", "Months", "Return", "VOO same months",
                         "Why sold"], rows)

    out += ["### Year by year", "",
            "From each September to the next (the last may be shorter).", ""]
    marks = [i for i, m in enumerate(month_range(start, end)[:have]) if m == start or m[5:] == "09"]
    header = ["From", *[DESIGN_NAMES[k] for k in outcomes], "VOO", "Pool, equal amounts"]
    rows = []
    for a, b in zip(marks, [*marks[1:], have]):
        def over(values: list[float]) -> float:
            before = values[a - 1] if a > 0 else 1.0
            return values[b - 1] / before - 1
        rows.append([month_range(start, end)[a], *[pct(over(o.run.values)) for o in outcomes.values()],
                     pct(over(bench)), pct(over(equal))])
    out += ep.table(header, rows)
    vq = quarterly_returns(bench)
    rows = []
    for k, o in outcomes.items():
        d = quarterly_returns(o.run.values) - vq
        up, down = d[vq > 0], d[vq <= 0]
        rows.append([DESIGN_NAMES[k], pct(float(up.mean())) if len(up) else "n/a", str(len(up)),
                     pct(float(down.mean())) if len(down) else "n/a", str(len(down))])
    out += ep.table(["Gap to VOO in a quarter when VOO...", "rose", "quarters", "fell", "quarters"], rows)

    out += ["### Would small changes have mattered?", "",
            f"The {len(VARIANTS)} variants declared in advance (review month, 10/15/20 stocks, "
            "sell line, sector cap, equal or size-weighted amounts), each against VOO over its "
            "own dates. None can be chosen; they show whether the registered result is typical "
            "or a lucky corner.", ""]
    rows = []
    for k, o in outcomes.items():
        v = o.variants
        reg = float(v.loc[v["Registered"], "Gap"].iloc[0])
        rows.append([DESIGN_NAMES[k], pct(reg), rate(float((v["Gap"] > 0).mean())),
                     f"{pct(float(v['Gap'].min()))} to {pct(float(v['Gap'].max()))}",
                     pct(float(v["Gap"].median())),
                     f"{int((v['Gap'] > reg).sum()) + 1} of {len(v)}"])
    out += ep.table(["", "Registered gap a year", "Variants beating VOO", "Range of gaps",
                     "Middle variant", "Registered's rank among them (1 is best)"], rows)

    out += ["### The tax edges", "",
            "Ending value after tax with everything sold at the end, beside VOO's on the same "
            "terms. Harvesting sells a holding more than 15% under its cost at a month-end and "
            "replaces it with the best-ranked stock in its sector.", ""]
    rows = []
    for k, o in outcomes.items():
        for t in o.tax_table:
            rows.append([DESIGN_NAMES[k], f"{t['Rate']:.1%}", "yes" if t["Harvesting"] else "no",
                         money(t["Ending value"]), money(t["Benchmark"]),
                         pct(t["Ending value"] / t["Benchmark"] - 1), str(t["Harvests"])])
    out += ep.table(["", "Tax rate", "Loss harvesting", "Ending value", "VOO", "Ahead of VOO by",
                     "Harvests"], rows)
    out += ["Turnover (the share of the portfolio sold at a yearly review, on average): "
            + "; ".join(f"{DESIGN_NAMES[k]} {rate(o.turnover)}" for k, o in outcomes.items()) + ".", ""]

    out += ["### What to believe afterwards", "",
            f"Start from a sceptical view of the true after-tax gap to VOO ({PRIOR_MEAN:+.1%} a "
            f"year, give or take {PRIOR_SD:.1%}) and update it with this window. The chance the "
            "true gap is above zero:", ""]
    rows = []
    for k, o in outcomes.items():
        g = o.after_tax_gap
        rows.append([DESIGN_NAMES[k], pct(g["mean"]), spread(g.get("sd", math.nan)), str(g["years"]),
                     rate(belief(g["mean"], g.get("sd", math.nan), g["years"]))])
    out += ep.table(["", "Observed gap a year, after tax", "Its year-to-year spread", "Years",
                     "Chance the true gap is above zero"], rows)
    before = 0.5 * (1 + math.erf(PRIOR_MEAN / PRIOR_SD / math.sqrt(2)))
    out += [f"Before any result the same starting view gives {rate(before)}. A few years move "
            "it only a little.", ""]

    events = [e for o in outcomes.values() for e in o.run.cash_events]
    if events:
        out += ["### Companies whose prices ended while held", "",
                "Held as cash from the last price until the next review. Check each was a buyout "
                "and not a failure (a failure should count as a 30% loss from the last price).", ""]
        seen = {(e["Ticker"], e["Bought"]): e for e in events}
        out += ep.table(["Stock", "Bought", "Last month with a price", "Held as cash from"],
                        [[e["Ticker"], e["Bought"], e["Last month with a price"],
                          e["Held as cash from"]] for e in seen.values()])
    return out


def coverage(data: Data, window: tuple[str, str]) -> list[list[str]]:
    rows = []
    for label in sorted(q for q in data.rows if window[0] <= q < window[1] and q[5:] == "09"):
        pool = pool_at(data, label)
        listed = sum(1 for r in data.rows[label].values() if r["On list"])
        cells = [label, str(listed), str(len(pool))]
        for k, w in DESIGNS.items():
            cells.append(str(len(design_scores(pool, w))))
        missing = {s: sum(1 for r in pool.values() if not has(r.get(s))) for s in ds.SIGNALS}
        cells.append(", ".join(f"{s.lower()} {n}" for s, n in missing.items() if n))
        rows.append(cells)
    return rows


def unscored(data: Data, window: tuple[str, str]) -> list[list[str]]:
    """Every pool company with a figure missing at a September review: which, and when."""
    found: dict[tuple[str, str], list[str]] = {}
    for label in sorted(q for q in data.rows if window[0] <= q < window[1] and q[5:] == "09"):
        for t, r in pool_at(data, label).items():
            missing = ", ".join(s.lower() for s in ds.SIGNALS if not has(r.get(s)))
            if missing:
                found.setdefault((t, missing), []).append(label[:4])
    return [[t, missing, " ".join(years)] for (t, missing), years in sorted(found.items())]


def run(args: argparse.Namespace) -> int:
    directory = Path(args.dir)
    if not (directory / "signals.csv").exists() or not (directory / "monthly.csv").exists():
        print(f"{directory / 'signals.csv'} not found. Build it first: python "
              "scripts/design_signals.py", file=sys.stderr)
        return 2
    data = load(directory, args.sealed)
    if BENCHMARK not in data.monthly:
        print(f"No prices for {BENCHMARK} in monthly.csv: fetch it (scripts/fetch_universe.py) "
              "and run scripts/design_signals.py again.", file=sys.stderr)
        return 2
    windows = [("Debugging window", DEBUG)] + ([("Sealed window", SEALED)] if args.sealed else [])
    results: dict[str, dict[str, Outcome]] = {}
    ics = ic_table(data, DEBUG[0], SEALED[1] if args.sealed else DEBUG[1])
    lines = [
        "# The two designs, tested",
        "",
        f"Made {datetime.now().strftime('%Y-%m-%d %H:%M')} by scripts/design_test.py, by the rules "
        "in docs/PREREGISTRATION.md.",
        "",
        "- **Design Q:** cash profitability 50, cash value 25, net payout yield 25.",
        "- **Design M:** cash profitability 45, cash value 15, net payout yield 15, residual "
        "momentum 25.",
        "- 15 stocks in equal amounts from each year's 150 largest companies (financials out), "
        "reviewed each September, sold only when out of the top half, at most 4 a sector.",
        ("- **The sealed window (September 2021 on) was opened for this report.**" if args.sealed
         else "- **The sealed window (September 2021 on) was not read.** Run with --sealed once, "
              "when the debugging window shows no more mistakes."),
        "",
        "Read with care: even the full window is too short to prove a design works. It can show "
        "that one is not supported.",
        "",
    ]
    for name, window in windows:
        months = [m for m in month_range(*window) if m in data.monthly[BENCHMARK]]
        if len(months) < 12:
            lines += [f"## {name}", "", "Under a year of prices in this window so far: not run.", ""]
            continue
        end = ds.next_month(months[-1])
        used = (window[0], end)
        bench, bench_final = fund(data, BENCHMARK, *used)
        _, bench_after = fund(data, BENCHMARK, *used, TAX)
        outcomes = {k: measure(data, k, used, bench, bench_after, ics, 100 + i, args.random)
                    for i, k in enumerate(DESIGNS)}
        if name.startswith("Sealed"):
            for o in outcomes.values():
                o.rules_passed = apply_rules(o, bench[-1], bench_after)
                debug_ic = results.get("Debugging window", {}).get(o.design)
                o.rules_passed["Consistency: average IC on the debugging window above 0"] = (
                    debug_ic is not None and debug_ic.mean_ic > 0)
        results[name] = outcomes
        lines += window_report(name, used, data, outcomes, ics, name.startswith("Sealed"))

    lines += ["## The data", "",
              "At each September review: companies on the list, in the ranking pool (financials "
              "out), with a score under each design, and how many pool companies lacked each "
              "figure.", ""]
    read = (DEBUG[0], SEALED[1] if args.sealed else DEBUG[1])
    lines += ep.table(["Review", "On the list", "In the pool", "Scored, Q", "Scored, M",
                       "Missing figures"], coverage(data, read))
    gaps = unscored(data, read)
    if gaps:
        lines += ["Each pool company with a figure missing at a review, and the years. A design "
                  "can't score it then, so it can't be bought and a holding is sold.", ""]
        lines += ep.table(["Stock", "Missing", "September reviews"], gaps)
    audit_path = directory / "audit.csv"
    if audit_path.exists():
        audit = pd.read_csv(audit_path)
        if not args.sealed:  # the lock covers this file too
            audit = audit[audit["Date"] <= f"{DEBUG[1]}-30"]
        moves = audit[audit["Check"] == "one-day move"]
        sizes = audit[audit["Check"] == "size against stated float"]
        counts = audit[audit["Check"] == "share count set aside"]
        lines += [f"For a look, in {audit_path.name}: {len(moves)} one-day price moves beyond "
                  f"{ds.BIG_MOVE:.0%} (an unadjusted spin-off looks like a crash) across "
                  f"{moves['Ticker'].nunique()} tickers; {len(sizes)} list dates across "
                  f"{sizes['Ticker'].nunique()} tickers where price times filed shares is far "
                  "from the size the annual report stated (the wrong ticker, or a share count "
                  f"that covers one class only); and {len(counts)} impossible share counts set "
                  f"aside across {counts['Ticker'].nunique()} tickers.", ""]
        if len(sizes):
            worst = sizes.assign(off=(np.log(sizes["Value"].astype(float))).abs()) \
                .sort_values("off", ascending=False).drop_duplicates("Ticker").head(15)
            lines += ep.table(["Ticker", "Date", "Price x shares over stated size", "Detail"],
                              [[r["Ticker"], r["Date"], ep.num(float(r["Value"]), 2), r["Detail"]]
                               for _, r in worst.iterrows()])

    directory.mkdir(parents=True, exist_ok=True)
    report = directory / "report.md"
    report.write_text("\n".join(lines) + "\n", encoding="utf-8")
    ics.to_csv(directory / "ic_by_quarter.csv", index=False, float_format="%.6g")
    for name, outcomes in results.items():
        tag = "sealed" if name.startswith("Sealed") else "debug"
        for k, o in outcomes.items():
            o.positions.to_csv(directory / f"positions_{tag}_{k}.csv", index=False, float_format="%.6g")
            o.variants.to_csv(directory / f"variants_{tag}_{k}.csv", index=False, float_format="%.6g")
            # Each value stands at the end of the month named (the month after its return began).
            pd.DataFrame({"Month end": [ds.next_month(m) for m in o.run.months],
                          "Value": o.run.values, "After tax": o.after_tax.values}).to_csv(
                directory / f"values_{tag}_{k}.csv", index=False, float_format="%.6g")
    if args.sealed and "Sealed window" in results:
        with (directory / "sealed_runs.log").open("a", encoding="utf-8") as f:
            for k, o in results["Sealed window"].items():
                passed = bool(o.rules_passed) and all(o.rules_passed.values())
                f.write(f"{datetime.now().isoformat(timespec='seconds')} design {k} "
                        f"ending value {o.run.values[-1]:.4f} after tax {o.after_tax.final:.4f} "
                        f"{'PASS' if passed else 'no pass'}\n")
        runs = sum(1 for _ in (directory / "sealed_runs.log").open(encoding="utf-8")) // len(DESIGNS)
        print(f"The sealed window was opened: sealed run number {runs}, logged in "
              f"{directory / 'sealed_runs.log'}.")
    print(f"Report written to {report}.")
    if not args.sealed:
        print("Debugging window only; nothing dated after September 30, 2021 was read.")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--dir", default=str(DEFAULT_DIR),
                   help="the folder with signals.csv and monthly.csv; the report goes there too")
    p.add_argument("--sealed", action="store_true",
                   help="open the sealed window (once, when the debugging window is clean)")
    p.add_argument("--random", type=int, default=RANDOM_PORTFOLIOS, help=argparse.SUPPRESS)
    return p.parse_args(argv)


if __name__ == "__main__":
    sys.exit(run(parse_args()))
