"""Tests for the plan simulation, on made-up figures and returns only."""
from __future__ import annotations

import sys
import unittest
from datetime import date
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import design_test as dt  # noqa: E402
import plan_simulation as ps  # noqa: E402

SECTORS = ["Energy", "Health care", "Technology", "Industrials", "Materials"]


def row(score: float, sector: str = "Technology", on: bool = True, financial: bool = False
        ) -> dict[str, Any]:
    """A stock whose four figures are all `score`, so its place in the ranking follows it."""
    return {"On list": on, "Financial": financial, "Sector": sector,
            "Cash profitability": score, "Cash value": score, "Net payout yield": score,
            "Residual momentum": score}


def months(n: int, start: str = "2012-01") -> list[str]:
    return dt.month_range(start, ps.ds.next_month(start, n))


def steady(labels: list[str], stocks: dict[str, dict[str, Any]]) -> ps.Rows:
    """The same figures at every month-end."""
    return {m: {t: dict(r) for t, r in stocks.items()} for m in labels}


def flat(labels: list[str], tickers: list[str], r: float = 0.0) -> ps.Returns:
    return {t: {m: r for m in labels} for t in tickers}


# Twenty stocks, S01 the best, sectors in turn.
TWENTY = {f"S{k:02d}": row(100 - k, SECTORS[k % len(SECTORS)]) for k in range(1, 21)}


class MonthEnd(unittest.TestCase):
    def test_is_the_last_calendar_day(self) -> None:
        self.assertEqual(ps.month_end("2024-02"), date(2024, 2, 29))
        self.assertEqual(ps.month_end("2025-12"), date(2025, 12, 31))
        self.assertEqual(ps.month_end("2026-09"), date(2026, 9, 30))


class Buying(unittest.TestCase):
    def test_buys_the_highest_ranked_stock_not_held_each_month(self) -> None:
        labels = months(5)
        run = ps.simulate_plan(steady(labels, TWENTY), flat(labels, [*TWENTY, "VOO"]), labels)
        # Five months, five different stocks, a dollar each, nothing left as cash.
        self.assertEqual(run.final_holdings, 5)
        self.assertAlmostEqual(run.value, 5.0)
        self.assertAlmostEqual(run.largest_share, 0.2)
        self.assertEqual(run.idle, 0.0)
        self.assertAlmostEqual(run.benchmark, 5.0)

    def test_passes_over_a_sector_that_has_four(self) -> None:
        # Eight Energy stocks rank first; then the rest.
        stocks = {f"E{k}": row(100 - k, "Energy") for k in range(8)}
        stocks |= {f"T{k}": row(50 - k, "Technology") for k in range(8)}
        labels = months(6)
        run = ps.simulate_plan(steady(labels, stocks), flat(labels, [*stocks, "VOO"]), labels)
        # Four Energy, then two Technology: Energy is 4 of 6.
        self.assertEqual(run.final_holdings, 6)
        self.assertAlmostEqual(run.largest_sector, 4 / 6)

    def test_with_the_most_held_it_adds_to_the_smallest_in_the_top_half(self) -> None:
        labels = months(5)
        returns = flat(labels, [*TWENTY, "VOO"])
        # S01 doubles in its first month, so it is never the smallest.
        returns["S01"][labels[0]] = 1.0
        run = ps.simulate_plan(steady(labels, TWENTY), returns, labels, holdings=3)
        # Three stocks bought, then two top-ups: S02 and S03 are the smallest in turn.
        self.assertEqual(run.final_holdings, 3)
        self.assertAlmostEqual(run.value, 2.0 + 2.0 + 2.0)
        self.assertAlmostEqual(run.largest_share, 1 / 3)

    def test_never_buys_a_financial_company_or_one_off_the_list(self) -> None:
        stocks = {"BANK": row(99, "Financials", financial=True), "OFF": row(98, on=False),
                  "AAA": row(50), "BBB": row(40)}
        labels = months(2)
        returns = flat(labels, [*stocks, "VOO"])
        returns["BANK"] = {m: 5.0 for m in labels}
        returns["OFF"] = {m: 5.0 for m in labels}
        run = ps.simulate_plan(steady(labels, stocks), returns, labels)
        self.assertEqual(run.final_holdings, 2)
        self.assertAlmostEqual(run.value, 2.0)

    def test_cash_waits_when_nothing_fits(self) -> None:
        labels = months(3)
        run = ps.simulate_plan({m: {} for m in labels}, flat(labels, ["VOO"]), labels)
        self.assertEqual(run.final_holdings, 0)
        self.assertAlmostEqual(run.idle, 3.0)
        self.assertAlmostEqual(run.value, 3.0)


