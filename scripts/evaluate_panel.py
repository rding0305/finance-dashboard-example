#!/usr/bin/env python3
"""
Evaluate the factor score on the historical panel: does each figure predict, do your weights beat
simpler ones, how do sell rules compare, and does an Elastic Net agree. A standalone offline tool:
it reads what scripts/build_historical_panel.py wrote and touches nothing else.

Usage (PowerShell, from the repo root, after building the panel):

    python scripts/evaluate_panel.py
    python scripts/evaluate_panel.py --weights 30,25,25,20 --rank-within list --buy-percent 12 `
        --review-percent 50 --review-checks 2
    python scripts/evaluate_panel.py --final     # once, at the very end: opens the held-out quarters

Reads data/historical_panel.csv (quarterly) and data/monthly_scores.csv (month-ends) and writes
data/evaluation/report.md with CSVs of every per-quarter and per-month number behind it, so any
figure in the report can be checked in a spreadsheet. data/ is gitignored.

Set --weights, --rank-within, --buy-percent, --trim-percent, --review-percent and --review-checks
to what your Factor score settings say in the app. Scores are worked out again here by the app's
rules (the panel script's own code, held to the app by shared test cases), so changing them here
tests other settings without rebuilding the panel.

The held-out lock: the last --held-out quarters (default 8, two years) and their month-ends are
left out of everything unless you pass --final, so you can try settings on the earlier years
without tuning to the last two. Run --final once, after you've settled your settings. If you
change settings after looking at it, those quarters stop being a clean test.

What it measures (each explained in the report):
  IC        each quarter, the rank correlation between a signal and the next quarter's return
            (the panel's Target_Fwd_1Q_VolScaled); its average, ICIR (average / standard
            deviation) and t (average / standard error, with one value per quarter), for the
            app's eight figures, pillars and score and for the research report's ten features
  groups    next-quarter return relative to the list's average, for each fifth of the ranking
            and for the app's Buy / Trim labels; top-minus-bottom spread and top-group turnover
  sell rules  month by month, every rule buys a stock when it enters the top --buy-percent and
            differs only in when it sells (Review, today's Trim, leaving the Buy group, never,
            and a tax-aware Review that keeps young gains); held stocks' relative return,
            trades, short-term gains, holding length, and how sold stocks did afterwards
  Elastic Net  on the app's eight figures and on the report's ten features (ranked within each
            quarter), settings chosen by ICIR over blocked folds of whole quarters with a --purge
            gap and the 1-SE rule; out-of-fold and walk-forward (re-tuned each year on the past
            alone) IC against your score's, how often their top lists agree, and their weights
"""
from __future__ import annotations

import argparse
import math
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Literal, TypedDict

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PANEL = ROOT / "data" / "historical_panel.csv"
DEFAULT_MONTHLY = ROOT / "data" / "monthly_scores.csv"
DEFAULT_OUT = ROOT / "data" / "evaluation"

MIN_STOCKS = 10  # a quarter's IC needs at least this many stocks with both numbers
GROUPS = 5  # fifths: with ~150 stocks a tenth is 15 stocks, too few to read
AFTER_SALE_MONTHS = 3
L1_RATIOS = (0.0, 0.05, 0.15, 0.3)  # Ridge-heavy, as the research report recommends
N_ALPHAS = 20
MIN_TRAIN_QUARTERS = 12  # the walk-forward starts once 3 years are behind it
LONG_TERM_MONTHS = 13  # month-ends held before a sale is surely more than a year (long-term)
TAX_OVERRIDE_PERCENT = 25  # the tax-aware rule sells a young gain anyway in this bottom share
STRICT_T = 3.0  # the stricter bar when many signals are tested at once
PILLAR_NAMES = {"value": "Value", "quality": "Quality", "momentum": "Momentum",
                "lowVol": "Low volatility"}
COLUMN_OF = dict(zip(bhp.APP_METRIC_KEYS, bhp.APP_COLUMNS))
# A feature: (panel column, app key or None, higher is better, pillar).
Spec = tuple[str, "str | None", bool, str]
# The eight figures, in the app's pillar order.
FIGURES: list[Spec] = [(COLUMN_OF[key], key, higher, pillar)
                       for pillar, metrics in bhp.PILLARS.items() for key, higher in metrics]
# The research report's ten features (the panel's own), each named so higher is more of what its
# name says; Neg_E_Flag (1 for a loss) is expected to come out negative.
RESEARCH_PILLAR = {"FCF_EV": "value", "EP_Pos": "value", "Neg_E_Flag": "value", "BM": "value",
                   "CBOP": "quality", "Neg_Accruals": "quality", "Neg_AssetGrowth": "quality",
                   "Mom_12_1_Vol": "momentum", "Neg_Vol252": "lowVol", "Neg_MaxDD12m": "lowVol"}
RESEARCH: list[Spec] = [(f, None, True, RESEARCH_PILLAR[f]) for f in bhp.FEATURES]
REL = "Relative return"


class PanelError(Exception):
    """A panel file that can't be evaluated (missing, wrong columns, too short)."""


class ICSummary(TypedDict):
    quarters: int
    mean: float
    sd: float
    icir: float
    t: float
    positive: float
    needed: float  # the smallest average that would reach t = 2 with this spread and count


class Comparison(TypedDict):
    periods: int
    mean_diff: float
    t: float
    first_better: float


class Trade(TypedDict):
    rule: str
    ticker: str
    bought: str
    sold: str
    months_held: int
    ranks: str
    gain: float  # the stock's total return from purchase to sale
    short_term: bool  # sold at a gain within LONG_TERM_MONTHS month-ends
    after_sale: float  # average relative return a month over the months after the sale


class RuleSummary(TypedDict):
    months: int
    holdings: float
    mean: float
    t: float
    vs_review: Comparison | None
    trades_per_year: float
    sales: int
    short_term_sales: int
    months_held: float
    after_sale: float
    after_sale_positive: float


# --------------------------------------------------------------------------------------------
# Reading the files


def load_panel(path: Path) -> pd.DataFrame:
    """The quarterly panel, with Ticker and the next quarter's return relative to the quarter's
    average (the target times the volatility it was divided by)."""
    if not path.exists():
        raise PanelError(f"{path} not found. Build it first: python scripts/build_historical_panel.py")
    return prepare_panel(pd.read_csv(path), str(path))


def prepare_panel(df: pd.DataFrame, name: str = "the panel") -> pd.DataFrame:
    need = ["Row", "Period", "Sector", "Neg_Vol252", bhp.TARGET, *bhp.APP_COLUMNS]
    missing = [c for c in need if c not in df.columns]
    if missing:
        raise PanelError(f"{name} lacks {', '.join(missing)}: rebuild it with the current "
                         "scripts/build_historical_panel.py")
    df = df.copy()
    df["Ticker"] = df["Row"].astype(str).str.rsplit("_", n=1).str[0]
    vol = (-df["Neg_Vol252"]).clip(lower=bhp.VOL_FLOOR)
    df[REL] = df[bhp.TARGET] * vol
    return df.sort_values(["Period", "Ticker"], kind="stable").reset_index(drop=True)


def load_monthly(path: Path) -> pd.DataFrame | None:
    """The month-end scores, with each month's return relative to that month's average; None
    when the file isn't there (an older panel build)."""
    if not path.exists():
        return None
    return prepare_monthly(pd.read_csv(path), str(path))


def prepare_monthly(df: pd.DataFrame, name: str = "the month-end scores") -> pd.DataFrame:
    missing = [c for c in bhp.MONTHLY_COLUMNS if c not in df.columns]
    if missing:
        raise PanelError(f"{name} lacks {', '.join(missing)}: rebuild it with the current "
                         "scripts/build_historical_panel.py")
    df = df.copy()
    df[REL] = df[bhp.MONTHLY_TARGET] - df.groupby("Month")[bhp.MONTHLY_TARGET].transform("mean")
    return df.sort_values(["Month", "Ticker"], kind="stable").reset_index(drop=True)


def benchmark_returns(cache_dir: Path, ticker: str, months: list[str]) -> pd.Series | None:
    """An index fund's return from each month-end to the next, from its cached prices
    (scripts/build_historical_panel.py fetches them). None when they aren't there."""
    if not ticker:
        return None
    raw = bhp.Cache(cache_dir).read("tiingo", f"{ticker.upper()}.json")
    if not raw or isinstance(raw, dict):
        return None
    prices = bhp.Prices.from_tiingo(raw)
    out = {}
    for label in months:
        y, m = int(label[:4]), int(label[5:])
        i = prices.index_on_or_before(bhp.month_end(y, m))
        ny, nm = (y + (m == 12), m % 12 + 1)
        j = prices.index_on_or_before(bhp.month_end(ny, nm))
        if i is not None and j is not None and j > i:
            out[label] = float(prices.adj[j] / prices.adj[i] - 1)
    return pd.Series(out, dtype=float) if out else None


def split_periods(periods: list[str], held_out: int, folds: int) -> tuple[list[str], list[str]]:
    """The development quarters and the held-out last `held_out`."""
    if len(periods) < held_out + max(2 * folds, 8):
        raise PanelError(f"the panel has {len(periods)} quarters; evaluating needs at least "
                         f"{held_out + max(2 * folds, 8)} ({held_out} held out)")
    return periods[:-held_out], periods[-held_out:]


