#!/usr/bin/env python3
"""Buy at a score, sell by a rule: how did each round trip end?

A different question from scripts/evaluate_panel.py's quarter-by-quarter one. Here a stock is
bought when its factor score is at or above an entry threshold at a quarter-end and sold when an
exit rule says so, and each such round trip is measured: did it end in profit, by how much, how
long was it held, and how did it compare with simply holding a benchmark for the same months.

Development quarters only. The last quarters (8 by default, as in evaluate_panel.py) are never
read here and there is no option to open them: sweeping many thresholds is exactly the kind of
search that needs an untouched stretch to be checked against afterwards, once.

What is simulated, for every entry threshold and every exit rule:
- Entry: at a quarter-end month, a stock not held whose score (your weights, ranked that month,
  as the app does) is at or above the threshold is bought at that month-end close.
- Score exits: checked at quarter-ends only (--exit-scores, default below 40, 45 and 50). A
  quarter without a score keeps the position. "Never sold" shows what the entry alone is worth.
- Price stops: checked at every month-end (the file has no daily prices here, so a fall and
  recovery inside a month isn't seen): a fall of d% from the entry price, or from the highest
  month-end since entry.
- A stock sold is not bought back in the same month.
- Returns include dividends. No trading costs or taxes.

Benchmarks over each trade's own months: holding every stock on the list in equal amounts, and
an index fund when its prices are in the cache (--benchmark, default VOO; fetched by
scripts/build_historical_panel.py). The list is today's watchlist, which nobody could have
picked in 2016, so it flatters that benchmark; the index fund is the honest yardstick.

Read with care: many combinations are tried, so the best-looking one is partly luck. The report
measures that directly, by giving each company another company's score history and running the
same sweep (--shuffles times): if real scores do no better than borrowed ones, the thresholds
found nothing.

Usage:
  python scripts/round_trips.py                 -> data/evaluation/round_trips.md (and CSVs)
  python scripts/round_trips.py --entries 65,70,75,80 --shuffles 500
"""
from __future__ import annotations

import argparse
import math
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import evaluate_panel as ep  # noqa: E402

DEFAULT_OUT = ep.DEFAULT_OUT
DEFAULT_ENTRIES = (60.0, 65.0, 70.0, 75.0, 80.0, 85.0)
AFTER_MONTHS = 12  # how long a sold stock is followed, to see whether the sale was early
FEW_TRADES = 20  # under this many positions a row says little


@dataclass(frozen=True)
class ExitRule:
    name: str
    score_below: float | None = None
    min_quarters: int = 0  # quarter-ends held before a score exit is allowed
    stop: float | None = None  # a fall of this share...
    stop_from: str = "entry"  # ...from the entry price, or from the peak since entry


DEFAULT_EXIT_SCORES = (40.0, 45.0, 50.0)


def default_exits(scores: tuple[float, ...] | list[float] = DEFAULT_EXIT_SCORES) -> list[ExitRule]:
    """A score exit at each of `scores`, the same after a year's wait, score below 50 with each
    price stop, and never selling (what the entry alone is worth)."""
    rules = [ExitRule(f"Score below {e:g}", score_below=e) for e in scores]
    rules += [ExitRule(f"Score below {e:g}, after at least 4 quarters", score_below=e,
                       min_quarters=4) for e in scores]
    for d in (0.20, 0.25):
        for ref in ("entry", "peak"):
            rules.append(ExitRule(
                f"Score below 50, or {d:.0%} below {'its entry price' if ref == 'entry' else 'its peak'}",
                score_below=50.0, stop=d, stop_from=ref))
    rules.append(ExitRule("Never sold"))
    return rules


@dataclass
class Grid:
    """The development months as month x stock tables."""
    months: list[str]
    tickers: list[str]
    score: np.ndarray  # nan where unscored
    ret: np.ndarray  # return to the next month-end; nan where there's no row
    figures: np.ndarray  # how many of the eight figures the score had
    quarter_end: np.ndarray  # per month
    bench: dict[str, np.ndarray]  # name -> return to the next month-end, per month


def held_out_start(panel_periods: list[str], held_out: int, folds: int) -> str:
    """The first held-out month, by evaluate_panel.py's own split."""
    _, held = ep.split_periods(panel_periods, held_out, folds)
    return ep.quarter_end_month(held[0])