class Reviewing(unittest.TestCase):
    def test_a_holding_is_first_reviewed_13_month_ends_after_it_was_bought(self) -> None:
        labels = months(15)
        rows = steady(labels, TWENTY)
        # S01 is bought first, then falls to the bottom from the second month on.
        for m in labels[1:]:
            rows[m]["S01"] = row(1, "Energy")
        run13 = ps.simulate_plan(rows, flat(labels[:13], [*TWENTY, "VOO"]), labels[:13])
        # Thirteen purchases, and S01's review hasn't come: it is still held.
        self.assertEqual(run13.final_holdings, 13)
        self.assertEqual(run13.sold, 0.0)
        run14 = ps.simulate_plan(rows, flat(labels[:14], [*TWENTY, "VOO"]), labels[:14])
        # At the 14th month-end S01 is reviewed and sold (12 left), its dollar buys a
        # replacement (13), and the month's own dollar buys one more (14).
        self.assertAlmostEqual(run14.sold, 1.0)
        self.assertEqual(run14.final_holdings, 14)
        self.assertAlmostEqual(run14.value, 14.0)

    def test_a_holding_inside_the_top_half_is_kept(self) -> None:
        labels = months(20)
        run = ps.simulate_plan(steady(labels, TWENTY), flat(labels, [*TWENTY, "VOO"]), labels,
                               holdings=8)
        # Twenty ranked, the top ten kept: the eight held are all in it.
        self.assertEqual(run.sold, 0.0)
        self.assertEqual(run.final_holdings, 8)

    def test_a_holding_is_reviewed_again_a_year_later(self) -> None:
        labels = months(27)
        rows = steady(labels, TWENTY)
        # S01 passes its first review and falls out of the top half before its second.
        for m in labels[20:]:
            rows[m]["S01"] = row(1, "Energy")
        returns = flat(labels, [*TWENTY, "VOO"])
        before = ps.simulate_plan(rows, {t: dict(r) for t, r in returns.items()}, labels[:25],
                                  holdings=5)
        self.assertEqual(before.sold, 0.0)
        after = ps.simulate_plan(rows, returns, labels[:26], holdings=5)
        self.assertGreater(after.sold, 0.0)

    def test_a_stock_that_stops_trading_is_sold_at_its_review(self) -> None:
        labels = months(14)
        rows = steady(labels, TWENTY)
        # S01 leaves the data after the third month.
        for m in labels[3:]:
            del rows[m]["S01"]
        returns = flat(labels, [*TWENTY, "VOO"])
        returns["S01"] = {m: 0.0 for m in labels[:3]}
        run = ps.simulate_plan(rows, returns, labels)
        self.assertAlmostEqual(run.sold, 1.0)