def quarter_end_month(period: str) -> str:
    """'2024-Q1' -> '2024-03': the month-end the quarter's row stands at."""
    year, q = period.split("-Q")
    return f"{year}-{int(q) * 3:02d}"


# --------------------------------------------------------------------------------------------
# Scores, by the app's rules


def figures_bps(df: pd.DataFrame) -> list[dict[str, int | None]]:
    """Each row's eight figures back in the app's units (hundredths of a percent)."""
    cols = {key: df[col].to_numpy(dtype=float) for col, key, _, _ in FIGURES}
    out = []
    for i in range(len(df)):
        f: dict[str, int | None] = {}
        for key, values in cols.items():
            v = values[i]
            f[key] = None if math.isnan(v) else bhp.js_round(
                v * (10_000 if key == "bookToMarket" else 100))
        out.append(f)
    return out


def score_frame(
    df: pd.DataFrame,
    weights: dict[str, float],
    rank_within: str,
    by: str = "Period",
    figures: list[dict[str, int | None]] | None = None,
) -> pd.DataFrame:
    """Factor score, rank and the count scored in each period, aligned to df's rows."""
    figures = figures if figures is not None else figures_bps(df)
    score = np.full(len(df), np.nan)
    rank = np.full(len(df), np.nan)
    scored = np.full(len(df), np.nan)
    tickers = df["Ticker"].to_numpy()
    sectors = [None if not isinstance(s, str) else s for s in df["Sector"]]
    for _, idx in df.groupby(by, sort=False).indices.items():
        result = bhp.app_scores([(tickers[i], figures[i], sectors[i]) for i in idx],
                                weights, rank_within)
        n = sum(1 for i in idx if result[tickers[i]][1] is not None)
        for i in idx:
            s, r = result[tickers[i]]
            score[i] = np.nan if s is None else s
            rank[i] = np.nan if r is None else r
            scored[i] = n
    return pd.DataFrame({"score": score, "rank": rank, "scored": scored}, index=df.index)


def top_count(n: float, percent: float) -> int:
    """How many stocks a top or bottom label covers, as the app counts: ceil(n x percent / 100)."""
    return math.ceil(n * percent / 100)


def in_top(rank: float, n: float, percent: float) -> bool:
    return rank <= top_count(n, percent)


def in_bottom(rank: float, n: float, percent: float) -> bool:
    return rank > n - top_count(n, percent)


# --------------------------------------------------------------------------------------------
# Information coefficients


def spearman(x: np.ndarray, y: np.ndarray) -> float | None:
    """Rank correlation over the pairs with both numbers (ties share their average rank); None
    under MIN_STOCKS pairs or when either side doesn't vary."""
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    mask = ~(np.isnan(x) | np.isnan(y))
    if mask.sum() < MIN_STOCKS:
        return None
    rx = pd.Series(x[mask]).rank().to_numpy()
    ry = pd.Series(y[mask]).rank().to_numpy()
    if rx.std() == 0 or ry.std() == 0:
        return None
    return float(np.corrcoef(rx, ry)[0, 1])


def ic_by_period(periods: pd.Series, signal: pd.Series, target: pd.Series) -> pd.Series:
    """Each period's IC (periods without enough stocks left out), in period order."""
    out = {}
    for p, idx in periods.groupby(periods, sort=True).indices.items():
        ic = spearman(signal.to_numpy()[idx], target.to_numpy()[idx])
        if ic is not None:
            out[p] = ic
    return pd.Series(out, dtype=float)


def summarize(series: pd.Series) -> ICSummary:
    """Average, spread, ICIR, t (one value per period) and the share above 0."""
    v = series.dropna().to_numpy(dtype=float)
    n = len(v)
    mean = float(v.mean()) if n else math.nan
    sd = float(v.std(ddof=1)) if n > 1 else math.nan
    ok = n > 1 and sd > 0
    return {
        "quarters": n,
        "mean": mean,
        "sd": sd,
        "icir": mean / sd if ok else math.nan,
        "t": mean / (sd / math.sqrt(n)) if ok else math.nan,
        "positive": float((v > 0).mean()) if n else math.nan,
        "needed": 2 * sd / math.sqrt(n) if ok else math.nan,
    }


def compare(a: pd.Series, b: pd.Series) -> Comparison:
    """a against b over the periods both have: the average difference and its t."""
    both = pd.concat([a, b], axis=1, join="inner").dropna()
    d = (both.iloc[:, 0] - both.iloc[:, 1]).to_numpy(dtype=float)
    n = len(d)
    sd = float(d.std(ddof=1)) if n > 1 else math.nan
    return {
        "periods": n,
        "mean_diff": float(d.mean()) if n else math.nan,
        "t": float(d.mean() / (sd / math.sqrt(n))) if n > 1 and sd > 0 else math.nan,
        "first_better": float((d > 0).mean()) if n else math.nan,
    }


def oriented(df: pd.DataFrame, column: str, key: str | None, higher: bool) -> pd.Series:
    """A figure turned so higher is what the app counts as better, with asset growth below -25%
    left out as the app leaves it unranked."""
    s = df[column].astype(float)
    if key == "assetGrowth":
        s = s.where(~(s < bhp.ASSET_DROP_BPS / 100))
    return s if higher else -s


# --------------------------------------------------------------------------------------------
# Groups and labels


def group_table(df: pd.DataFrame, scores: pd.DataFrame, groups: int = GROUPS) -> pd.DataFrame:
    """Per period: each group's average relative return (group 1 = top of the ranking), top
    minus bottom, and the share of the top group that wasn't in it the period before."""
    all_periods = sorted(df["Period"].unique())
    prev_of = {p: all_periods[i - 1] for i, p in enumerate(all_periods) if i}
    top_sets: dict[str, set[str]] = {}
    rows = []
    for p, idx in df.groupby("Period", sort=True).indices.items():
        part = pd.DataFrame({"t": df["Ticker"].to_numpy()[idx],
                             "score": scores["score"].to_numpy()[idx],
                             "rel": df[REL].to_numpy()[idx]}).dropna(subset=["score"])
        n = len(part)
        if n < groups:
            continue
        part = part.sort_values(["score", "t"], ascending=[False, True], kind="stable")
        part["g"] = np.arange(n) * groups // n + 1
        means = part.groupby("g")["rel"].mean()
        top = set(part.loc[part["g"] == 1, "t"])
        top_sets[p] = top
        prev = top_sets.get(prev_of.get(p, ""))
        row: dict[str, float | str] = {"Period": p}
        for g in range(1, groups + 1):
            row[f"Group {g}"] = float(means.get(g, math.nan))
        row["Top minus bottom"] = row["Group 1"] - row[f"Group {groups}"]  # type: ignore[operator]
        row["Top group turnover"] = (1 - len(top & prev) / len(top)) if prev else math.nan
        rows.append(row)
    return pd.DataFrame(rows)


def label_table(df: pd.DataFrame, scores: pd.DataFrame, buy: float, trim: float) -> pd.DataFrame:
    """Per period: average relative return of the app's Buy (top buy%), Trim (bottom trim%) and
    the stocks in between."""
    rows = []
    for p, idx in df.groupby("Period", sort=True).indices.items():
        rank = scores["rank"].to_numpy()[idx]
        n = scores["scored"].to_numpy()[idx]
        rel = df[REL].to_numpy()[idx]
        ok = ~np.isnan(rank)
        if ok.sum() < MIN_STOCKS:
            continue
        b = np.array([in_top(r, k, buy) if o else False for r, k, o in zip(rank, n, ok)])
        t = np.array([in_bottom(r, k, trim) if o else False for r, k, o in zip(rank, n, ok)])
        mid = ok & ~b & ~t
        mean = lambda m: float(np.nanmean(rel[m])) if m.any() else math.nan  # noqa: E731
        rows.append({"Period": p, "Buy": mean(b), "Middle": mean(mid), "Trim": mean(t)})
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------------------------
# Sell rules


@dataclass(frozen=True)
class Rule:
    name: str
    kind: Literal["review", "review-tax", "leave-top", "never"]
    percent: float = 50
    checks: int = 2


@dataclass
class Simulation:
    rule: Rule
    months: pd.DataFrame  # Month, Holdings, Buys, Sells, Return
    trades: list[Trade] = field(default_factory=list)


def default_rules(review_percent: float, checks: int) -> list[Rule]:
    review = (f"bottom {review_percent:g}% at {checks} month-end{'s' if checks > 1 else ''} "
              "in a row")
    return [
        Rule(f"Review: {review}", "review", review_percent, checks),
        Rule(f"Sell at the first month-end in the bottom {review_percent:g}% (today's Trim)",
             "review", review_percent, 1),
        Rule("Sell as soon as it leaves the Buy group", "leave-top"),
        Rule("Never sell", "never"),
        Rule(f"Tax-aware Review: a gain held under a year waits unless it's in the bottom "
             f"{TAX_OVERRIDE_PERCENT}%", "review-tax", review_percent, checks),
    ]