def make_grid(monthly: pd.DataFrame, scores: pd.DataFrame, before: str,
              bench: dict[str, pd.Series] | None = None) -> Grid:
    """Rows from `before` (the first held-out month) on are dropped here, before anything else."""
    keep = (monthly["Month"] < before).to_numpy()
    m = monthly[keep]
    months = sorted(m["Month"].unique())
    tickers = sorted(m["Ticker"].unique())
    mi = {x: i for i, x in enumerate(months)}
    ti = {x: i for i, x in enumerate(tickers)}
    shape = (len(months), len(tickers))
    score, ret, figures = np.full(shape, np.nan), np.full(shape, np.nan), np.zeros(shape)
    rows = m["Month"].map(mi).to_numpy()
    cols = m["Ticker"].map(ti).to_numpy()
    score[rows, cols] = scores["score"].to_numpy()[keep]
    ret[rows, cols] = m[bhp.MONTHLY_TARGET].to_numpy(dtype=float)
    figures[rows, cols] = m[bhp.APP_COLUMNS].notna().sum(axis=1).to_numpy()
    with np.errstate(invalid="ignore"):
        every = np.nanmean(ret, axis=1)
    benches = {"the list": np.nan_to_num(every, nan=0.0)}
    for name, series in (bench or {}).items():
        benches[name] = np.array([float(series.get(x, np.nan)) for x in months])
    quarter_end = np.array([x[5:] in ("03", "06", "09", "12") for x in months])
    return Grid(months, tickers, score, ret, figures, quarter_end, benches)


def simulate(grid: Grid, entry: float, rule: ExitRule,
             score: np.ndarray | None = None) -> list[dict[str, Any]]:
    """Every position one entry threshold and one exit rule would have taken, stock by stock
    (a position in one stock doesn't affect another). `score` replaces the grid's (the luck
    check passes borrowed score histories)."""
    score = grid.score if score is None else score
    n_months = len(grid.months)
    trades: list[dict[str, Any]] = []
    for t in range(len(grid.tickers)):
        s, r = score[:, t], grid.ret[:, t]
        held = False
        start = quarters = 0
        value = peak = 1.0
        for i in range(n_months):
            sold_now = False
            if held:
                reason = None
                ref = peak if rule.stop_from == "peak" else 1.0
                if rule.stop is not None and value <= (1 - rule.stop) * ref:
                    reason = "stop"
                elif grid.quarter_end[i]:
                    quarters += 1
                    if (rule.score_below is not None and quarters >= rule.min_quarters
                            and not math.isnan(s[i]) and s[i] < rule.score_below):
                        reason = "score"
                if reason is not None:
                    trades.append({"t": t, "entry": start, "exit": i, "ret": value - 1,
                                   "reason": reason, "peak": peak})
                    held, sold_now = False, True
            if (not held and not sold_now and grid.quarter_end[i]
                    and not math.isnan(s[i]) and s[i] >= entry):
                held, start, quarters, value, peak = True, i, 0, 1.0, 1.0
            if held:
                if not math.isnan(r[i]):
                    value *= 1 + r[i]
                peak = max(peak, value)
        if held:
            trades.append({"t": t, "entry": start, "exit": n_months, "ret": value - 1,
                           "reason": "open", "peak": peak})
    return trades


def compound(returns: np.ndarray, start: int, end: int) -> float:
    """Growth over months start..end-1 (blanks count as flat)."""
    return float(np.prod(1 + np.nan_to_num(returns[start:end], nan=0.0)) - 1)


def describe(grid: Grid, trades: list[dict[str, Any]], score: np.ndarray | None = None
             ) -> pd.DataFrame:
    """One row per position, with what the summary and the losers table need."""
    score = grid.score if score is None else score
    n = len(grid.months)
    rows = []
    for tr in trades:
        t, a, b = tr["t"], tr["entry"], tr["exit"]
        row = {
            "Ticker": grid.tickers[t], "Bought": grid.months[a],
            "Sold": grid.months[b] if b < n else "", "Why sold": tr["reason"],
            "Score at entry": float(score[a, t]),
            "Score at exit": float(score[b, t]) if b < n else math.nan,
            "Figures at entry": int(grid.figures[a, t]),
            "Months held": b - a, "Return": tr["ret"],
            "Peak before exit": tr["peak"] - 1,
        }
        for name, series in grid.bench.items():
            known = not np.isnan(series[a:b]).any()
            row[f"Return of {name}"] = compound(series, a, b) if known else math.nan
        after_end = min(b + AFTER_MONTHS, n)
        row["After the sale"] = (compound(grid.ret[:, t], b, after_end)
                                 if b < n and after_end - b >= 3 else math.nan)
        row["Months followed"] = after_end - b if b < n else 0
        rows.append(row)
    return pd.DataFrame(rows)


