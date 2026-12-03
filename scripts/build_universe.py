#!/usr/bin/env python3
"""The largest US companies as they stood each year, from the SEC alone.

Why: scripts/build_historical_panel.py tests the factor score on today's watchlist, and a list
of today's largest companies leaves out every company that shrank, was bought or went under.
This writes the list a careful investor could have drawn up at the time: each year's N largest
companies by market value, whoever they were, so the panel can be rebuilt on companies chosen
without knowing how they turned out.

Source: every annual report's cover page states the market value of the shares held by
non-affiliates ("public float") on the last business day of the company's second fiscal quarter.
The SEC publishes that figure for every filer at once (the XBRL "frames" API,
dei:EntityPublicFloat). It needs no price data and covers companies that have since vanished.

How a year's list is made:
- Year Y uses each company's latest float dated from July of Y-1 to about July of Y (four
  quarterly frames, because fiscal years differ: Apple's is dated late March, Microsoft's the
  end of December). So sizes are as of mid-Y or a few months before.
- Filing mistakes are common (a float typed in thousands, or with three extra zeros), so a float
  is left out when it is more than 100 times the company's total assets; more than 20 times
  them without stockholders' equity of at least a hundredth of the float to vouch for it (a
  small bank's assets are large, so only its equity shows the extra zeros); more than 12 times
  the company's own typical float in the years around it; or above $6 trillion. A company
  with no total assets in dollars (a Canadian filer reporting in its own currency, a trust) is
  left out too: it couldn't be scored. Large floats left out are printed for review.
- The N largest that remain are the list for the four quarters from Y's third quarter to Y+1's
  second.

Limits, stated plainly:
- Float leaves out shares held by insiders and controlling holders, so a family- or
  founder-controlled company (Walmart, Berkshire) looks smaller than its full market value.
- Foreign companies that file annual reports on Form 20-F report no float here and are absent.
- 2009 and 2010 are thin: XBRL was phased in from 2009, largest companies first.
- A company that has since left the SEC's ticker list gets its ticker from a hand-kept table
  (KNOWN_TICKERS), written from memory and not yet checked: the next stage compares each one's
  prices with its stated size. Where the old ticker now belongs to another company (Dow, Dell,
  Chubb), none is given. Those still without one are listed at the end of the run.

Usage:
  set SEC_USER_AGENT to "Your Name you@example.com" (the SEC asks for one)
  python scripts/build_universe.py                  -> data/universe.csv
  python scripts/build_universe.py --size 100 --first-year 2012
  python scripts/build_universe.py --offline        (from data/cache only)
"""
from __future__ import annotations

import argparse
import csv
import os
import re
import statistics
import sys
import time
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_historical_panel as bhp  # noqa: E402

try:  # only the fetching needs it
    import requests
except ImportError:  # pragma: no cover
    requests = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = ROOT / "data" / "universe.csv"
FIRST_YEAR = 2010
EARLIEST_FRAMES = 2009  # no company reported a float in XBRL before this
MAX_FLOAT = 6e12  # no company has been worth this much
MAX_FLOAT_TO_ASSETS = 100  # a float beyond this many times total assets is a typing mistake
VOUCHED_ABOVE = 20  # beyond this many times total assets, equity has to vouch for it...
MAX_FLOAT_TO_EQUITY = 100  # ...by being at least a hundredth of the float
EQUITY_TAGS = ("StockholdersEquity",
               "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest")
MAX_FLOAT_TO_OWN = 12  # ...as is one this many times the company's own floats around it
NEIGHBOUR_YEARS = 3
MIN_SHARE_OF_LAST_YEAR = 0.6  # a year with fewer filers than this isn't complete yet
COLUMNS = ["Year", "Rank", "CIK", "Name", "Float ($M)", "As of", "Ticker", "Ticker from"]

Fact = tuple[int, str, str, float]  # cik, name, end, value


def frame_periods(year: int) -> list[str]:
    """The four quarterly frames a year's sizes come from: Y-1's third quarter to Y's second."""
    return [f"CY{year - 1}Q3I", f"CY{year - 1}Q4I", f"CY{year}Q1I", f"CY{year}Q2I"]


def last_complete_year(today: date) -> int:
    """Annual reports for a year ending in December arrive by about March, and carry the float
    from the June before: by April, last year's list is complete."""
    return today.year - 1 if (today.month, today.day) >= (4, 1) else today.year - 2


def trim(raw: dict[str, Any]) -> list[list[Any]]:
    """A frame as the cache keeps it: cik, name, end, value."""
    out = []
    for d in raw.get("data", []):
        try:
            out.append([int(d["cik"]), str(d.get("entityName", "")), str(d["end"]), float(d["val"])])
        except (KeyError, TypeError, ValueError):
            continue
    return out


