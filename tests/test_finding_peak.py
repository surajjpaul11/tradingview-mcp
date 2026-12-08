from datetime import datetime
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from strategies.finding_peak.finding_peak_strategy import (
    run_basket, run_finding_peak, shares_backtest, weekly_bars, weekly_signals,
)
from strategies.finding_peak.options import options_backtest
from tradingview_mcp.core.services.backtest_service import run_backtest


def candle(day, price=100):
    return {"date": day, "open": price, "high": price + 1,
            "low": price - 1, "close": price, "volume": 100}


def signal(day, target):
    return {"date": day, "target_state": target, "reasons": ["test_signal"]}


def quote(day, contract, kind, strike, bid, ask, expiration="2025-09-04"):
    return {"timestamp": f"{day}T09:45:00-05:00", "contract": contract,
            "kind": kind, "strike": strike, "expiration": expiration,
            "bid": bid, "ask": ask, "bid_size": 3, "ask_size": 3, "underlying": 100}


class FindingPeakTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        path = Path(__file__).resolve().parents[1] / "strategies/sloped_lines/sloped_lines_chart_AAPL_2y.html"
        fixture = path.read_text().split("const CANDLES = ", 1)[1].split(";\n", 1)[0]
        cls.daily = [{**row, "date": row["time"]} for row in json.loads(fixture)]

    def test_holiday_schedule_and_incomplete_weeks(self):
        bars = [candle(day) for day in ("2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24")]
        weeks, _ = weekly_bars(bars, as_of=datetime.fromisoformat("2026-12-24T12:59:00-05:00"))
        self.assertEqual(weeks, [])
        weeks, missing = weekly_bars(bars, as_of=datetime.fromisoformat("2026-12-24T13:00:00-05:00"))
        self.assertEqual([bar["date"] for bar in weeks], ["2026-12-24"])
        self.assertEqual(missing, [])
        self.assertEqual(weekly_bars(bars[:1] + bars[2:], as_of=datetime.fromisoformat(
            "2026-12-24T13:00:00-05:00")), ([], ["2026-12-21"]))

    def test_signals_match_all_prefixes(self):
        weeks, _ = weekly_bars(self.daily)
        for confirmations in (1, 2):
            events = weekly_signals(weeks, confirmation_weeks=confirmations)
            self.assertTrue(events)
            for i, bar in enumerate(weeks):
                self.assertEqual(weekly_signals(weeks[:i + 1], confirmation_weeks=confirmations),
                                 [event for event in events if event["date"] <= bar["date"]])
            for event in events:
                self.assertTrue(all(anchor["confirmed_at"] < event["date"] for anchor in event["anchors"]))

    def test_next_session_gap_and_pending_signal(self):
        bars = [candle("2025-03-06"), candle("2025-03-07", 95), candle("2025-03-10", 80)]
        events = [signal("2025-03-07", "defensive"), signal("2025-03-10", "bullish")]
        result = shares_backtest(bars, events, start_after="2025-03-05", commission_pct=0, slippage_pct=0)
        self.assertEqual(result["final_capital"], 8000)
        self.assertEqual(result["trades"][0]["exit_date"], "2025-03-10")
        self.assertEqual(result["pending_signals"], events[1:])

    def test_dividend_credits_shares_held_before_the_ex_date_open(self):
        bars = [candle("2025-03-06"), {**candle("2025-03-07", 99), "dividend": 1}]
        result = shares_backtest(
            bars, [signal("2025-03-06", "defensive")], start_after="2025-03-05",
            commission_pct=0, slippage_pct=0,
        )
        self.assertEqual(result["final_capital"], 10_000)
        self.assertEqual(result["trades"][0]["pnl_usd"], 0)

    def test_basket_uses_common_signals_and_adds_sleeve_equity(self):
        result = run_basket({"AAPL": self.daily, "OTHER": self.daily}, self.daily)
        self.assertAlmostEqual(result["final_capital"], run_finding_peak(self.daily)["final_capital"])
        fills = [[(event["date"], event["execution_date"]) for event in sleeve["executions"]]
                 for sleeve in result["sleeves"].values()]
        self.assertEqual(fills[0], fills[1])

    def test_backtest_routes_daily_account_results_without_double_costs(self):
        expected = run_finding_peak(self.daily)
        with patch("tradingview_mcp.core.services.backtest_service._fetch_ohlcv", return_value=self.daily):
            actual = run_backtest("AAPL", "finding_peak", period="2y", include_equity_curve=True)
        self.assertEqual(actual["final_capital"], round(expected["final_capital"], 2))
        self.assertEqual(actual["equity_curve"], expected["equity_curve"])
        self.assertTrue(actual["executions"])

    def test_put_spread_executes_on_both_sides_of_bid_ask_and_reserves_cash(self):
        bars = [candle("2025-03-06"), candle("2025-03-07"), candle("2025-03-10", 80)]
        chain = [
            quote("2025-03-07", "P100", "put", 100, 4.8, 5),
            quote("2025-03-07", "P90", "put", 90, 2, 2.2),
            quote("2025-03-10", "P100", "put", 100, 19, 20),
            quote("2025-03-10", "P90", "put", 90, 9, 10),
        ]
        # March 10 is daylight saving time.
        for row in chain[2:]:
            row["timestamp"] = row["timestamp"].replace("-05:00", "-04:00")
            row["underlying"] = 81
        result = options_backtest(
            bars, [signal("2025-03-06", "defensive"), signal("2025-03-07", "bullish")],
            chain, start_after="2025-03-05", defensive="put_spread", bullish="shares",
            option_fee=0, share_cost=0,
        )
        fills = result["fills"]
        self.assertEqual([(item["quantity"], item["price"]) for item in fills if "quantity" in item],
                         [(1, 5), (-1, 2), (-1, 19), (1, 10)])
        self.assertEqual(result["equity_curve"][1]["reserved_cash"], 9000)
        self.assertEqual(result["equity_curve"][-1]["reserved_cash"], 0)
        self.assertEqual(fills[-1]["price"], 81)

    def test_synthetic_assignment_delivers_shares_and_keeps_call(self):
        bars = [candle("2025-03-05"), candle("2025-03-06"), candle("2025-03-07"),
                candle("2025-03-10", 90)]
        chain = [
            quote("2025-03-07", "C80", "call", 80, 5.8, 6, "2026-09-04"),
            quote("2025-03-07", "P80", "put", 80, 6, 6.2, "2026-09-04"),
        ]
        bars[-1] = candle("2025-03-10", 70)
        result = options_backtest(
            bars, [signal("2025-03-05", "defensive"), signal("2025-03-06", "bullish")],
            chain, start_after="2025-03-04", defensive="cash", bullish="synthetic",
            stress_assignment=True, option_fee=0, share_cost=0,
        )
        self.assertEqual(result["fills"][-1]["action"], "early_assignment")
        self.assertEqual(result["equity_curve"][-1]["shares"], 100)
        self.assertEqual(result["equity_curve"][-1]["reserved_cash"], 0)
        self.assertEqual([leg["contract"] for leg in result["open_legs"]], ["C80"])