def share(mask: pd.Series | np.ndarray) -> float:
    return float(np.mean(mask)) if len(mask) else math.nan


def summarize(positions: pd.DataFrame, benches: list[str]) -> dict[str, Any]:
    """The figures asked for, over completed round trips, with open positions beside them."""
    if positions.empty:
        return {"Completed": 0, "Still held": 0}
    done = positions[positions["Why sold"] != "open"]
    still = positions[positions["Why sold"] == "open"]
    out: dict[str, Any] = {
        "Completed": len(done), "Still held": len(still),
        "Profitable": share(done["Return"] > 0),
        "Median return": float(done["Return"].median()) if len(done) else math.nan,
        "Mean return": float(done["Return"].mean()) if len(done) else math.nan,
        "Quarters held": float(done["Months held"].mean() / 3) if len(done) else math.nan,
        "Worst": float(done["Return"].min()) if len(done) else math.nan,
        "Lost over 20%": int((done["Return"] < -0.2).sum()),
        "Stopped out": int((done["Why sold"] == "stop").sum()),
        "Still held in profit": share(still["Return"] > 0),
        "All profitable": share(positions["Return"] > 0),
    }
    for name in benches:
        col = f"Return of {name}"
        both = positions[positions[col].notna()]
        excess = both["Return"] - both[col]
        out[f"Beat {name}"] = share(excess > 0)
        out[f"Median against {name}"] = float(excess.median()) if len(both) else math.nan
        out[f"{name} profitable"] = share(both[col] > 0)
    return out


def loser_tag(row: pd.Series, entry: float) -> str:
    """A mechanical reading of a losing round trip, from what happened after the sale and how it
    was bought. A prompt for your own look, not a verdict."""
    tags = []
    after = row["After the sale"]
    if not math.isnan(after):
        if after >= 0.20:
            tags.append(f"sold on a dip (rose {after:+.0%} in the {int(row['Months followed'])} "
                        "months after)")
        elif after <= -0.10:
            tags.append(f"kept falling ({after:+.0%} in the {int(row['Months followed'])} months after)")
        else:
            tags.append(f"went sideways after ({after:+.0%})")
    else:
        tags.append("sold too near the end of the window to follow")
    if row["Figures at entry"] < 8:
        tags.append(f"bought on {int(row['Figures at entry'])} of 8 figures")
    if row["Score at entry"] < entry + 2:
        tags.append("bought within 2 points of the threshold")
    if row["Peak before exit"] >= 0.20:
        tags.append(f"had been up {row['Peak before exit']:+.0%}")
    return "; ".join(tags)


def beat_counts(grid: Grid, entry: float, rule: ExitRule, score: np.ndarray,
                bench_cum: np.ndarray) -> tuple[int, int]:
    """How many positions beat the benchmark, and how many there were: the same rules as
    simulate, worked month by month across all stocks at once (the luck check runs it
    thousands of times). `bench_cum[i]` is the benchmark's growth up to month-end i."""
    n, k = score.shape
    held = np.zeros(k, dtype=bool)
    value, peak = np.ones(k), np.ones(k)
    quarters, start = np.zeros(k, dtype=int), np.zeros(k, dtype=int)
    wins = total = 0
    for i in range(n):
        s = score[i]
        sell = np.zeros(k, dtype=bool)
        if rule.stop is not None:
            ref = peak if rule.stop_from == "peak" else 1.0
            sell = held & (value <= (1 - rule.stop) * ref)
        if grid.quarter_end[i]:
            still = held & ~sell
            quarters[still] += 1
            if rule.score_below is not None:
                with np.errstate(invalid="ignore"):
                    sell |= still & (quarters >= rule.min_quarters) & (s < rule.score_below)
        if sell.any():
            bench = bench_cum[i] / bench_cum[start[sell]] - 1
            wins += int(np.sum(value[sell] - 1 > bench))
            total += int(sell.sum())
            held &= ~sell
        if grid.quarter_end[i]:
            with np.errstate(invalid="ignore"):
                buy = ~held & ~sell & (s >= entry)
            held |= buy
            start[buy], quarters[buy], value[buy], peak[buy] = i, 0, 1.0, 1.0
        r = np.nan_to_num(grid.ret[i], nan=0.0)
        value = np.where(held, value * (1 + r), value)
        peak = np.where(held, np.maximum(peak, value), peak)
    if held.any():
        bench = bench_cum[n] / bench_cum[start[held]] - 1
        wins += int(np.sum(value[held] - 1 > bench))
        total += int(held.sum())
    return wins, total


