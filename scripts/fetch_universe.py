#!/usr/bin/env python3
"""Fetch what the fair test needs for every company on data/universe.csv.

The second stage of testing the designs in docs/PREREGISTRATION.md on companies chosen without
knowing how they turned out. scripts/build_universe.py wrote each year's 150 largest companies;
this fetches, for all of them, the raw material the test is built from. It works out nothing
itself, so nothing here can be tuned.

What it fetches, all into data/cache (each file once; run it again and it carries on):
- Daily prices from Tiingo for every ticker on the list and for the benchmark fund, from
  mid-2008 (the first review is September 2011 and residual momentum looks back 36 months).
  They go in their own folder, tiingo_long, so the watchlist panel's shorter files are left as
  they are. Tiingo's free plan allows 50 requests an hour, so about 300 tickers take seven or
  eight runs an hour apart; the run stops at the limit and says when to run it again.
- Filed figures and the industry code from the SEC for every company number on the list, and for
  each ticker's current number where that is a different one (a company that re-registered).
  The SEC has no hourly limit.
- The Fama-French three factors by month, from the Kenneth French data library (one small
  download), for residual momentum.

It ends by writing data/universe_fetch.csv: one line per ticker with its company numbers, how far
its prices reach, and anything that needs a look (a ticker the price source doesn't know, prices
that stop years before the company left the list). Tickers in the hand table
(build_universe.KNOWN_TICKERS) are unchecked guesses until those lines are read.

Usage:
  set TIINGO_API_KEY and SEC_USER_AGENT as for build_historical_panel.py
  python scripts/fetch_universe.py                 (run again each hour until it says it's done)
  python scripts/fetch_universe.py --every 63      (or leave it running: it waits and carries on)
  python scripts/fetch_universe.py --offline       (just rewrite the summary from the cache)
"""
from __future__ import annotations

import argparse
import csv
import io
import os
import re
import sys
import time
import zipfile
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402
import build_universe as bu  # noqa: E402

try:  # only the fetching needs it
    import requests
except ImportError:  # pragma: no cover
    requests = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_UNIVERSE = bu.DEFAULT_OUT
DEFAULT_SUMMARY = ROOT / "data" / "universe_fetch.csv"
LONG = "tiingo_long"  # the cache folder for prices from PRICE_START
PRICE_START = "2008-06-01"
FRENCH_URL = ("https://mba.tuck.dartmouth.edu/pages/faculty/ken.french/ftp/"
              "F-F_Research_Data_Factors_CSV.zip")
FRENCH_FILE = "F-F_Research_Data_Factors.json"
SUMMARY_COLUMNS = ["Ticker", "Ticker from", "CIKs", "Names", "First year", "Last year",
                   "Prices from", "Prices to", "Trading days", "Look at"]