def simulate(monthly: pd.DataFrame, scores: pd.DataFrame, rule: Rule, buy: float,
             boundary: str | None = None) -> Simulation:
    """Month by month: sell what the rule says, then buy every stock newly in the top buy%. A
    held stock missing a score (or a row) that month keeps its place and breaks any run, as the
    app's Review rule does; the month's return is the held stocks' average relative return to
    the next month-end.

    The tax-aware rule is Review, except that when Review fires on a stock held at a gain for
    fewer than LONG_TERM_MONTHS month-ends it keeps the stock, unless it's in the bottom
    TAX_OVERRIDE_PERCENT; and a stock it sold at a loss can't be bought back at the next
    month-end (the 30-day wash-sale window).

    `boundary` is the first held-out month: a sale before it is followed up only on months
    before it, so the development results don't change when the held-out months are opened."""
    months = sorted(monthly["Month"].unique())
    pos_of = {m: i for i, m in enumerate(months)}
    info: dict[str, dict[str, tuple[float, float, float, float]]] = {}
    for t, m, rank, n, rel, fwd in zip(monthly["Ticker"], monthly["Month"],
                                       scores["rank"].to_numpy(), scores["scored"].to_numpy(),
                                       monthly[REL].to_numpy(),
                                       monthly[bhp.MONTHLY_TARGET].to_numpy()):
        info.setdefault(m, {})[t] = (float(rank), float(n), float(rel), float(fwd))
    held: dict[str, dict] = {}
    locked_until: dict[str, int] = {}  # wash-sale: no buying back through this month index
    trades: list[Trade] = []
    rows = []
    missing = (math.nan, math.nan, math.nan, math.nan)
    for m in months:
        now = info.get(m, {})
        buys = sells = 0
        for t in list(held):
            pos = held[t]
            rank, n, _, _ = now.get(t, missing)
            held_for = pos_of[m] - pos_of[pos["bought"]]
            gain = pos["value"] - 1
            sell = False
            if math.isnan(rank):
                pos["run"] = []
            elif rule.kind in ("review", "review-tax"):
                pos["run"] = (pos["run"] + [(m, rank, n)]) if in_bottom(rank, n, rule.percent) else []
                sell = len(pos["run"]) >= rule.checks
                if (sell and rule.kind == "review-tax" and gain > 0
                        and held_for < LONG_TERM_MONTHS
                        and not in_bottom(rank, n, TAX_OVERRIDE_PERCENT)):
                    sell = False
            elif rule.kind == "leave-top":
                pos["run"] = [(m, rank, n)]
                sell = not in_top(rank, n, buy)
            if sell:
                later = [months[k] for k in range(pos_of[m], min(pos_of[m] + AFTER_SALE_MONTHS,
                                                                 len(months)))]
                if boundary is not None and m < boundary:
                    later = [x for x in later if x < boundary]
                after = [info[x][t][2] for x in later if t in info.get(x, {})]
                after = [a for a in after if not math.isnan(a)]
                trades.append({
                    "rule": rule.name, "ticker": t, "bought": pos["bought"], "sold": m,
                    "months_held": held_for,
                    "ranks": ", ".join(f"{x} #{int(r)} of {int(k)}" for x, r, k in
                                       pos["run"][-max(rule.checks, 1):]),
                    "gain": gain,
                    "short_term": gain > 0 and held_for < LONG_TERM_MONTHS,
                    "after_sale": float(np.mean(after)) if after else math.nan,
                })
                if rule.kind == "review-tax" and gain < 0:
                    locked_until[t] = pos_of[m] + 1
                del held[t]
                sells += 1
        for t, (rank, n, _, _) in now.items():
            if (t not in held and not math.isnan(rank) and in_top(rank, n, buy)
                    and locked_until.get(t, -1) < pos_of[m]):
                held[t] = {"bought": m, "run": [], "value": 1.0}
                buys += 1
        # Each held stock's value runs on to the next month-end (unknown without a row: flat).
        for t in held:
            fwd = now.get(t, missing)[3]
            if not math.isnan(fwd):
                held[t]["value"] *= 1 + fwd
        rets = [now[t][2] for t in held if t in now and not math.isnan(now[t][2])]
        rows.append({"Month": m, "Holdings": len(held), "Buys": buys, "Sells": sells,
                     "Return": float(np.mean(rets)) if rets else math.nan})
    return Simulation(rule, pd.DataFrame(rows), trades)


def rule_summary(sim: Simulation, window: Callable[[str], bool],
                 review: Simulation | None) -> RuleSummary:
    """A rule's months inside the window: held stocks' return, trades and sales."""
    m = sim.months[sim.months["Month"].map(window)]
    ret = m.set_index("Month")["Return"]
    s = summarize(ret)
    sold = [x for x in sim.trades if window(x["sold"])]
    after = np.array([x["after_sale"] for x in sold if not math.isnan(x["after_sale"])])
    vs = None
    if review is not None and review is not sim:
        r = review.months[review.months["Month"].map(window)].set_index("Month")["Return"]
        vs = compare(ret, r)
    years = len(m) / 12
    return {
        "months": len(m),
        "holdings": float(m["Holdings"].mean()) if len(m) else math.nan,
        "mean": s["mean"],
        "t": s["t"],
        "vs_review": vs,
        "trades_per_year": float((m["Buys"].sum() + m["Sells"].sum()) / years) if years else math.nan,
        "sales": len(sold),
        "short_term_sales": sum(1 for x in sold if x["short_term"]),
        "months_held": float(np.mean([x["months_held"] for x in sold])) if sold else math.nan,
        "after_sale": float(after.mean()) if len(after) else math.nan,
        "after_sale_positive": float((after > 0).mean()) if len(after) else math.nan,
    }


def round_trip_summary(sim: Simulation, benches: dict[str, dict[str, float]],
                       window: Callable[[str], bool]) -> dict[str, Any] | None:
    """A rule's completed round trips sold inside the window, in the terms a holder would use:
    how many ended in profit, by how much, and what each benchmark did over each trip's own
    months. `benches` maps a name to its return from each month-end to the next."""
    sold = [t for t in sim.trades if window(t["sold"])]
    if not sold:
        return None

    def over(series: dict[str, float], bought: str, until: str) -> float:
        growth = 1.0
        for m in sorted(k for k in series if bought <= k < until):
            growth *= 1 + series[m]
        return growth - 1

    gains = np.array([t["gain"] for t in sold], dtype=float)
    out: dict[str, Any] = {
        "trips": len(sold),
        "profitable": float((gains > 0).mean()),
        "median": float(np.median(gains)),
        "mean": float(gains.mean()),
        "months": float(np.median([t["months_held"] for t in sold])),
        "lost20": int((gains < -0.2).sum()),
        "worst": float(gains.min()),
        "benches": {},
    }
    for name, series in benches.items():
        # Only trips whose every month the benchmark has a return for.
        known = [all(m in series for m in sim.months["Month"] if t["bought"] <= m < t["sold"])
                 for t in sold]
        b = np.array([over(series, t["bought"], t["sold"]) for t in sold])
        ok = np.array(known)
        if not ok.any():
            continue
        out["benches"][name] = {
            "trips": int(ok.sum()),
            "profitable": float((b[ok] > 0).mean()),
            "median": float(np.median(b[ok])),
            "beat": float((gains[ok] > b[ok]).mean()),
        }
    return out


# --------------------------------------------------------------------------------------------
# Elastic Net


def rank_matrix(df: pd.DataFrame, specs: list[Spec] = FIGURES, by: str = "Period") -> np.ndarray:
    """Features, oriented, ranked within each period onto -1 (worst) .. 1 (best); a blank is 0,
    the middle (as the Explorer's rank normalize with blanks set to 0)."""
    X = np.zeros((len(df), len(specs)))
    for j, (col, key, higher, _) in enumerate(specs):
        s = oriented(df, col, key, higher)
        pct = s.groupby(df[by]).rank(pct=False)
        n = s.groupby(df[by]).transform("count")
        scaled = np.where(n > 1, 2 * (pct - 1) / (n - 1).where(n > 1, 1) - 1, 0.0)
        X[:, j] = np.nan_to_num(scaled, nan=0.0)
    return X


@dataclass
class Prepared:
    """A training set standardized once, so many settings can be solved cheaply."""
    mean: np.ndarray
    sd: np.ndarray
    keep: np.ndarray
    gram: np.ndarray
    cov: np.ndarray
    y_mean: float


def prepare(X: np.ndarray, y: np.ndarray) -> Prepared:
    """Rows without a target (a stock with under a year of prices has no volatility to scale
    its return by) are left out: one blank would otherwise turn every weight into a blank."""
    has_target = np.isfinite(y)
    X, y = X[has_target], y[has_target]
    if len(y) == 0:
        p = X.shape[1]
        return Prepared(np.zeros(p), np.ones(p), np.zeros(p, dtype=bool), np.zeros((p, p)),
                        np.zeros(p), 0.0)
    mean = X.mean(axis=0)
    sd = X.std(axis=0)
    keep = sd > 1e-12
    Z = np.where(keep, (X - mean) / np.where(keep, sd, 1.0), 0.0)
    yc = y - y.mean()
    n = len(y)
    return Prepared(mean, np.where(keep, sd, 1.0), keep, Z.T @ Z / n, Z.T @ yc / n, float(y.mean()))


def solve(prep: Prepared, alpha: float, l1: float, start: np.ndarray | None = None,
          tol: float = 1e-10, max_sweeps: int = 10_000) -> np.ndarray:
    """Coordinate descent for (1/2n)|y - Zb|^2 + alpha (l1 |b|_1 + (1 - l1)/2 |b|^2), on the
    standardized features: weights per standard deviation of each ranked feature."""
    p = len(prep.cov)
    b = np.zeros(p) if start is None else start.copy()
    for _ in range(max_sweeps):
        biggest = 0.0
        for j in range(p):
            if not prep.keep[j]:
                b[j] = 0.0
                continue
            g = prep.cov[j] - prep.gram[j] @ b + prep.gram[j, j] * b[j]
            new = np.sign(g) * max(abs(g) - alpha * l1, 0.0) / (prep.gram[j, j] + alpha * (1 - l1))
            biggest = max(biggest, abs(new - b[j]))
            b[j] = new
        if biggest < tol:
            break
    return b