def borrowed_scores(grid: Grid, rng: np.random.Generator) -> np.ndarray:
    """Each company given another company's whole score history: how steady and how spread out
    scores are stays as it is, but a score no longer belongs to the company it was worked out
    for."""
    return grid.score[:, rng.permutation(len(grid.tickers))]


def luck_check(grid: Grid, entries: list[float], exits: list[ExitRule], shuffles: int,
               seed: int = 7) -> tuple[pd.DataFrame, dict[str, float]]:
    """For every combination, the share of positions that beat the list with real scores and
    with borrowed ones. Returns the per-combination table and the best-of-all comparison."""
    cum = np.concatenate([[1.0], np.cumprod(1 + np.nan_to_num(grid.bench["the list"], nan=0.0))])

    def beat(score: np.ndarray) -> dict[tuple[float, str], tuple[float, int]]:
        out = {}
        for x in entries:
            for rule in exits:
                wins, total = beat_counts(grid, x, rule, score, cum)
                out[(x, rule.name)] = (wins / total if total else math.nan, total)
        return out

    real = beat(grid.score)
    rng = np.random.default_rng(seed)
    runs = [beat(borrowed_scores(grid, rng)) for _ in range(shuffles)]
    rows = []
    for key, (value, n) in real.items():
        fake = np.array([run[key][0] for run in runs], dtype=float)
        fake = fake[~np.isnan(fake)]
        rows.append({
            "Entry": key[0], "Exit": key[1], "Positions": n, "Beat the list": value,
            "Borrowed scores, typical": float(np.median(fake)) if len(fake) else math.nan,
            "Borrowed scores at least as good": (float(np.mean(fake >= value))
                                                 if len(fake) and not math.isnan(value) else math.nan),
        })
    table = pd.DataFrame(rows)

    def best(result: dict[tuple[float, str], tuple[float, int]]) -> float:
        usable = [v for v, n in result.values() if n >= FEW_TRADES and not math.isnan(v)]
        return max(usable) if usable else math.nan

    real_best = best(real)
    fake_best = np.array([best(run) for run in runs], dtype=float)
    fake_best = fake_best[~np.isnan(fake_best)]
    overall = {
        "real_best": real_best,
        "fake_best_typical": float(np.median(fake_best)) if len(fake_best) else math.nan,
        "fake_at_least": (float(np.mean(fake_best >= real_best))
                          if len(fake_best) and not math.isnan(real_best) else math.nan),
        "shuffles": float(len(runs)),
    }
    return table, overall


# --------------------------------------------------------------------------------------------
# The report


def pct(x: float | None, digits: int = 1) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:+.{digits}f}%"


def rate(x: float | None) -> str:
    return "n/a" if x is None or (isinstance(x, float) and math.isnan(x)) else f"{100 * x:.0f}%"


def table(header: list[str], rows: list[list[str]]) -> list[str]:
    return ep.table(header, rows)