class ExitRules(unittest.TestCase):
    """Each exit rule of docs/EXIT_RULES.md, on made-up ranks. Three stocks are held at most."""

    def run_rule(self, rule: ps.ExitRule, n: int, rows: ps.Rows | None = None) -> ps.PlanRun:
        labels = months(n)
        return ps.simulate_plan(rows or steady(labels, TWENTY), flat(labels, [*TWENTY, "VOO"]),
                                labels, holdings=3, exit_rule=rule)

    def test_the_eight_rules_are_the_ones_written_down(self) -> None:
        self.assertEqual(len(ps.EXIT_RULES), 8)
        self.assertEqual([r.name[:3].strip(". ") for r in ps.EXIT_RULES],
                         ["A", "B", "B3", "B12", "C", "D", "E", "F"])
        self.assertEqual((ps.BAR_GAP, ps.BAR_AHEAD), (0.01, 0.70))

    def test_blind_sells_at_the_first_review_whatever_the_rank(self) -> None:
        blind = ps.ExitRule("B", blind=True, wait=6)
        # S01 stays the best stock and is sold all the same, 13 month-ends after it was bought.
        self.assertEqual(self.run_rule(blind, 13).sold, 0.0)
        self.assertGreater(self.run_rule(blind, 14).sold, 0.0)
        # The plan's own rule keeps it.
        self.assertEqual(self.run_rule(ps.PLAN_EXIT, 14).sold, 0.0)

    def test_a_blind_sale_bars_the_stock_for_the_wait(self) -> None:
        labels = months(30)
        rows = steady(labels, TWENTY)

        def run_with(wait: int) -> ps.PlanRun:
            returns = flat(labels, [*TWENTY, "VOO"])
            # S01 doubles every month it is held, so being held again shows in the total.
            returns["S01"] = {m: 1.0 for m in labels}
            # One stock at a time: S01 is sold at the 14th month-end and S02 bought; S02 is sold
            # at the 27th, when S01 is the best stock again if it may be bought.
            return ps.simulate_plan(rows, returns, labels, holdings=1,
                                    exit_rule=ps.ExitRule("B", blind=True, wait=wait))

        # A 3-month wait has passed by then; a 20-month wait hasn't, so S03 is bought instead.
        self.assertGreater(run_with(3).value, run_with(20).value * 2)
        # A wait that has passed makes no difference, however long it was.
        self.assertAlmostEqual(run_with(3).value, run_with(12).value)

    def test_never_on_rank_keeps_a_stock_that_falls_and_sells_one_that_leaves(self) -> None:
        never = ps.ExitRule("C", sell_line=None)
        labels = months(14)
        fallen = steady(labels, TWENTY)
        for m in labels[1:]:
            fallen[m]["S01"] = row(1, "Energy")
        self.assertEqual(self.run_rule(never, 14, fallen).sold, 0.0)
        self.assertGreater(self.run_rule(ps.PLAN_EXIT, 14, fallen).sold, 0.0)
        left = steady(labels, TWENTY)
        for m in labels[3:]:
            del left[m]["S01"]
        self.assertGreater(self.run_rule(never, 14, left).sold, 0.0)

    def test_the_sell_line_moves_what_counts_as_outside(self) -> None:
        labels = months(14)

        def with_first_at(place: int) -> ps.Rows:
            """S01 bought first, then ranked at `place` of 20."""
            rows = steady(labels, TWENTY)
            for m in labels[1:]:
                # Between the stocks ranked place-1 and place among the other nineteen.
                rows[m]["S01"] = row(100 - place - 0.5, "Energy")
            return rows

        later, sooner = ps.ExitRule("D", sell_line=0.60), ps.ExitRule("E", sell_line=0.40)
        # Rank 11 of 20: outside the top half (10), inside the top 60% (12).
        self.assertGreater(self.run_rule(ps.PLAN_EXIT, 14, with_first_at(11)).sold, 0.0)
        self.assertEqual(self.run_rule(later, 14, with_first_at(11)).sold, 0.0)
        # Rank 9 of 20: inside the top half, outside the top 40% (8).
        self.assertEqual(self.run_rule(ps.PLAN_EXIT, 14, with_first_at(9)).sold, 0.0)
        self.assertGreater(self.run_rule(sooner, 14, with_first_at(9)).sold, 0.0)

    def test_monthly_sells_between_yearly_reviews_but_not_in_the_first_year(self) -> None:
        monthly = ps.ExitRule("F", monthly=True)
        labels = months(17)
        rows = steady(labels, TWENTY)
        # S01 passes its first review (the 14th month-end) and falls at the 16th.
        for m in labels[15:]:
            rows[m]["S01"] = row(1, "Energy")
        self.assertGreater(self.run_rule(monthly, 16, rows).sold, 0.0)
        # The yearly rule doesn't look again until a year after the first review.
        self.assertEqual(self.run_rule(ps.PLAN_EXIT, 17, rows).sold, 0.0)
        # A stock that falls in its first year waits for its first review under both.
        early = steady(labels, TWENTY)
        for m in labels[2:]:
            early[m]["S01"] = row(1, "Energy")
        self.assertEqual(self.run_rule(monthly, 13, early).sold, 0.0)
        self.assertGreater(self.run_rule(monthly, 14, early).sold, 0.0)


class Comparisons(unittest.TestCase):
    def test_the_benchmark_gets_the_same_dollars_on_the_same_days(self) -> None:
        labels = months(3)
        returns = flat(labels, [*TWENTY], 0.0)
        returns["VOO"] = {m: 0.10 for m in labels}
        run = ps.simulate_plan(steady(labels, TWENTY), returns, labels)
        self.assertAlmostEqual(run.benchmark, 1.1 ** 3 + 1.1 ** 2 + 1.1)

    def test_the_registered_design_is_fed_the_same_way(self) -> None:
        labels = months(2)
        run = ps.simulate_plan(steady(labels, TWENTY), flat(labels, [*TWENTY, "VOO"]), labels,
                               registered={labels[0]: 0.5, labels[1]: 0.0})
        self.assertAlmostEqual(run.registered or 0, 1.5 + 1.0)

    def test_number_1_every_month_holds_one_stock_while_it_stays_first(self) -> None:
        labels = months(6)
        run = ps.simulate_plan(steady(labels, TWENTY), flat(labels, [*TWENTY, "VOO"]), labels,
                               repeat_first=True)
        self.assertEqual(run.final_holdings, 1)
        self.assertAlmostEqual(run.largest_share, 1.0)
        self.assertAlmostEqual(run.value, 6.0)


class YearlyRate(unittest.TestCase):
    def test_no_growth_is_zero(self) -> None:
        self.assertAlmostEqual(ps.yearly_rate(24.0, 24) or 0.0, 0.0, places=6)

    def test_recovers_a_steady_monthly_return(self) -> None:
        r = 0.01
        final = sum((1 + r) ** (36 - k) for k in range(36))
        self.assertAlmostEqual(ps.yearly_rate(final, 36) or 0.0, 1.01 ** 12 - 1, places=6)

    def test_has_no_answer_for_nothing(self) -> None:
        self.assertIsNone(ps.yearly_rate(0.0, 12))
        self.assertIsNone(ps.yearly_rate(5.0, 0))


class Spread(unittest.TestCase):
    def test_gives_the_tenths_and_the_middle(self) -> None:
        xs = [x / 100 for x in range(0, 101)]
        self.assertEqual(ps.spread(xs), (0.1, 0.5, 0.9))


if __name__ == "__main__":
    unittest.main()