def predict(prep: Prepared, coef: np.ndarray, X: np.ndarray) -> np.ndarray:
    Z = np.where(prep.keep, (X - prep.mean) / prep.sd, 0.0)
    return prep.y_mean + Z @ coef


def alpha_grid(prep: Prepared, l1: float) -> np.ndarray:
    """From the smallest alpha that zeroes every weight (an L1 ratio of at least 0.05 assumed,
    so ridge gets a finite start) down a thousandfold."""
    top = float(np.max(np.abs(prep.cov))) / max(l1, 0.05) if len(prep.cov) else 1.0
    return top * np.logspace(0, -3, N_ALPHAS) if top > 0 else np.array([1.0])


def blocked_folds(periods: list[str], k: int, purge: int) -> list[tuple[list[str], list[str]]]:
    """k contiguous blocks of whole periods; each trains on the rest less `purge` periods on
    each side of its test block."""
    blocks = np.array_split(np.arange(len(periods)), k)
    folds = []
    for block in blocks:
        lo, hi = int(block[0]), int(block[-1])
        train = [p for i, p in enumerate(periods) if i < lo - purge or i > hi + purge]
        folds.append((train, [periods[i] for i in block]))
    return folds


def icir_se(icir: float, n: int) -> float:
    """The standard error of an ICIR from n periods (as for a Sharpe ratio: sqrt((1 + x^2/2)/n))."""
    return math.sqrt((1 + icir * icir / 2) / n) if n > 0 and not math.isnan(icir) else math.nan


@dataclass
class Tuning:
    l1: float
    alpha: float
    icir: float
    mean_ic: float
    best: tuple[float, float]  # the best ICIR's L1 ratio and alpha, before the 1-SE rule
    oof: pd.Series  # out-of-fold predictions, aligned to the rows tuned on
    grid: pd.DataFrame  # L1 ratio, Alpha, Mean IC, ICIR, Quarters


def tune(df: pd.DataFrame, X: np.ndarray, folds: int, purge: int) -> Tuning:
    """Each L1 ratio and alpha scored by the ICIR of its out-of-fold predictions' per-period ICs
    (mean over spread). The best ICIR wins (ties to the larger alpha); then the 1-SE rule takes
    the largest alpha at that L1 ratio whose ICIR is within one standard error of the best."""
    periods = sorted(df["Period"].unique())
    y = df[bhp.TARGET].to_numpy(dtype=float)
    plan = []
    for train, test in blocked_folds(periods, folds, purge):
        tr = df["Period"].isin(train).to_numpy()
        te = df["Period"].isin(test).to_numpy()
        plan.append((prepare(X[tr], y[tr]), te))
    full = prepare(X, y)
    oof_by: dict[tuple[float, float], np.ndarray] = {}
    rows = []
    for l1 in L1_RATIOS:
        starts: list[np.ndarray | None] = [None] * len(plan)
        for alpha in alpha_grid(full, l1):
            pred = np.full(len(df), np.nan)
            for f, (prep, te) in enumerate(plan):
                coef = solve(prep, float(alpha), l1, starts[f])
                starts[f] = coef
                pred[te] = predict(prep, coef, X[te])
            oof_by[(l1, float(alpha))] = pred
            sm = summarize(ic_by_period(df["Period"], pd.Series(pred, index=df.index),
                                        df[bhp.TARGET]))
            rows.append({"L1 ratio": l1, "Alpha": float(alpha), "Mean IC": sm["mean"],
                         "ICIR": sm["icir"], "Quarters": sm["quarters"]})
    grid = pd.DataFrame(rows)
    ranked = grid.assign(_s=grid["ICIR"].fillna(-math.inf)).sort_values(
        ["_s", "Alpha"], ascending=[False, False], kind="stable")
    best = ranked.iloc[0]
    floor = best["ICIR"] - icir_se(float(best["ICIR"]), int(best["Quarters"]))
    near = grid[(grid["L1 ratio"] == best["L1 ratio"]) & (grid["ICIR"] >= floor)]
    chosen = best
    for _, row in near.sort_values("Alpha", ascending=False).iterrows():
        # Not an alpha so large that the fit on every row has no weights left (its folds can
        # still have some, which is how it scored).
        if np.any(solve(full, float(row["Alpha"]), float(row["L1 ratio"])) != 0):
            chosen = row
            break
    key = (float(chosen["L1 ratio"]), float(chosen["Alpha"]))
    return Tuning(key[0], key[1], float(chosen["ICIR"]), float(chosen["Mean IC"]),
                  (float(best["L1 ratio"]), float(best["Alpha"])),
                  pd.Series(oof_by[key], index=df.index), grid)


def walk_forward(df: pd.DataFrame, X: np.ndarray, folds: int,
                 purge: int) -> tuple[pd.Series, pd.DataFrame]:
    """Year by year, as it would have run then: tune on every quarter before the year (less the
    purge gap), fit, and predict that year's quarters. Starts once MIN_TRAIN_QUARTERS are
    behind it. Returns the predictions (blank before the start) and each year's settings."""
    periods = sorted(df["Period"].unique())
    y = df[bhp.TARGET].to_numpy(dtype=float)
    pred = np.full(len(df), np.nan)
    years = []
    for year in sorted({p[:4] for p in periods}):
        test = [p for p in periods if p.startswith(year)]
        train = periods[: max(0, periods.index(test[0]) - purge)]
        if len(train) < MIN_TRAIN_QUARTERS:
            continue
        tr = df["Period"].isin(train).to_numpy()
        te = df["Period"].isin(test).to_numpy()
        tuning = tune(df[tr], X[tr], folds, purge)
        prep = prepare(X[tr], y[tr])
        pred[te] = predict(prep, solve(prep, tuning.alpha, tuning.l1), X[te])
        years.append({"Year": year, "Trained through": train[-1], "L1 ratio": tuning.l1,
                      "Alpha": tuning.alpha, "Inner ICIR": tuning.icir})
    return pd.Series(pred, index=df.index), pd.DataFrame(
        years, columns=["Year", "Trained through", "L1 ratio", "Alpha", "Inner ICIR"])


# --------------------------------------------------------------------------------------------
# The evaluation


@dataclass
class Settings:
    weights: dict[str, float]
    rank_within: str
    buy: float
    trim: float
    review_percent: float
    review_checks: int
    held_out: int
    folds: int
    purge: int
    final: bool
    largest: int = 100  # how many stocks, by market value at each quarter, make the narrower list


class ModelCheck(TypedDict):
    ic: ICSummary
    vs_yours: Comparison
    correlation: float  # average rank correlation with your score
    overlap: float  # share of your Buy group in its top buy%
    walk: ICSummary
    walk_vs_yours: Comparison


@dataclass
class Model:
    """An Elastic Net on one feature set, and what it learned on the development quarters."""
    name: str
    short: str
    specs: list[Spec]
    tuning: Tuning | None = None
    weights: list[tuple[str, str, float]] = field(default_factory=list)  # feature, pillar, weight
    years: pd.DataFrame = field(default_factory=pd.DataFrame)  # walk-forward settings by year


@dataclass
class Window:
    """One stretch of quarters (and their month-ends) and everything measured on it."""
    name: str
    periods: list[str]
    ic: pd.DataFrame = field(default_factory=pd.DataFrame)  # Period x signal
    summaries: dict[str, ICSummary] = field(default_factory=dict)
    vs_yours: dict[str, Comparison] = field(default_factory=dict)
    groups: pd.DataFrame = field(default_factory=pd.DataFrame)
    labels: pd.DataFrame = field(default_factory=pd.DataFrame)
    rules: dict[str, RuleSummary] = field(default_factory=dict)
    round_trips: dict[str, dict[str, Any]] = field(default_factory=dict)  # by rule name
    models: dict[str, ModelCheck] = field(default_factory=dict)
    largest: "Window | None" = None  # the same ICs, groups and labels among the largest then


@dataclass
class Results:
    settings: Settings
    panel_rows: int
    stocks_per_quarter: tuple[int, int, int]
    score_check: tuple[int, int]  # rows matching the panel's own Factor score, rows compared
    monthly_check: tuple[int, int] | None
    monthly_months: int
    dev: Window
    held: Window | None
    signals: list[str]  # the app's figures, pillars, your score, equal weights
    research: list[str]  # the report's ten features
    yours: str
    alternatives: list[str]  # what your weights are compared with
    sims: list[Simulation]
    held_start_month: str
    models: list[Model]
    notes: list[str]
    no_target: int = 0  # stock-quarters without a next-quarter return scaled by volatility
    # The narrower list: its stocks a quarter (fewest, typical, most) and the stock-quarters
    # without a market value, which can't be placed on it. None with an older panel.
    largest_stocks: tuple[int, int, int] | None = None
    no_size: int = 0


def weights_label(w: dict[str, float]) -> str:
    return "/".join(f"{w[p]:g}" for p in bhp.PILLARS)


