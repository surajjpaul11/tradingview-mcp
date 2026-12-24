"""Offline checks for the research-only cross-stock scanner."""

import unittest
from datetime import date, timedelta

from tradingview_mcp.core.services.opportunity_service import (
    _wilson_interval,
    scan_opportunities,
    scan_symbol_candles,
)


class OpportunityServiceTests(unittest.TestCase):
    def test_small_history_is_not_reported_as_a_probability(self):
        candles = [{"date": str(date(2025, 1, 1) + timedelta(days=i)),
                    "close": 100.0, "open": 100.0, "high": 101.0,
                    "low": 99.0, "volume": 1000} for i in range(60)]

        def runner(series, include_open=False):
            trades = [
                {"entry_date": candles[5]["date"], "exit_date": candles[10]["date"],
                 "entry_price": 100, "exit_price": 110, "side": "long"},
                {"entry_date": candles[12]["date"], "exit_date": candles[14]["date"],
                 "entry_price": 100, "exit_price": 80, "side": "short"},
            ]
            if include_open and len(series) == 60:
                trades.append({"entry_date": candles[-1]["date"],
                               "entry_price": 100, "side": "long", "exit_date": None})
            return trades

        row = scan_symbol_candles("TEST", candles, {"example": runner})[0]
        self.assertEqual(row["signal"], "buy")
        self.assertEqual(row["closed_trades"], 1)  # A short is not evidence for a buy.
        self.assertEqual(row["average_net_trade_return_pct"], 9.7)
        self.assertEqual(row["evidence_status"], "limited_history")
        self.assertIsNone(row["calibrated_gain_probability_pct"])

    def test_next_open_gaps_and_signal_cutoff(self):
        candles = [{"date": f"d{i:02}", "open": 100, "close": 100} for i in range(50)]
        candles[2]["open"] = 120
        candles[4]["open"] = 90
        trades = [{"entry_date": a, "exit_date": b, "entry_price": 100, "exit_price": 110}
                  for a, b in [("d01", "d03"), ("d05", "d48")]]
        rows = scan_symbol_candles("TEST", candles, {
            k: lambda *args, **kwargs: trades for k in ("rsi", "volume_price_breakout")})
        self.assertEqual(rows[0]["closed_trades"], 1)
        self.assertEqual(rows[0]["average_net_trade_return_pct"], -25.3)
        self.assertEqual(rows[1]["closed_trades"], 2)
        self.assertEqual(rows[1]["average_net_trade_return_pct"], 9.7)
        self.assertEqual(trades[0]["entry_price"], 100)

    def test_health_orders_exits_and_compares_disjoint_windows(self):
        from tradingview_mcp.core.services.opportunity_service import _trade_evidence
        trades = [{"entry_price": 100, "exit_price": price, "exit_date": f"d{i:02}"}
                  for i, price in enumerate([102]*10 + [99]*7 + [101]*3)]
        trades.append(dict(trades[-1], exit_reason="end_of_data"))
        health = _trade_evidence(trades[::-1], "d21")["health"]
        self.assertEqual(health["10"]["status"], "negative")
        self.assertEqual(health["10"]["previous"]["mean_net_pct"], 1.7)
        self.assertIsNone(health["10"]["previous"]["profit_factor"])
        recent = health["10"]["recent"]
        self.assertEqual(recent["mean_net_pct"], -0.7)
        self.assertEqual(recent["win_rate_pct"], 30)
        self.assertEqual(recent["profit_factor"], 0.23)
        self.assertEqual(recent["longest_loss_streak"], 7)
        for n in ("20", "30", "50"):
            self.assertEqual(health[n]["status"], "limited")
            self.assertIsNone(health[n]["previous"]["mean_net_pct"])

    def test_interval_and_watchlist_validation(self):
        self.assertEqual(_wilson_interval(9, 10), (59.6, 98.2))
        with self.assertRaises(ValueError):
            scan_opportunities(["BAD/SYMBOL"], fetcher=lambda *_: [])


if __name__ == "__main__":
    unittest.main()
