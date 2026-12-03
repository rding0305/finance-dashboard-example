#!/usr/bin/env python3
"""Real cases for checking the app's design M figures against the research run.

The app works out design M's four figures in src/lib/designM.ts; the research worked them out
in scripts/design_signals.py. This writes, from the local cache, what the app's code needs for
every listed company at a few dates (its filings, its prices and the market factors) beside the
figures the research code gives, so scripts/checkDesignM.ts can run the app's code on the same
inputs and compare.

It also writes, for each date, every listed company's four figures as the research run saved them
(data/designs/signals.csv) with the score and rank the test's code gives it, so the app's ranking
can be compared the same way.

It reads the cache, the saved figures and the research code. It looks at no return and no test
result.

Output: data/designs/app_cases.json (the data folder is not committed).

Usage:
  python scripts/export_design_m_cases.py
  npx tsx scripts/checkDesignM.ts
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import design_signals as ds  # noqa: E402
import design_test as dt  # noqa: E402
import fetch_universe as fu  # noqa: E402

DATES = ["2016-03-31", "2019-12-31", "2021-09-30", "2024-06-30", "2026-09-30"]
# Every label the app's code reads (src/lib/designM.ts).
CONCEPTS = ["operating_income", "rnd", "rnd_other", "revenue", "cogs", "sga", "gross_profit",
            "assets", "equity", "cash", "receivables", "inventory", "payables",
            "deferred_revenue", "shares"]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--universe", default=str(bhp.ROOT / "data" / "universe.csv"))
    parser.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    parser.add_argument("--out", default=str(ds.DEFAULT_OUT / "app_cases.json"))
    parser.add_argument("--signals", default=str(ds.DEFAULT_OUT / "signals.csv"))
    args = parser.parse_args(argv)

    rows = fu.read_universe(Path(args.universe))
    tickers = fu.by_ticker(rows)
    cache = bhp.Cache(Path(args.cache))
    factors = cache.read("french", fu.FRENCH_FILE) or {}
    table = cache.read("sec", "company_tickers.json") or {}
    current: dict[str, int] = {}
    for entry in table.values():
        try:
            current.setdefault(str(entry["ticker"]).upper(), int(entry["cik_str"]))
        except (KeyError, TypeError, ValueError):
            continue
    tags = [tag for c in CONCEPTS for tag in bhp.TAGS[c]]

    cases: list[dict[str, Any]] = []
    for ticker in sorted(tickers):
        bars = cache.read(fu.LONG, f"{ticker}.json")
        if not bars or isinstance(bars, dict):
            continue
        series = ds.Series.from_bars(bars)
        p = series.prices
        if not p.dates:
            continue
        ciks = ds.ticker_ciks(ticker, tickers[ticker], current)
        joined = ds.joined_facts(ciks, lambda c: bhp.offline_facts(cache, c))
        if joined is None:
            continue
        company, _ = ds.without_miscounts(joined)
        returns = ds.monthly_returns(series)
        expected: dict[str, dict[str, Any]] = {}
        for day in DATES:
            t = date.fromisoformat(day)
            i = p.index_on_or_before(t)
            if i is None:
                continue
            close = float(p.close[i])
            row: dict[str, Any] = {}
            mv = bhp.market_value(company, t, close, lambda filed: p.splits_between(filed, t))
            profit, assets, source = ds.cash_profit(company, t)
            if profit is not None and assets:
                row["cashProfitability"] = profit / assets
                row["source"] = source
                if source != ds.FROM_GROSS and mv:
                    row["cashValue"] = profit / mv
            change = ds.share_change(company, t, lambda a, b: p.splits_between(a, b))
            if change is not None and close > 0:
                paid = series.dividends_between(bhp._years(t, -1), p.dates[i])
                row["netPayoutYield"] = paid / close - change
            row["residualMomentum"] = ds.residual_momentum(
                returns, factors, f"{t.year}-{t.month:02d}")
            expected[day] = row
        if not expected:
            continue
        cases.append({
            "ticker": ticker,
            # date, close, adjusted close, dividend, split factor
            "bars": [[d.isoformat(), float(c), float(a), float(v), float(s)]
                     for d, c, a, v, s in zip(p.dates, p.close, p.adj, series.div, p.split)],
            # As joined across SEC numbers, before impossible share counts are set aside: the
            # app's code sets them aside itself.
            "filings": {tag: joined[tag] for tag in tags if joined.get(tag)},
            "expected": expected,
        })

    # The ranking: the listed companies at each date, as the test pooled and scored them.
    names = {"Cash profitability": "cashProfitability", "Cash value": "cashValue",
             "Net payout yield": "netPayoutYield", "Residual momentum": "residualMomentum"}
    rankings: dict[str, Any] = {}
    signals = Path(args.signals)
    if signals.exists():
        with signals.open(encoding="utf-8", newline="") as f:
            rows = [r for r in csv.DictReader(f) if r["Date"] in DATES and r["On list"] == "1"]
        for day in DATES:
            listed = [r for r in rows if r["Date"] == day]
            number = lambda v: float(v) if v not in ("", None) else None  # noqa: E731
            pool = {r["Ticker"]: {k: number(r.get(k)) for k in names}
                    for r in listed if r["Financial"] != "1"}
            scores = dt.design_scores(pool, dt.DESIGNS["M"])
            order = dt.ranked(scores)
            rankings[day] = {
                "stocks": [{"ticker": r["Ticker"], "sic": int(float(r["SIC"])) if r["SIC"] else None,
                            "figures": {names[k]: number(r.get(k)) for k in names}}
                           for r in listed],
                "expected": {t: {"score": scores[t], "rank": order.index(t) + 1} for t in order},
            }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"dates": DATES, "factors": factors, "cases": cases,
                               "rankings": rankings}), encoding="utf-8")
    print(f"{len(cases)} companies at up to {len(DATES)} dates, and {len(rankings)} rankings, "
          f"written to {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