def signal_columns(df: pd.DataFrame, s: Settings) -> tuple[pd.DataFrame, list[str], str, list[str]]:
    """Every signal to test, by row: the eight figures, each pillar, your score, equal weights.
    Returns them, their names, your score's name and the alternatives to your weights."""
    figures = figures_bps(df)
    out: dict[str, pd.Series] = {}
    for col, key, higher, _ in FIGURES:
        out[col + ("" if higher else " (lower is better)")] = oriented(df, col, key, higher)
    alternatives = []
    for pillar, name in PILLAR_NAMES.items():
        alone = {p: (100.0 if p == pillar else 0.0) for p in bhp.PILLARS}
        out[f"{name} pillar"] = score_frame(df, alone, s.rank_within, figures=figures)["score"]
        alternatives.append(f"{name} pillar")
    yours = f"Your factor score ({weights_label(s.weights)})"
    out[yours] = score_frame(df, s.weights, s.rank_within, figures=figures)["score"]
    equal = "Equal weights (25/25/25/25)"
    out[equal] = score_frame(df, {p: 25.0 for p in bhp.PILLARS}, s.rank_within,
                             figures=figures)["score"]
    alternatives.append(equal)
    return pd.DataFrame(out, index=df.index), list(out), yours, alternatives


def largest_then(panel: pd.DataFrame, count: int) -> pd.Series:
    """True for each quarter's `count` stocks with the highest market value at that quarter's
    end. A stock without one (no filed share count) is never among them."""
    rank = panel.groupby("Period")[bhp.SIZE_COLUMN].rank(ascending=False, method="first")
    return rank <= count


def measure(window: Window, df: pd.DataFrame, signals: pd.DataFrame, res: Results,
            scores: pd.DataFrame, s: Settings) -> None:
    """ICs (the app's signals and the report's features), weight comparisons, groups and labels
    over the window's quarters."""
    part = df[df["Period"].isin(window.periods)]
    ics = {n: ic_by_period(part["Period"], signals.loc[part.index, n], part[bhp.TARGET])
           for n in res.signals}
    for col in res.research:
        ics[col] = ic_by_period(part["Period"], part[col].astype(float), part[bhp.TARGET])
    window.ic = pd.DataFrame(ics)
    window.summaries = {n: summarize(v) for n, v in ics.items()}
    for n in res.alternatives:
        window.vs_yours[n] = compare(ics[res.yours], ics[n])
    window.groups = group_table(part, scores.loc[part.index])
    window.labels = label_table(part, scores.loc[part.index], s.buy, s.trim)


def check_model(window: Window, h: pd.DataFrame, pred: pd.Series, walk: pd.Series,
                scores: pd.DataFrame, res: Results, s: Settings, label: str, short: str) -> None:
    """A model's predictions and walk-forward predictions on a window's rows, against your score."""
    ic = ic_by_period(h["Period"], pred, h[bhp.TARGET])
    wf = ic_by_period(h["Period"], walk, h[bhp.TARGET])
    yours = window.ic[res.yours]
    agree = agreement(h, pred, scores.loc[h.index], s.buy)
    window.ic[f"{short} ({label})"] = ic
    window.ic[f"{short} (walk-forward)"] = wf
    window.models[short] = {
        "ic": summarize(ic), "vs_yours": compare(ic, yours),
        "correlation": agree["correlation"], "overlap": agree["overlap"],
        "walk": summarize(wf), "walk_vs_yours": compare(wf, yours),
    }


def model_section(df: pd.DataFrame, scores: pd.DataFrame, res: Results, s: Settings,
                  model: Model) -> None:
    X = rank_matrix(df, model.specs)
    dev = df["Period"].isin(res.dev.periods).to_numpy()
    d = df[dev]
    model.tuning = tuning = tune(d, X[dev], s.folds, s.purge)
    prep = prepare(X[dev], d[bhp.TARGET].to_numpy(dtype=float))
    coef = solve(prep, tuning.alpha, tuning.l1)
    model.weights = [(col, PILLAR_NAMES[pillar], float(c))
                     for (col, _, _, pillar), c in zip(model.specs, coef)]
    # Walk-forward over every quarter in hand: causal, so the development quarters' results are
    # the same with or without the held-out ones.
    walk, model.years = walk_forward(df, X, s.folds, s.purge)
    check_model(res.dev, d, tuning.oof, walk[dev], scores, res, s, "out of fold", model.short)
    if res.held is not None:
        # Trained on the development quarters less the purge gap before the held-out ones.
        train_periods = res.dev.periods[: len(res.dev.periods) - s.purge]
        tr = df["Period"].isin(train_periods).to_numpy()
        prep_h = prepare(X[tr], df.loc[tr, bhp.TARGET].to_numpy(dtype=float))
        coef_h = solve(prep_h, tuning.alpha, tuning.l1)
        ho = df["Period"].isin(res.held.periods).to_numpy()
        h = df[ho]
        pred = pd.Series(predict(prep_h, coef_h, X[ho]), index=h.index)
        check_model(res.held, h, pred, walk[ho], scores, res, s, "trained on development",
                    model.short)


def agreement(d: pd.DataFrame, pred: pd.Series, scores: pd.DataFrame, buy: float) -> dict[str, float]:
    """Per period: the rank correlation between the Elastic Net and your score, and the share of
    your Buy group that's also the Elastic Net's top buy% (among stocks with a score)."""
    corr, overlap = [], []
    for _, idx in d.groupby("Period").indices.items():
        sc = scores["score"].to_numpy()[idx]
        pr = pred.to_numpy()[idx]
        ok = ~np.isnan(sc) & ~np.isnan(pr)
        c = spearman(sc[ok], pr[ok])
        if c is None:
            continue
        corr.append(c)
        k = top_count(ok.sum(), buy)
        tick = d["Ticker"].to_numpy()[idx][ok]
        mine = set(tick[np.lexsort((tick, -sc[ok]))[:k]])
        theirs = set(tick[np.lexsort((tick, -pr[ok]))[:k]])
        overlap.append(len(mine & theirs) / k)
    return {"periods": float(len(corr)),
            "correlation": float(np.mean(corr)) if corr else math.nan,
            "overlap": float(np.mean(overlap)) if overlap else math.nan}


def evaluate(panel: pd.DataFrame, monthly: pd.DataFrame | None, s: Settings,
             bench: dict[str, pd.Series] | None = None) -> Results:
    """`bench` is index funds' monthly returns by name, for the round-trip comparison."""
    periods = sorted(panel["Period"].unique())
    dev_p, held_p = split_periods(periods, s.held_out, s.folds)
    held_start = quarter_end_month(held_p[0])
    if not s.final:  # the lock: held-out rows never enter the calculations
        panel = panel[panel["Period"].isin(dev_p)].reset_index(drop=True)
        if monthly is not None:
            monthly = monthly[monthly["Month"] < held_start].reset_index(drop=True)
    notes: list[str] = []
    for col in bhp.FEATURES:  # an older panel without the research columns
        if col not in panel:
            panel[col] = np.nan

    figures = figures_bps(panel)
    scores = score_frame(panel, s.weights, s.rank_within, figures=figures)
    if "Factor score" in panel:
        rounded = scores["score"].map(lambda v: math.nan if math.isnan(v) else bhp.js_round(v * 10) / 10)
        own = panel["Factor score"].astype(float)
        both = ~(rounded.isna() & own.isna())
        match = int(((rounded == own) | (rounded.isna() & own.isna()))[both].sum())
        score_check = (match, int(both.sum()))
    else:
        score_check = (0, 0)
    counts = panel.groupby("Period").size()
    signals, names, yours, alternatives = signal_columns(panel, s)

    res = Results(
        settings=s, panel_rows=len(panel),
        stocks_per_quarter=(int(counts.min()), int(counts.median()), int(counts.max())),
        score_check=score_check, monthly_check=None, monthly_months=0,
        dev=Window("Development", dev_p), held=Window("Held out", held_p) if s.final else None,
        signals=names, research=list(bhp.FEATURES), yours=yours, alternatives=alternatives,
        sims=[], held_start_month=held_start,
        models=[Model("Elastic Net on the app's eight figures", "EN, app's figures", FIGURES),
                Model("Elastic Net on the report's ten features", "EN, report's features",
                      RESEARCH)],
        notes=notes, no_target=int(panel[bhp.TARGET].isna().sum()),
    )
    measure(res.dev, panel, signals, res, scores, s)
    if res.held is not None:
        measure(res.held, panel, signals, res, scores, s)
    for model in res.models:
        model_section(panel, scores, res, s, model)

    if bhp.SIZE_COLUMN in panel and panel[bhp.SIZE_COLUMN].notna().any():
        # The narrower list is scored afresh among its own stocks, as if it were the watchlist.
        sub = panel[largest_then(panel, s.largest)].reset_index(drop=True)
        per_quarter = sub.groupby("Period").size()
        res.largest_stocks = (int(per_quarter.min()), int(per_quarter.median()),
                              int(per_quarter.max()))
        res.no_size = int(panel[bhp.SIZE_COLUMN].isna().sum())
        sub_signals = signal_columns(sub, s)[0]
        sub_scores = score_frame(sub, s.weights, s.rank_within)
        for w in (res.dev, res.held):
            if w is not None:
                w.largest = Window(w.name, w.periods)
                measure(w.largest, sub, sub_signals, res, sub_scores, s)
    else:
        notes.append("This panel has no market values, so the test among the stocks that were "
                     "already the largest was skipped: run scripts/build_historical_panel.py "
                     "again (--offline is enough) to add them.")

    if monthly is None:
        notes.append("No month-end scores (data/monthly_scores.csv), so the sell rules weren't "
                     "tested: run scripts/build_historical_panel.py again (--offline is enough) "
                     "to write them.")
    else:
        m_scores = score_frame(monthly, s.weights, s.rank_within, by="Month")
        rounded = m_scores["score"].map(lambda v: math.nan if math.isnan(v) else bhp.js_round(v * 10) / 10)
        own = monthly["Factor score"].astype(float)
        both = ~(rounded.isna() & own.isna())
        res.monthly_check = (int(((rounded == own) | (rounded.isna() & own.isna()))[both].sum()),
                             int(both.sum()))
        res.monthly_months = int(monthly["Month"].nunique())
        res.sims = [simulate(monthly, m_scores, r, s.buy, held_start)
                    for r in default_rules(s.review_percent, s.review_checks)]
        review = res.sims[0]
        res.dev.rules = {sim.rule.name: rule_summary(sim, lambda m: m < held_start, review)
                         for sim in res.sims}
        if res.held is not None:
            res.held.rules = {sim.rule.name: rule_summary(sim, lambda m: m >= held_start, review)
                              for sim in res.sims}
        # Round trips against holding every stock on the list, and an index fund if there is one.
        benches = {"The list": monthly.groupby("Month")[bhp.MONTHLY_TARGET].mean().to_dict()}
        for name, series in (bench or {}).items():
            benches[name] = {str(k): float(v) for k, v in series.items()}
        windows: list[tuple[Window, Callable[[str], bool]]] = [(res.dev, lambda m: m < held_start)]
        if res.held is not None:
            windows.append((res.held, lambda m: m >= held_start))
        for w, inside in windows:
            for sim in res.sims:
                summary = round_trip_summary(sim, benches, inside)
                if summary is not None:
                    w.round_trips[sim.rule.name] = summary
    return res