class Frames:
    """One SEC frame at a time, cached trimmed (a frame is about a megabyte as sent)."""

    def __init__(self, cache: bhp.Cache, sec: bhp.Sec | None):
        self.cache, self.sec = cache, sec

    def get(self, taxonomy: str, tag: str, period: str) -> list[Fact]:
        name = f"frame_{taxonomy}_{tag}_{period}.json"
        hit = self.cache.read("sec", name)
        if hit is None and self.sec is not None:
            res = self.sec._get(
                f"https://data.sec.gov/api/xbrl/frames/{taxonomy}/{tag}/USD/{period}.json")
            if res.status_code == 404:  # not published yet: asked again next time
                return []
            res.raise_for_status()
            hit = trim(res.json())
            self.cache.write(hit, "sec", name)
        return [(int(c), str(n), str(e), float(v)) for c, n, e, v in (hit or [])]


def latest_per_company(frames: list[list[Fact]]) -> dict[int, Fact]:
    """Each company's fact with the latest date across the frames."""
    best: dict[int, Fact] = {}
    for frame in frames:
        for fact in frame:
            if fact[0] not in best or fact[2] > best[fact[0]][2]:
                best[fact[0]] = fact
    return best


def plausible(value: float, assets: float | None, equity: float | None,
              around: list[float]) -> str | None:
    """None when a float can be believed, else why not."""
    if not value > 0:
        return "not above 0"
    if value > MAX_FLOAT:
        return "above $6 trillion"
    if assets is None or not assets > 0:
        return "no total assets in dollars to check it against"
    if value > MAX_FLOAT_TO_ASSETS * assets:
        return f"over {MAX_FLOAT_TO_ASSETS} times its total assets"
    vouched = equity is not None and equity > 0 and value <= MAX_FLOAT_TO_EQUITY * equity
    if value > VOUCHED_ABOVE * assets and not vouched:
        return (f"over {VOUCHED_ABOVE} times its total assets, without equity of a hundredth "
                "of it")
    typical = statistics.median(around) if around else None
    if typical is not None and typical > 0 and value > MAX_FLOAT_TO_OWN * typical:
        return f"over {MAX_FLOAT_TO_OWN} times its own float in the years around"
    return None


def nearest(by_year: dict[int, dict[int, Fact]], cik: int, year: int) -> float | None:
    """A company's figure for the year, or the nearest year within NEIGHBOUR_YEARS that has one
    (small companies tagged their balance sheets a year or two after their cover pages)."""
    for step in range(NEIGHBOUR_YEARS + 1):
        for y in ((year,) if step == 0 else (year + step, year - step)):
            fact = by_year.get(y, {}).get(cik)
            if fact is not None:
                return fact[3]
    return None


def build_lists(
    floats: dict[int, dict[int, Fact]],
    assets: dict[int, dict[int, Fact]],
    size: int,
    equity: dict[int, dict[int, Fact]] | None = None,
) -> tuple[dict[int, list[Fact]], list[tuple[int, Fact, str]]]:
    """Each year's `size` largest believable floats, and the large ones left out with the reason.
    `floats`, `assets` and `equity` are year -> company -> its latest fact for that year."""
    years = sorted(floats)
    lists: dict[int, list[Fact]] = {}
    left_out: list[tuple[int, Fact, str]] = []
    for y in years:
        kept: list[Fact] = []
        doubted: list[tuple[Fact, str]] = []
        for cik, fact in floats[y].items():
            around = [floats[o][cik][3] for o in years
                      if o != y and abs(o - y) <= NEIGHBOUR_YEARS and cik in floats[o]]
            why = plausible(fact[3], nearest(assets, cik, y), nearest(equity or {}, cik, y),
                            around)
            if why is None:
                kept.append(fact)
            else:
                doubted.append((fact, why))
        kept.sort(key=lambda f: (-f[3], f[0]))
        lists[y] = kept[:size]
        cutoff = lists[y][-1][3] if len(lists[y]) == size else 0.0
        left_out += [(y, f, why) for f, why in doubted if f[3] >= cutoff and f[3] > 0]
    return lists, left_out


def tickers_by_cik(table: dict[str, Any] | None) -> dict[int, str]:
    """The SEC's current ticker for each company number: its first in the SEC's list, which puts
    a company's main share class first."""
    out: dict[int, str] = {}
    for row in (table or {}).values():
        try:
            cik, ticker = int(row["cik_str"]), str(row["ticker"]).upper()
        except (KeyError, TypeError, ValueError):
            continue
        out.setdefault(cik, ticker)
    return out