def window_split(positions: pd.DataFrame, cut: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    return positions[positions["Bought"] < cut], positions[positions["Bought"] >= cut]


def write_report(grid: Grid, results: dict[tuple[float, str], pd.DataFrame], entries: list[float],
                 exits: list[ExitRule], luck: tuple[pd.DataFrame, dict[str, float]] | None,
                 settings: ep.Settings, out_dir: Path, reference: tuple[float, str]) -> Path:
    benches = list(grid.bench)
    honest = benches[-1]  # the index fund when there is one, else the list
    lines = [
        "# Round trips: buy at a score, sell by a rule",
        "",
        f"Made {datetime.now().strftime('%Y-%m-%d %H:%M')} by scripts/round_trips.py.",
        "",
        f"- Development months only: {grid.months[0]} to {grid.months[-1]} ({len(grid.months)} "
        f"months, {len(grid.tickers)} stocks). The held-out quarters after them were not read.",
        f"- Weights (Value/Quality/Momentum/Low volatility): {ep.weights_label(settings.weights)}; "
        f"each figure ranked {'within its sector' if settings.rank_within == 'sector' else 'against the whole list'}.",
        "- Entries and score exits at quarter-ends; price stops at every month-end. Returns "
        "include dividends; no trading costs or taxes.",
        "- A position still open at the end is counted at its value then, and shown apart from "
        "completed round trips.",
        "",
        "## How to read this",
        "",
        f"- **{len(entries) * len(exits)} combinations were tried.** The best of that many looks "
        "good partly by luck. The luck check below says how much.",
        "- **Profitable is not the same as worth doing.** Most stocks rose over these years, so "
        "most round trips of any kind made money. The benchmark columns show what the same "
        "months earned without choosing.",
        "- **The list benchmark is flattered.** It holds today's watchlist in equal amounts, "
        "and today's largest companies are the ones that did well."
        + (f" {honest} is the fair yardstick." if honest != "the list" else
           " An index fund is the fair yardstick: run scripts/build_historical_panel.py once "
           "more (it fetches VOO) and run this again."),
        f"- **Under {FEW_TRADES} positions, a row says little.** Those rows are marked \"few\".",
        "",
        "## Every combination",
        "",
        "Completed round trips first; \"All positions\" adds the ones still held at the end, "
        "which a completed-only count leaves out (and those are often the winners).",
        "",
    ]
    header = ["Entry", "Exit rule", "Completed", "Profitable", "Median", "Mean",
              "Quarters held", "Worst", "Lost over 20%", "Still held (in profit)",
              "All positions profitable"]
    for name in benches:
        header += [f"Beat {name}", f"Median against {name}"]
    rows = []
    for x in entries:
        for rule in exits:
            s = summarize(results[(x, rule.name)], benches)
            total = s["Completed"] + s["Still held"]
            if total == 0:
                rows.append([f"{x:g}+", rule.name, "0"] + ["n/a"] * (len(header) - 3))
                continue
            row = [f"{x:g}+" + (" (few)" if total < FEW_TRADES else ""), rule.name,
                   str(s["Completed"]), rate(s["Profitable"]), pct(s["Median return"]),
                   pct(s["Mean return"]), ep.num(s["Quarters held"], 1), pct(s["Worst"], 0),
                   str(s["Lost over 20%"]),
                   f"{s['Still held']} ({rate(s['Still held in profit'])})",
                   rate(s["All profitable"])]
            for name in benches:
                row += [rate(s[f"Beat {name}"]), pct(s[f"Median against {name}"])]
            rows.append(row)
    lines += table(header, rows)
    lines += [f"For scale, over the same months as these positions the benchmark itself was in "
              f"profit: " + "; ".join(
                  f"{name} {rate(summarize(pd.concat(list(results.values())), benches)[f'{name} profitable'])}"
                  for name in benches) + " of the time.", ""]

    if luck is not None:
        per, overall = luck
        lines += [
            "## The luck check",
            "",
            f"The same sweep, run {int(overall['shuffles'])} times with each company given another "
            "company's score history. If real scores pick stocks, they should beat the list more "
            "often than borrowed ones do.",
            "",
            f"- Best combination with real scores (at least {FEW_TRADES} positions): "
            f"**{rate(overall['real_best'])}** of positions beat the list.",
            f"- Best combination with borrowed scores, typically: {rate(overall['fake_best_typical'])}.",
            f"- Borrowed scores did at least as well as the real best in "
            f"**{rate(overall['fake_at_least'])}** of runs. Under about 5% would be a sign the "
            "scores carry something; near 50% or above means the best combination is what luck "
            "gives.",
            "",
        ]
        rows = [[f"{r['Entry']:g}+", r["Exit"], str(int(r["Positions"])), rate(r["Beat the list"]),
                 rate(r["Borrowed scores, typical"]), rate(r["Borrowed scores at least as good"])]
                for _, r in per.iterrows()]
        lines += table(["Entry", "Exit rule", "Positions", "Beat the list",
                        "Borrowed scores, typical", "Runs where borrowed did at least as well"], rows)

    # Different dates
    cut = grid.months[len(grid.months) // 2]
    lines += [
        "## Different dates",
        "",
        f"The same positions split by when they were bought: before {cut}, and from then on. A "
        "rule worth trusting should look similar in both halves.",
        "",
    ]
    header = ["Entry", "Exit rule", f"Before {cut}: positions", "Profitable", f"Beat {honest}",
              f"From {cut}: positions", "Profitable", f"Beat {honest}"]
    rows = []
    for x in entries:
        for rule in exits:
            pos = results[(x, rule.name)]
            if pos.empty:
                continue
            row = [f"{x:g}+", rule.name]
            for part in window_split(pos, cut):
                s = summarize(part, benches) if len(part) else {}
                row += [str(len(part)), rate(s.get("All profitable")), rate(s.get(f"Beat {honest}"))]
            rows.append(row)
    lines += table(header, rows)

    ref_x, ref_rule = reference
    ref = results.get(reference, pd.DataFrame())
    if not ref.empty:
        by_year = ref.assign(Year=ref["Bought"].str.slice(0, 4)).groupby("Year")
        lines += [f"By year bought, for one combination ({ref_x:g}+, \"{ref_rule}\"):", ""]
        rows = [[y, str(len(g)), rate(share(g["Return"] > 0)), pct(float(g["Return"].median())),
                 rate(share((g["Return"] - g[f"Return of {honest}"]) > 0))] for y, g in by_year]
        lines += table(["Year bought", "Positions", "Profitable", "Median return",
                        f"Beat {honest}"], rows)

    # Coverage
    lines += [
        "## Scores built on fewer figures",
        "",
        "A score is worked out whenever every weighted pillar has at least one figure, so some "
        "high scores rest on fewer than the eight. Positions by how many figures the score had "
        f"when bought (exit rule \"{ref_rule}\"):",
        "",
    ]
    rows = []
    for x in entries:
        pos = results.get((x, ref_rule), pd.DataFrame())
        if pos.empty:
            continue
        full, partial = pos[pos["Figures at entry"] >= 8], pos[pos["Figures at entry"] < 8]
        near = pos[pos["Score at entry"] < x + 2]
        rows.append([f"{x:g}+", str(len(full)), rate(share(full["Return"] > 0)),
                     pct(float(full["Return"].median())) if len(full) else "n/a",
                     str(len(partial)), rate(share(partial["Return"] > 0)),
                     pct(float(partial["Return"].median())) if len(partial) else "n/a",
                     f"{len(near)} of {len(pos)}"])
    lines += table(["Entry", "All 8 figures: positions", "Profitable", "Median",
                    "Fewer than 8: positions", "Profitable", "Median",
                    "Bought within 2 points of the threshold"], rows)

    # Losers
    if not ref.empty:
        worst = ref[ref["Why sold"] != "open"].nsmallest(12, "Return")
        lines += [
            "## The biggest losers",
            "",
            f"The 12 worst completed round trips for {ref_x:g}+ with \"{ref_rule}\". The last "
            "column is a mechanical reading (what the stock did after the sale, how it was "
            "bought), to point your own look in the right direction; it can't tell a broken "
            "business from a bad stretch.",
            "",
        ]
        rows = [[r["Ticker"], r["Bought"], ep.num(r["Score at entry"], 1), r["Sold"],
                 ep.num(r["Score at exit"], 1), "price stop" if r["Why sold"] == "stop" else "score",
                 str(int(r["Months held"])), pct(r["Return"], 0),
                 pct(r[f"Return of {honest}"], 0), loser_tag(r, ref_x)]
                for _, r in worst.iterrows()]
        lines += table(["Stock", "Bought", "Score", "Sold", "Score", "Why", "Months",
                        "Return", f"{honest} same months", "Reading"], rows)
        losers = ref[(ref["Why sold"] != "open") & (ref["Return"] < 0)]
        if len(losers):
            after = losers["After the sale"].dropna()
            lines += [
                f"Of the {len(losers)} losing round trips for this combination: "
                f"{int((after >= 0.20).sum())} rose 20% or more in the year after the sale (sold on "
                f"a dip), {int((after <= -0.10).sum())} fell a further 10% or more (the sale was "
                f"right), {int(((after > -0.10) & (after < 0.20)).sum())} went sideways, and "
                f"{len(losers) - len(after)} were sold too near the end to follow. "
                f"{int((losers['Figures at entry'] < 8).sum())} were bought on fewer than 8 figures.",
                "",
            ]

    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "round_trips.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


# --------------------------------------------------------------------------------------------
# Command line


def parse_floats(text: str) -> list[float]:
    try:
        values = sorted({float(x) for x in text.split(",") if x.strip()})
    except ValueError as e:
        raise argparse.ArgumentTypeError("numbers separated by commas, like 70,75,80") from e
    if not values or any(not 0 <= v <= 100 for v in values):
        raise argparse.ArgumentTypeError("scores from 0 to 100, like 70,75,80")
    return values


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--panel", default=str(ep.DEFAULT_PANEL))
    p.add_argument("--monthly", default=str(ep.DEFAULT_MONTHLY))
    p.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    p.add_argument("--out", default=str(DEFAULT_OUT))
    p.add_argument("--weights", default="30,25,25,20", type=bhp._weights)
    p.add_argument("--rank-within", choices=["list", "sector"], default="list")
    p.add_argument("--entries", type=parse_floats, default=list(DEFAULT_ENTRIES),
                   help="entry thresholds, like 70,75,80,85")
    p.add_argument("--exit-scores", type=parse_floats, default=list(DEFAULT_EXIT_SCORES),
                   help="scores below which a position is sold, like 30,35,40,45,50")
    p.add_argument("--held-out", type=ep._int_range(1, 40), default=8,
                   help="quarters at the end that are never read (as evaluate_panel.py)")
    p.add_argument("--folds", type=ep._int_range(2, 10), default=5)
    p.add_argument("--benchmark", default="VOO", help="an index fund whose prices are in the cache")
    p.add_argument("--shuffles", type=ep._int_range(0, 5000), default=200,
                   help="runs of the luck check (0 skips it)")
    return p.parse_args(argv)


def run(args: argparse.Namespace) -> int:
    try:
        panel = ep.load_panel(Path(args.panel))
        monthly = ep.load_monthly(Path(args.monthly))
        if monthly is None:
            raise ep.PanelError(f"{args.monthly} not found. Build it first: python "
                                "scripts/build_historical_panel.py (--offline is enough)")
        before = held_out_start(sorted(panel["Period"].unique()), args.held_out, args.folds)
    except ep.PanelError as e:
        print(str(e), file=sys.stderr)
        return 2
    # The lock: nothing from the held-out months is scored, simulated or read below.
    monthly = monthly[monthly["Month"] < before].reset_index(drop=True)
    weights = dict(zip(bhp.PILLARS, (float(w) for w in args.weights.split(","))))
    scores = ep.score_frame(monthly, weights, args.rank_within, by="Month")
    months = sorted(monthly["Month"].unique())
    bench = {}
    fund = ep.benchmark_returns(Path(args.cache), args.benchmark, months)
    if fund is not None:
        bench[args.benchmark.upper()] = fund
    grid = make_grid(monthly, scores, before, bench)

    entries, exits = list(args.entries), default_exits(args.exit_scores)
    results = {(x, rule.name): describe(grid, simulate(grid, x, rule))
               for x in entries for rule in exits}
    luck = luck_check(grid, entries, exits, args.shuffles) if args.shuffles else None
    settings = ep.Settings(weights=weights, rank_within=args.rank_within, buy=12.0, trim=50.0,
                           review_percent=50.0, review_checks=2, held_out=args.held_out,
                           folds=args.folds, purge=1, final=False)
    middle = entries[len(entries) // 2]
    reference = (75.0 if 75.0 in entries else middle, "Score below 50")
    out_dir = Path(args.out)
    path = write_report(grid, results, entries, exits, luck, settings, out_dir, reference)

    every = pd.concat([df.assign(Entry=x, Exit=name) for (x, name), df in results.items()
                       if not df.empty] or [pd.DataFrame()])
    every.to_csv(out_dir / "round_trips_trades.csv", index=False, float_format="%.6g")
    summary = pd.DataFrame([{"Entry": x, "Exit": name, **summarize(df, list(grid.bench))}
                            for (x, name), df in results.items()])
    summary.to_csv(out_dir / "round_trips_summary.csv", index=False, float_format="%.6g")
    if luck is not None:
        luck[0].to_csv(out_dir / "round_trips_luck.csv", index=False, float_format="%.6g")
    print(f"Report written to {path} (trades and summaries as CSVs beside it).")
    print(f"Development months {grid.months[0]} to {grid.months[-1]}; months from {before} were "
          "not read.")
    if fund is None:
        print(f"No prices for {args.benchmark.upper()} in the cache, so the only benchmark is the "
              "list itself. Run scripts/build_historical_panel.py once more to fetch them.")
    return 0


if __name__ == "__main__":
    sys.exit(run(parse_args()))