# --------------------------------------------------------------------------------------------
# The report


def num(x: float | None, digits: int = 3) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{x:.{digits}f}"


def pct(x: float | None, digits: int = 2) -> str:
    """A return as a percentage (0.0123 -> 1.23%)."""
    return "n/a" if x is None or math.isnan(x) else f"{x * 100:.{digits}f}%"


def share(x: float | None) -> str:
    return "n/a" if x is None or math.isnan(x) else f"{x * 100:.0f}%"


def table(header: list[str], rows: list[list[str]]) -> list[str]:
    return ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|",
            *("| " + " | ".join(r) + " |" for r in rows), ""]


def ic_rows(w: Window, names: list[str]) -> list[list[str]]:
    rows = []
    for n in names:
        sm = w.summaries[n]
        rows.append([n, str(sm["quarters"]), num(sm["mean"]), num(sm["icir"], 2),
                     num(sm["t"], 2), share(sm["positive"]), num(sm["needed"])])
    return rows


def bars_line(w: Window, names: list[str]) -> str:
    """How many are beyond t = 2 and t = 3 in each direction, against what luck alone would
    give. Both directions are counted: a signal that reliably ranks stocks the wrong way round
    is as much a finding as one that ranks them the right way."""
    ts = [w.summaries[n]["t"] for n in names]
    up2 = sum(1 for t in ts if t >= 2)
    down2 = sum(1 for t in ts if t <= -2)
    beyond3 = sum(1 for t in ts if abs(t) >= STRICT_T)
    return (f"{len(names)} tested: {up2} at t = 2 or above and {down2} at t = -2 or below, the "
            f"opposite direction (luck alone puts about 1 in 20 beyond 2 either way, "
            f"{len(names) / 20:.1f} of these). {beyond3} beyond 3 either way, the stricter bar "
            "for testing many things at once (about 1 in 370 by luck).")


IC_HEADER = ["Signal", "Quarters", "Average IC", "ICIR", "t", "Quarters above 0",
             "Needed for t = 2"]


def window_report(w: Window, res: Results, first: bool) -> list[str]:
    s = res.settings
    out: list[str] = []
    n_q = len(w.periods)
    out += [f"## {w.name} quarters: {w.periods[0]} to {w.periods[-1]} ({n_q})", ""]

    out += ["### Does each figure predict next quarter's return?", ""]
    if first:
        out += [
            "Each quarter, the stocks are ranked by the signal and by their next-quarter return "
            "(relative to that quarter's average, divided by each stock's volatility), and the "
            "two rankings are correlated: that's the quarter's IC, from -1 to 1. Figures where "
            "the app counts lower as better are turned around, so a positive IC always means "
            "the app's direction worked.",
            "",
            "- **Average IC**: typical good factors average 0.02 to 0.05. **ICIR** is the average "
            "divided by the quarter-to-quarter spread (how steady it is).",
            "- **t** is the average divided by its standard error, one value per quarter. "
            "Around 2 or more is the usual bar for \"probably not luck\"; with many signals "
            "tested at once, 3 is the safer one.",
            "- **Needed for t = 2** is how high the average would have to be to reach that bar "
            "with this spread and this many quarters.",
            "",
        ]
    out += table(IC_HEADER, ic_rows(w, res.signals))
    out += [bars_line(w, res.signals), ""]

    out += ["### The research report's ten features", ""]
    if first:
        out += ["The panel's own features, from the research report: cash-flow and earnings "
                "yields with a loss flag, cash-based profitability, accruals, asset growth, "
                "momentum divided by volatility, volatility and drawdown. Each is named so higher "
                "is more of what its name says, so a positive IC means the report's direction "
                "worked, except Neg_E_Flag (1 for a loss), expected to be negative. Where one "
                "beats the app's version of the same idea (Mom_12_1_Vol against the plain "
                "12-to-1 return, CBOP against gross profitability), that's evidence for changing "
                "the app's figure.", ""]
    out += table(IC_HEADER, ic_rows(w, res.research))
    out += [bars_line(w, res.research), ""]

    out += ["### Do your weights beat simpler ones?", ""]
    if first:
        out += ["Your score's IC against each alternative's, quarter by quarter. A positive "
                "difference means yours ranked better; t says whether the gap is bigger than "
                "the quarter-to-quarter noise.", ""]
    rows = [[n, str(c["periods"]), num(c["mean_diff"]), num(c["t"], 2), share(c["first_better"])]
            for n, c in w.vs_yours.items()]
    out += table(["Yours against", "Quarters", "Average IC difference", "t",
                  "Quarters yours was higher"], rows)

    out += ["### Returns by group", ""]
    if first:
        out += [f"Each quarter, the stocks with a score are split into {GROUPS} groups by your "
                "score (group 1 is the top), and each group's next-quarter return is compared "
                "with the average of every stock that quarter. Turnover is the share of the top "
                "group that wasn't in it the quarter before.", ""]
    g = w.groups
    if g.empty:
        out += ["No quarter had enough scored stocks.", ""]
    else:
        rows = [[f"Group {k}", pct(float(g[f"Group {k}"].mean()))] for k in range(1, GROUPS + 1)]
        spread = summarize(g.set_index("Period")["Top minus bottom"])
        rows.append(["Top minus bottom", f"{pct(spread['mean'])} (t {num(spread['t'], 2)}, "
                     f"{share(spread['positive'])} of quarters above 0)"])
        rows.append(["Top group turnover", share(float(g["Top group turnover"].mean()))])
        out += table(["", "Average a quarter, relative to the list"], rows)
    lab = w.labels
    if not lab.empty:
        out += [f"The app's labels: Buy is the top {s.buy:g}%, Trim the bottom {s.trim:g}%.", ""]
        bt = summarize(lab.set_index("Period")["Buy"] - lab.set_index("Period")["Trim"])
        out += table(["Label", "Average a quarter, relative to the list"], [
            ["Buy", pct(float(lab["Buy"].mean()))],
            ["In between", pct(float(lab["Middle"].mean()))],
            ["Trim", pct(float(lab["Trim"].mean()))],
            ["Buy minus Trim", f"{pct(bt['mean'])} (t {num(bt['t'], 2)}, "
                               f"{share(bt['positive'])} of quarters above 0)"],
        ])

    out += largest_report(w, res, first)

    out += ["### Sell rules", ""]
    if not w.rules:
        out += ["Not tested: no month-end scores.", ""]
    else:
        if first:
            out += [
                f"Every rule buys a stock at the month-end it enters the top {s.buy:g}% and "
                "differs only in when it sells. A month's return is the held stocks' average "
                "return to the next month-end, relative to the average of every stock that "
                "month. \"Against Review\" is that rule's monthly return minus the Review "
                "rule's, so above 0 means it did better. \"Short-term gains\" counts sales at a "
                f"gain within {LONG_TERM_MONTHS - 1} month-ends of buying (taxed as ordinary "
                "income in a taxable account). \"After the sale\" is how a sold stock did over "
                f"the {AFTER_SALE_MONTHS} months after it was sold, relative to the list: if "
                "it's above 0, the rule tended to sell too early.",
                "",
                "The tax-aware rule is Review, except that a stock at a gain held under a year "
                f"is kept unless it's in the bottom {TAX_OVERRIDE_PERCENT}%, and a stock it sold "
                "at a loss isn't bought back at the next month-end (the 30-day wash-sale "
                "window).",
                "",
                "Simplifications: no trading costs or taxes deducted, equal amounts in each held "
                "stock, and a stock missing a score keeps its place (and breaks a Review run) as "
                "in the app.",
                "",
            ]
        rows = []
        for name, r in w.rules.items():
            vs = r["vs_review"]
            rows.append([
                name, f"{r['holdings']:.1f}", pct(r["mean"]), num(r["t"], 2),
                "-" if vs is None else f"{pct(vs['mean_diff'])} (t {num(vs['t'], 2)})",
                f"{r['trades_per_year']:.1f}", str(r["sales"]), str(r["short_term_sales"]),
                num(r["months_held"], 1),
                pct(r["after_sale"]) + f" ({share(r['after_sale_positive'])} above 0)",
            ])
        out += table(["Rule", "Stocks held (average)", "Return a month", "t",
                      "Against Review a month", "Trades a year", "Sales", "Short-term gains",
                      "Months held (sold stocks)", "After the sale, a month"], rows)
        out += round_trip_report(w, first)

    out += ["### Elastic Net as a second opinion", ""]
    if first:
        out += [
            "Two Elastic Nets: one on the app's eight figures (does a fitted weighting beat "
            "yours on the same inputs?) and one on the report's ten features (does the "
            "report's model beat your score?). Each is checked two ways:",
            "",
            "- **Out of fold**: its settings and weights come from the other blocks of quarters. "
            "Its settings were also picked by this same figure, which flatters it a little.",
            "- **Walk-forward**: each year it's tuned and fitted on the quarters before that year "
            f"only, as it would have run at the time (from the first year with "
            f"{MIN_TRAIN_QUARTERS} quarters behind it). This is the closer guide to how it "
            "would have done live.",
            "",
        ]
    if not w.models:
        out += ["Not fitted.", ""]
    else:
        kind = "Out of fold" if w is res.dev else "Trained on development"
        rows = []
        for model in res.models:
            c = w.models.get(model.short)
            if c is None:
                continue
            rows.append([model.name,
                         f"{num(c['ic']['mean'])} (minus yours {num(c['vs_yours']['mean_diff'])}, "
                         f"t {num(c['vs_yours']['t'], 2)})",
                         f"{num(c['walk']['mean'])} over {c['walk']['quarters']} quarters "
                         f"(minus yours {num(c['walk_vs_yours']['mean_diff'])}, "
                         f"t {num(c['walk_vs_yours']['t'], 2)})",
                         num(c["correlation"], 2), share(c["overlap"])])
        out += table(["Model", f"{kind}: average IC", "Walk-forward: average IC",
                      "Rank correlation with your score",
                      f"Your Buy group also in its top {s.buy:g}%"], rows)
    return out