# Tickers of companies that have left the SEC's list (bought, merged, re-registered), by SEC
# number. Written from memory on 2026-11-29 and NOT yet checked: the next stage compares each
# one's prices times its share count with its stated float, and drops what doesn't fit. A
# ticker that kept trading under a new SEC number (GOOGL, DIS, MDT) is the current one. Left out
# on purpose, because the old ticker now belongs to a different company: the old Allergan Inc
# (850693, AGN), the old Chubb Corp (20171, CB), the old Dell Inc (826083, DELL), the old Dow
# Chemical (29915, DOW), Spectra Energy (1373835, SE) and Twenty-First Century Fox (1308161,
# FOXA).
KNOWN_TICKERS: dict[int, str] = {
    718877: "ATVI",  # Activision Blizzard, bought by Microsoft in 2023
    1122304: "AET",  # Aetna, bought by CVS in 2018
    899866: "ALXN",  # Alexion, bought by AstraZeneca in 2021
    1578845: "AGN",  # Allergan plc (the former Actavis), bought by AbbVie in 2020
    6769: "APA",  # Apache Corp, now under APA Corp's number
    773910: "APC",  # Anadarko, bought by Occidental in 2019
    1067428: "AU",  # AngloGold Ashanti
    1441634: "AVGO",  # Avago Technologies, which became Broadcom
    1649338: "AVGO",  # Broadcom Ltd, before Broadcom Inc.
    1054374: "BRCM",  # the old Broadcom Corp, bought by Avago in 2016
    808362: "BHI",  # the old Baker Hughes Inc.
    816284: "CELG",  # Celgene, bought by Bristol-Myers Squibb in 2019
    701221: "CI",  # Cigna, before it re-registered in 2018
    1385187: "COV",  # Covidien, bought by Medtronic in 2015
    1465112: "DTV",  # DirecTV, bought by AT&T in 2015
    1393612: "DFS",  # Discover, acquired in 2025
    790070: "EMC",  # EMC, bought by Dell in 2016
    885721: "ESRX",  # Express Scripts Inc.
    1532063: "ESRX",  # Express Scripts Holding, bought by Cigna in 2018
    1288776: "GOOGL",  # Google Inc., before Alphabet
    4447: "HES",  # Hess, bought by Chevron in 2025
    53669: "JCI",  # Johnson Controls Inc., before the 2016 merger with Tyco
    1545158: "KRFT",  # Kraft Foods Group, merged into Kraft Heinz in 2015
    1170650: "MHS",  # Medco, bought by Express Scripts in 2012
    64670: "MDT",  # Medtronic Inc., before Medtronic plc
    1110783: "MON",  # Monsanto, bought by Bayer in 2018
    1623613: "MYL",  # Mylan, merged into Viatris in 2020
    101778: "MRO",  # Marathon Oil, bought by ConocoPhillips in 2024
    1038357: "PXD",  # Pioneer Natural Resources, bought by Exxon in 2024
    884905: "PX",  # Praxair, merged into Linde in 2018
    79958: "PCP",  # Precision Castparts, bought by Berkshire in 2016
    813828: "PARA",  # CBS, later Paramount Global
    1355096: "QRTEA",  # Liberty Interactive, later Qurate
    1047122: "RTN",  # Raytheon, merged with United Technologies in 2020
    1275283: "RAI",  # Reynolds American, bought by British American Tobacco in 2017
    936402: "SHPG",  # Shire, bought by Takeda in 2019
    791519: "SPLS",  # Staples, taken private in 2017
    1377013: "TWC",  # Time Warner Cable, bought by Charter in 2016
    1105705: "TWX",  # Time Warner, bought by AT&T in 2018
    104207: "WBA",  # Walgreen Co., before Walgreens Boots Alliance
    1618921: "WBA",  # Walgreens Boots Alliance, taken private in 2025
    1001039: "DIS",  # Walt Disney, before it re-registered in 2019
    1483096: "WPZ",  # Williams Partners
    1011006: "AABA",  # Yahoo, later Altaba
    1418091: "TWTR",  # Twitter, taken private in 2022
}


def ticker_for(cik: int, current: dict[int, str]) -> tuple[str, str]:
    """A company's ticker and where it came from; blank when nobody has one for it."""
    if cik in current:
        return current[cik], "SEC list"
    for ticker, earlier in bhp.PREDECESSOR_CIKS.items():
        if cik in earlier:  # the ticker's filings before it re-registered
            return ticker, "earlier SEC number"
    if cik in KNOWN_TICKERS:
        return KNOWN_TICKERS[cik], "hand table, unchecked"
    return "", ""


def rows_for(lists: dict[int, list[Fact]], current: dict[int, str]) -> list[dict[str, Any]]:
    rows = []
    for y in sorted(lists):
        for rank, (cik, name, end, val) in enumerate(lists[y], start=1):
            ticker, source = ticker_for(cik, current)
            rows.append({"Year": y, "Rank": rank, "CIK": cik, "Name": name,
                         "Float ($M)": round(val / 1e6), "As of": end, "Ticker": ticker,
                         "Ticker from": source})
    return rows