def read_universe(path: Path) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def by_ticker(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Each ticker's company numbers, names, where the ticker came from and its years on a list."""
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        if not r["Ticker"]:
            continue
        t = out.setdefault(r["Ticker"], {"ciks": [], "names": [], "from": r["Ticker from"],
                                         "years": []})
        if int(r["CIK"]) not in t["ciks"]:
            t["ciks"].append(int(r["CIK"]))
        if r["Name"] not in t["names"]:
            t["names"].append(r["Name"])
        t["years"].append(int(r["Year"]))
        if r["Ticker from"] != "SEC list":  # the least sure source is the one to show
            t["from"] = r["Ticker from"]
    return out


def long_bars(ticker: str, cache: bhp.Cache, budget: bhp.TiingoBudget, session, key: str
              ) -> list | None:
    """The ticker's daily bars from PRICE_START: cached, or one Tiingo request. None for a ticker
    Tiingo doesn't know (remembered, so it isn't asked again)."""
    name = f"{ticker}.json"
    hit = cache.read(LONG, name)
    if hit is not None:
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
        raise bhp.BudgetExhausted("the next hour (Tiingo says the hourly limit is reached)")
    if res.status_code == 404:
        cache.write({"notFound": True}, LONG, name)
        return None
    res.raise_for_status()
    bars = res.json()
    cache.write(bars, LONG, name)
    return bars


def parse_french(text: str) -> dict[str, list[float]]:
    """The monthly rows of the Fama-French three-factor file: month ('2011-09') -> Mkt-RF, SMB,
    HML, RF, in percent as published. The yearly table further down the file is left out."""
    out: dict[str, list[float]] = {}
    for line in text.splitlines():
        cells = [c.strip() for c in line.split(",")]
        if len(cells) >= 5 and re.fullmatch(r"\d{6}", cells[0]):
            try:
                out[f"{cells[0][:4]}-{cells[0][4:]}"] = [float(c) for c in cells[1:5]]
            except ValueError:
                continue
    return out


def fetch_french(cache: bhp.Cache, session) -> bool:
    """The factor file, once. False when the download fails (the run goes on without it)."""
    if cache.read("french", FRENCH_FILE) is not None:
        return True
    try:
        res = session.get(FRENCH_URL, timeout=60)
        res.raise_for_status()
        with zipfile.ZipFile(io.BytesIO(res.content)) as z:
            name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
            rows = parse_french(z.read(name).decode("latin-1"))
    except Exception as e:  # noqa: BLE001 - any failure here is "try again next run"
        print(f"The Fama-French factors could not be fetched ({type(e).__name__}); the next run "
              "tries again.", file=sys.stderr)
        return False
    if len(rows) < 600:  # the file goes back to 1926
        print("The Fama-French file didn't read as expected; nothing was saved.", file=sys.stderr)
        return False
    cache.write(rows, "french", FRENCH_FILE)
    return True


def summary_rows(tickers: dict[str, dict[str, Any]], cache: bhp.Cache) -> list[dict[str, Any]]:
    rows = []
    for ticker in sorted(tickers):
        info = tickers[ticker]
        hit = cache.read(LONG, f"{ticker}.json")
        first = last = ""
        days = 0
        notes = []
        if hit is None:
            notes.append("prices not fetched yet")
        elif isinstance(hit, dict):
            notes.append("the price source doesn't know this ticker")
        else:
            dates = sorted(str(b.get("date", ""))[:10] for b in hit if b.get("close"))
            days = len(dates)
            if dates:
                first, last = dates[0], dates[-1]
                # Sizes for year Y are as of mid-Y: prices should reach at least that far.
                if last < f"{max(info['years'])}-06-01":
                    notes.append(f"prices stop {last}, before its last year on a list")
                if first > f"{min(info['years'])}-10-01":
                    notes.append(f"prices start {first}, after its first year on a list")
            else:
                notes.append("no prices in the reply")
        if info["from"] != "SEC list" and not notes:
            notes.append(f"ticker from the {info['from']}: check it is this company")
        rows.append({
            "Ticker": ticker, "Ticker from": info["from"],
            "CIKs": " ".join(str(c) for c in info["ciks"]),
            "Names": " / ".join(info["names"]),
            "First year": min(info["years"]), "Last year": max(info["years"]),
            "Prices from": first, "Prices to": last, "Trading days": days,
            "Look at": "; ".join(notes),
        })
    return rows


def run(args: argparse.Namespace, session=None, sleep=time.sleep) -> int:
    universe = Path(args.universe)
    if not universe.exists():
        print(f"{universe} not found. Build it first: python scripts/build_universe.py",
              file=sys.stderr)
        return 2
    rows = read_universe(universe)
    tickers = by_ticker(rows)
    cache = bhp.Cache(Path(args.cache))
    for folder in (LONG, "french"):
        cache.path(folder).mkdir(parents=True, exist_ok=True)
    benchmark = (args.benchmark or "").upper()
    stopped: str | None = None

    if not args.offline:
        key = os.environ.get("TIINGO_API_KEY", "").strip()
        ua = os.environ.get("SEC_USER_AGENT", "").strip()
        if not key:
            print("Set TIINGO_API_KEY (your Tiingo token).", file=sys.stderr)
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

        # The SEC first: no hourly limit, so it all arrives on the first run.
        sec = bhp.Sec(cache, session, ua, sleep=sleep)
        ciks = {int(r["CIK"]) for r in rows}
        for ticker in tickers:  # a ticker's current number, where the list has only earlier ones
            try:
                now = sec.cik(ticker)
            except Exception:  # noqa: BLE001 - the list's own numbers still get fetched
                now = None
            if now is not None:
                ciks.add(now)
        failed = 0
        for cik in sorted(ciks):
            try:
                sec.facts(cik)
                sec.sic(cik)
            except Exception as e:  # noqa: BLE001 - one company's trouble doesn't stop the rest
                failed += 1
                print(f"  SEC figures for CIK {cik} skipped ({type(e).__name__})", file=sys.stderr)
        print(f"SEC figures: {len(ciks) - failed} of {len(ciks)} company numbers in the cache.")

        fetch_french(cache, session)

        budget = bhp.TiingoBudget(cache, args.per_hour)
        for ticker in [*sorted(tickers), *([benchmark] if benchmark else [])]:
            try:
                long_bars(ticker, cache, budget, session, key)
            except bhp.BudgetExhausted as e:
                stopped = str(e)
                break

    summary = summary_rows(tickers, cache)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=SUMMARY_COLUMNS)
        writer.writeheader()
        writer.writerows(summary)

    waiting = [r["Ticker"] for r in summary if r["Look at"] == "prices not fetched yet"]
    unknown = [r["Ticker"] for r in summary if "doesn't know" in r["Look at"]]
    short = [r for r in summary if "prices stop" in r["Look at"] or "prices start" in r["Look at"]]
    done = len(summary) - len(waiting)
    print(f"Prices: {done} of {len(summary)} tickers in the cache. Summary written to {out}.")
    if stopped is not None:
        print(f"The hourly limit is reached: run this again after {stopped} for the other "
              f"{len(waiting)}.")
    elif waiting and not args.offline:
        print(f"{len(waiting)} tickers still to fetch: run this again.")
    if unknown:
        print(f"The price source doesn't know {len(unknown)}: {', '.join(unknown)}.")
    if short:
        print(f"{len(short)} have prices that don't cover their years on a list (see the "
              "\"Look at\" column):")
        for r in short[:25]:
            print(f"  {r['Ticker']} ({r['Names'][:40]}): {r['Look at']}")
    if cache.read("french", FRENCH_FILE) is None:
        print("The Fama-French factors aren't in the cache yet (design M needs them).")
    if not waiting and stopped is None:
        print("Everything on the list is fetched.")
    return 1 if stopped is not None else 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--universe", default=str(DEFAULT_UNIVERSE))
    p.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    p.add_argument("--out", default=str(DEFAULT_SUMMARY))
    p.add_argument("--per-hour", type=int, default=40,
                   help="Tiingo requests an hour (its free plan allows 50)")
    p.add_argument("--benchmark", default="VOO", help="the index fund to compare with")
    p.add_argument("--offline", action="store_true", help="rewrite the summary from the cache")
    p.add_argument("--every", type=int, default=0, metavar="MINUTES",
                   help="keep going: when the hourly limit stops a run, wait this many minutes "
                        "and run again, until everything is fetched (63 leaves a margin)")
    args = p.parse_args(argv)
    if args.every and not 5 <= args.every <= 600:
        p.error("--every must be from 5 to 600 minutes")
    return args


def main(argv: list[str] | None = None, run_once=run, sleep=time.sleep) -> int:
    """One run, or with --every a run each time the wait is over until nothing is left to fetch.
    A run that fails outright (the network down, the price source in trouble) is tried again
    after the same wait, so a night's fetching isn't lost to one bad minute."""
    args = parse_args(argv)
    attempt = 0
    while True:
        attempt += 1
        try:
            code = run_once(args)
        except Exception as e:  # noqa: BLE001 - with --every, any failure means "try again later"
            if not args.every:
                raise
            print(f"Run {attempt} failed ({type(e).__name__}: {e}).", file=sys.stderr)
            code = 1
        if code != 1 or not args.every:
            return code
        when = time.strftime("%H:%M", time.localtime(time.time() + args.every * 60))
        print(f"Run {attempt} done. Waiting {args.every} minutes; the next run starts at about "
              f"{when}. Leave this window open and the computer awake.", flush=True)
        sleep(args.every * 60)


if __name__ == "__main__":
    sys.exit(main())