def round_trip_report(w: Window, first: bool) -> list[str]:
    """Each rule's completed round trips, as a holder would count them."""
    if not w.round_trips:
        return []
    out = ["### Round trips: bought at the Buy label, sold by the rule", ""]
    if first:
        out += [
            "The same trades counted the way a holder would: each stock bought and later sold "
            "is one round trip, and what matters is whether it ended in profit. Most stocks "
            "rose over these years, so the benchmark columns show what the same months earned "
            "without choosing. \"The list\" is every stock on the watchlist in equal amounts, "
            "which flatters it (today's largest companies are the ones that did well); an index "
            "fund, where shown, is the fair yardstick. Stocks still held at the end aren't "
            "round trips yet and are left out, which works against a rule that keeps its "
            "winners. scripts/round_trips.py tests entry and exit thresholds this way.",
            "",
        ]
    names = sorted({n for r in w.round_trips.values() for n in r["benches"]},
                   key=lambda n: (n != "The list", n))
    header = ["Rule", "Round trips", "Ended in profit", "Median gain", "Months held (median)",
              "Lost over 20%", "Worst"]
    for n in names:
        header += [f"{n}, same months: in profit", f"Beat {n[0].lower() + n[1:] if n == 'The list' else n}"]
    rows = []
    for rule, r in w.round_trips.items():
        row = [rule, str(r["trips"]), share(r["profitable"]), pct(r["median"], 1),
               num(r["months"], 0), str(r["lost20"]), pct(r["worst"], 0)]
        for n in names:
            b = r["benches"].get(n)
            row += [share(b["profitable"]), share(b["beat"])] if b else ["n/a", "n/a"]
        rows.append(row)
    return out + table(header, rows)


def spread_cell(series: pd.Series) -> str:
    sm = summarize(series)
    return f"{pct(sm['mean'])} (t {num(sm['t'], 2)}, {share(sm['positive'])} of quarters above 0)"


def largest_report(w: Window, res: Results, first: bool) -> list[str]:
    """The window's ICs and group spreads again, among the stocks that were already the largest."""
    n = res.settings.largest
    big = w.largest
    if big is None or res.largest_stocks is None:
        return []  # an older panel: the note at the top says how to add market values
    out = [f"### Among the {n} largest at the time", ""]
    if first:
        lo, mid, hi = res.largest_stocks
        out += [
            f"The same test on a narrower list: each quarter, only the {n} stocks with the "
            "highest market value at that quarter's end (the close times the latest filed share "
            "count), scored afresh among themselves as if they were your whole watchlist "
            + (f"({mid} stocks every quarter)." if lo == hi else
               f"({mid} stocks in a typical quarter, {lo} to {hi})."),
            "",
            "Why: a stock that was small then is on today's list only because it rose a long "
            "way, and those are the stocks that tilt the whole-list test towards what was "
            "volatile and expensive. Leaving them out removes that part of the tilt. It can't "
            "bring back the large companies of the time that have since shrunk or gone, so some "
            "tilt remains, in the same direction. Read it as a comparison: a negative IC that "
            "moves toward 0 here owed more to the list; one that holds owed less. Fewer stocks "
            "also means noisier ICs.",
            "",
        ]
        if res.no_size:
            out += [f"{res.no_size} stock-quarters have no market value (no share count filed, "
                    "as for a company with several share classes) and can't be on this list.", ""]
        out += ["Market value counts the listed share class only. A company whose other owners "
                "held partnership units (Apollo, Blackstone and KKR for much of this period) "
                "looks about half its size here, so it can fall off this list in a quarter "
                "when it belonged on it.", ""]
    rows = []
    for name in res.signals:
        a, b = w.summaries[name], big.summaries[name]
        rows.append([name, num(a["mean"]), num(a["t"], 2), num(b["mean"]), num(b["t"], 2),
                     share(b["positive"])])
    out += table(["Signal", "Whole list: average IC", "t", f"Largest {n}: average IC", "t",
                  "Quarters above 0"], rows)
    out += [bars_line(big, res.signals).replace(" tested:", f" tested among the largest {n}:"), ""]

    rows = []
    for label, column, pick in (
        ("Top fifth minus bottom fifth", "groups", lambda g: g["Top minus bottom"]),
        ("Buy minus Trim", "labels", lambda g: g["Buy"] - g["Trim"]),
    ):
        cells = []
        for win in (w, big):
            frame = getattr(win, column)
            cells.append("n/a" if frame.empty else spread_cell(pick(frame.set_index("Period"))))
        rows.append([label, *cells])
    out += table(["Gap in next-quarter return, a quarter", "Whole list", f"Largest {n}"], rows)
    return out


def model_weights_report(res: Results) -> list[str]:
    s = res.settings
    lines = ["### How each Elastic Net weighs its features", "",
             "Settings are chosen on the development quarters by the ICIR of out-of-fold "
             "predictions, from a Ridge-leaning grid (L1 ratios 0, 0.05, 0.15 and 0.3), then the "
             "1-SE rule moves to the largest alpha at that L1 ratio whose ICIR is within one "
             "standard error of the best (more shrinkage, steadier weights). Weights are per "
             "standard deviation of each feature's rank within its quarter, fitted on every "
             "development quarter. A negative weight means it prefers the opposite of the "
             "feature's direction.", ""]
    for model in res.models:
        t = model.tuning
        if t is None:
            continue
        moved = (t.l1, t.alpha) != t.best
        lines += [f"**{model.name}**: L1 ratio {t.l1:g}, alpha {t.alpha:.4g}"
                  + (f" (the best ICIR was at alpha {t.best[1]:.4g}; the 1-SE rule moved it)"
                     if moved else "")
                  + f"; out-of-fold ICIR {num(t.icir, 2)}, mean IC {num(t.mean_ic)}.", ""]
        lines += table(["Feature", "Pillar", "Weight"],
                       [[f, p, "0" if w == 0 else f"{w:+.3g}"] for f, p, w in model.weights])
        total = sum(abs(w) for _, _, w in model.weights)
        shares = {name: sum(abs(w) for _, p, w in model.weights if p == name)
                  for name in PILLAR_NAMES.values()}
        lines += table(["Pillar", "Its share of the weight", "Your weight"],
                       [[name, share(shares[name] / total) if total else "n/a",
                         f"{s.weights[key] / sum(s.weights.values()) * 100:.0f}%"]
                        for key, name in PILLAR_NAMES.items()])
        if not model.years.empty:
            lines += [f"Walk-forward settings by year: "
                      + "; ".join(f"{r['Year']} L1 {r['L1 ratio']:g}, alpha {r['Alpha']:.3g}"
                                  for _, r in model.years.iterrows()) + ".", ""]
    return lines