def run(args: argparse.Namespace, session=None, today: date | None = None,
        sleep=time.sleep) -> int:
    today = today or date.today()
    cache = bhp.Cache(Path(args.cache))
    sec = None
    if not args.offline:
        ua = os.environ.get("SEC_USER_AGENT", "").strip()
        if not re.search(r"\S+@\S+\.\S+", ua):
            print('Set SEC_USER_AGENT to "Your Name you@example.com" (the SEC asks for one).',
                  file=sys.stderr)
            return 2
        if session is None:
            if requests is None:
                print("pip install -r scripts/requirements.txt", file=sys.stderr)
                return 2
            session = requests.Session()
        sec = bhp.Sec(cache, session, ua, sleep=sleep)
    frames = Frames(cache, sec)

    last = last_complete_year(today)
    if args.first_year > last:
        print(f"--first-year {args.first_year} is after the last complete year, {last}.",
              file=sys.stderr)
        return 2
    floats: dict[int, dict[int, Fact]] = {}
    assets: dict[int, dict[int, Fact]] = {}
    equity: dict[int, dict[int, Fact]] = {}
    # Two years before the first too, so its floats have neighbours to be checked against.
    for y in range(max(args.first_year - 2, EARLIEST_FRAMES), last + 1):
        periods = frame_periods(y)
        floats[y] = latest_per_company([frames.get("dei", "EntityPublicFloat", p) for p in periods])
        assets[y] = latest_per_company([frames.get("us-gaap", "Assets", p) for p in periods])
        # The first tag where a company reports it; the wider one only for those that don't.
        equity[y] = latest_per_company([frames.get("us-gaap", EQUITY_TAGS[1], p) for p in periods])
        equity[y].update(latest_per_company(
            [frames.get("us-gaap", EQUITY_TAGS[0], p) for p in periods]))
    lists, left_out = build_lists(floats, assets, args.size, equity)

    incomplete = []
    for y in sorted(lists):
        before = len(floats.get(y - 1, {}))
        if y >= args.first_year and before and len(floats[y]) < MIN_SHARE_OF_LAST_YEAR * before:
            incomplete.append(y)
    wanted = [y for y in sorted(lists) if y >= args.first_year and y not in incomplete
              and len(lists[y]) == args.size]
    if not wanted:
        print("No year has enough companies: nothing written. With --offline, run once without "
              "it first.", file=sys.stderr)
        return 1

    table = cache.read("sec", "company_tickers.json")
    if table is None and sec is not None:
        sec.cik("AAPL")  # fetches and caches the SEC's ticker list
        table = cache.read("sec", "company_tickers.json")
    rows = rows_for({y: lists[y] for y in wanted}, tickers_by_cik(table))

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

    ever = {r["CIK"]: r for r in rows}  # each company's latest row
    need = sorted((r for r in ever.values() if not r["Ticker"]), key=lambda r: r["Name"])
    print(f"{len(wanted)} years ({wanted[0]} to {wanted[-1]}), the {args.size} largest in each: "
          f"{len(ever)} companies in all, written to {out}.")
    skipped = [y for y in range(args.first_year, last + 1) if y not in wanted]
    if skipped:
        print(f"Left out, too few companies reporting: {', '.join(map(str, skipped))}.")
    shown = [(y, f, why) for y, f, why in left_out if y in wanted]
    if shown:
        print(f"{len(shown)} floats large enough for a list were left out as mistakes:")
        for y, (cik, name, end, val), why in sorted(shown, key=lambda x: (x[0], -x[1][3]))[:60]:
            print(f"  {y}  {name} (CIK {cik}): ${val / 1e9:,.0f} billion, {why}")
        if len(shown) > 60:
            print(f"  ... and {len(shown) - 60} more")
    if need:
        print(f"{len(need)} companies have no ticker (gone from the SEC's list, and either not "
              "in the hand table or their old ticker now belongs to someone else). Their "
              "quarters will be missing from the test:")
        for r in need:
            print(f"  {r['Name']} (CIK {r['CIK']}), last on the list in {r['Year']}")
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--size", type=int, default=150, help="companies in each year's list")
    p.add_argument("--first-year", type=int, default=FIRST_YEAR)
    p.add_argument("--cache", default=str(bhp.DEFAULT_CACHE))
    p.add_argument("--out", default=str(DEFAULT_OUT))
    p.add_argument("--offline", action="store_true", help="build from the cache only")
    args = p.parse_args(argv)
    if not 10 <= args.size <= 1000:
        p.error("--size must be from 10 to 1000")
    if args.first_year < 2010:
        p.error("--first-year can't be before 2010: too few companies reported a float in XBRL")
    return args


if __name__ == "__main__":
    sys.exit(run(parse_args()))