def write_report(res: Results, out_dir: Path) -> Path:
    s = res.settings
    lines = [
        "# Factor score evaluation",
        "",
        f"Made {datetime.now().strftime('%Y-%m-%d %H:%M')} by scripts/evaluate_panel.py.",
        "",
        "## Settings tested",
        "",
        f"- Weights (Value/Quality/Momentum/Low volatility): {weights_label(s.weights)}; "
        f"each figure ranked {'within its sector' if s.rank_within == 'sector' else 'against the whole list'}",
        f"- Buy: top {s.buy:g}%. Trim: bottom {s.trim:g}%. Review: bottom {s.review_percent:g}% at "
        f"{s.review_checks} month-end{'s' if s.review_checks > 1 else ''} in a row",
        f"- Elastic Net: {s.folds} blocked folds of whole quarters, a {s.purge}-quarter gap each "
        "side, chosen by ICIR with the 1-SE rule; walk-forward re-tuned each year",
        "",
        "## The data",
        "",
        f"- {res.panel_rows} stock-quarters; {res.stocks_per_quarter[1]} stocks in a typical "
        f"quarter ({res.stocks_per_quarter[0]} to {res.stocks_per_quarter[2]}).",
        f"- Your score worked out here matches the panel's own Factor score on "
        f"{res.score_check[0]} of {res.score_check[1]} rows."
        + ("" if res.score_check[0] == res.score_check[1] else
           " The rest differ because the panel was built with other --weights or --rank-within; "
           "everything below uses the settings above."),
    ]
    if res.no_target:
        lines.append(f"- {res.no_target} of those stock-quarters have no target and are left out "
                     "of every IC and fit: the target divides the next quarter's return by the "
                     "stock's volatility over the year before, and a stock listed under a year "
                     "has none.")
    if res.monthly_check is not None:
        lines.append(f"- Month-end scores: {res.monthly_months} months; the score worked out here "
                     f"matches the file's on {res.monthly_check[0]} of {res.monthly_check[1]} rows.")
    if s.final:
        lines.append(f"- **Held out: {res.held.periods[0]} to {res.held.periods[-1]}** "  # type: ignore[union-attr]
                     f"(month-ends from {res.held_start_month}), shown below.")
    else:
        lines.append(f"- **Locked: the last {s.held_out} quarters** (month-ends from "
                     f"{res.held_start_month}) aren't used or shown. Run with --final once, after "
                     "you've settled your settings.")
    lines += [
        "",
        "Read with care: the stocks are today's watchlist, so ones that were dropped or delisted "
        "are missing, and every stock here is one that ended up among today's largest "
        "(survivorship). That doesn't treat every signal alike. To be on today's list, a stock "
        "that was smaller, more volatile or dearer years ago had to rise a long way, so the list "
        "itself favours what was risky and expensive then. Low volatility and value can look "
        "worse here than they were among the large companies of the time, and a negative IC for "
        "them is partly built in. This test can't separate that from a real effect. And with one "
        "value per quarter there are only a few dozen independent observations, so real effects "
        "often won't reach t = 2.",
        "",
    ]
    for n in res.notes:
        lines += [f"> {n}", ""]
    lines += window_report(res.dev, res, True)
    lines += model_weights_report(res)
    if res.held is not None:
        lines += ["---", "",
                  "**The held-out test.** These quarters weren't used to choose anything above. "
                  "If you change your settings after reading this, they're no longer a clean "
                  "test.", ""]
        lines += window_report(res.held, res, False)
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "report.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def write_tables(res: Results, out_dir: Path) -> list[Path]:
    """The per-quarter and per-month numbers behind the report."""
    out_dir.mkdir(parents=True, exist_ok=True)
    windows = [w for w in (res.dev, res.held) if w is not None]
    written = []

    # "List" says which stocks: every one, or each quarter's largest by market value.
    narrow = f"Largest {res.settings.largest} then"
    ic = pd.concat([w.ic.assign(Window=w.name, List="Whole list") for w in windows]
                   + [w.largest.ic.assign(Window=w.name, List=narrow)
                      for w in windows if w.largest is not None])
    ic.index.name = "Period"
    p = out_dir / "ic_by_quarter.csv"
    ic.reset_index().to_csv(p, index=False, float_format="%.6g")
    written.append(p)

    lists = [(w, w, "Whole list") for w in windows] + [
        (w, w.largest, narrow) for w in windows if w.largest is not None]
    groups = pd.concat([part.groups.merge(part.labels, on="Period", how="outer")
                        .assign(Window=w.name, List=name)
                        for w, part, name in lists if not part.groups.empty] or [pd.DataFrame()])
    p = out_dir / "groups_by_quarter.csv"
    groups.to_csv(p, index=False, float_format="%.6g")
    written.append(p)

    if res.sims:
        months = pd.concat([sim.months.assign(Rule=sim.rule.name) for sim in res.sims])
        months["Window"] = np.where(months["Month"] < res.held_start_month, "Development", "Held out")
        p = out_dir / "sell_rules_by_month.csv"
        months.to_csv(p, index=False, float_format="%.6g")
        written.append(p)
        sales = pd.DataFrame([t for sim in res.sims for t in sim.trades],
                             columns=list(Trade.__annotations__))
        sales["window"] = np.where(sales["sold"] < res.held_start_month, "Development", "Held out")
        p = out_dir / "sales.csv"
        sales.to_csv(p, index=False, float_format="%.6g")
        written.append(p)

    tuned = [m for m in res.models if m.tuning is not None]
    if tuned:
        p = out_dir / "elastic_net_grid.csv"
        pd.concat([m.tuning.grid.assign(Model=m.name) for m in tuned]).to_csv(  # type: ignore[union-attr]
            p, index=False, float_format="%.6g")
        written.append(p)
        p = out_dir / "walk_forward_settings.csv"
        pd.concat([m.years.assign(Model=m.name) for m in tuned]).to_csv(
            p, index=False, float_format="%.6g")
        written.append(p)
    return written


# --------------------------------------------------------------------------------------------
# Command line


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--panel", default=str(DEFAULT_PANEL))
    p.add_argument("--monthly", default=str(DEFAULT_MONTHLY))
    p.add_argument("--out", default=str(DEFAULT_OUT), help="folder for report.md and the CSVs")
    p.add_argument("--weights", default="30,25,25,20", type=bhp._weights,
                   help="Value,Quality,Momentum,Low volatility, as in the app's Factor score settings")
    p.add_argument("--rank-within", choices=["list", "sector"], default="list")
    p.add_argument("--buy-percent", type=_percent, default=12.0)
    p.add_argument("--trim-percent", type=_percent, default=50.0)
    p.add_argument("--review-percent", type=_percent, default=50.0)
    p.add_argument("--review-checks", type=_int_range(1, 6), default=2,
                   help="month-ends in a row in the bottom --review-percent (1 to 6, as the app)")
    p.add_argument("--held-out", type=_int_range(1, 40), default=8,
                   help="last quarters kept back until --final")
    p.add_argument("--folds", type=_int_range(2, 10), default=5)
    p.add_argument("--purge", type=_int_range(0, 3), default=1,
                   help="quarters left out each side of a test block")
    p.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    p.add_argument("--benchmark", default="VOO",
                   help="an index fund to compare round trips with, if its prices are in the cache")
    p.add_argument("--largest", type=_int_range(20, 500), default=100,
                   help="stocks, by market value at each quarter, in the narrower list")
    p.add_argument("--final", action="store_true",
                   help="open the held-out quarters (once, after settling your settings)")
    return p.parse_args(argv)


def _percent(text: str) -> float:
    try:
        v = float(text)
    except ValueError:
        v = math.nan
    if not 0 < v <= 100:
        raise argparse.ArgumentTypeError("a percentage above 0 and up to 100")
    return v


def _int_range(lo: int, hi: int) -> Callable[[str], int]:
    def parse(text: str) -> int:
        try:
            v = int(text)
        except ValueError:
            v = lo - 1
        if not lo <= v <= hi:
            raise argparse.ArgumentTypeError(f"a whole number from {lo} to {hi}")
        return v
    return parse


def settings_from(args: argparse.Namespace) -> Settings:
    return Settings(
        weights=dict(zip(bhp.PILLARS, (float(w) for w in args.weights.split(",")))),
        rank_within=args.rank_within, buy=args.buy_percent, trim=args.trim_percent,
        review_percent=args.review_percent, review_checks=args.review_checks,
        held_out=args.held_out, folds=args.folds, purge=args.purge, final=args.final,
        largest=args.largest,
    )


def run(args: argparse.Namespace) -> int:
    try:
        panel = load_panel(Path(args.panel))
        monthly = load_monthly(Path(args.monthly))
        bench = {}
        if monthly is not None:
            fund = benchmark_returns(Path(args.cache), args.benchmark,
                                     sorted(monthly["Month"].unique()))
            if fund is not None:
                bench[args.benchmark.upper()] = fund
        res = evaluate(panel, monthly, settings_from(args), bench)
    except PanelError as e:
        print(str(e), file=sys.stderr)
        return 2
    out = Path(args.out)
    report = write_report(res, out)
    write_tables(res, out)
    print(f"Report written to {report} (and the numbers behind it, as CSVs, beside it).")
    if not args.final:
        print(f"The last {args.held_out} quarters are locked; --final opens them.")
    return 0


if __name__ == "__main__":
    sys.exit(run(parse_args()))
