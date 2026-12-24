from datetime import datetime, timedelta
from unittest import TestCase
from unittest.mock import patch

from tradingview_mcp.core.services import ema9_pullback_reclaim as engine
from tradingview_mcp.core.services.backtest_service import run_backtest


def fixture(minutes=5):
    opening = datetime(2026, 6, 15, 9, 30, tzinfo=engine.NY)
    def bar(day, i, o, h, l, c, v=100):
        return dict(time=int((opening+timedelta(days=day, minutes=minutes*i)).timestamp()),
                    open=o, high=h, low=l, close=c, volume=v)
    bars = [bar(d, i, 99, 100, 98, 99) for d in range(-20, 0) for i in range(4)]
    bars.extend([bar(0, 0, 99.5, 100.49, 99, 100.4, 200),
                 bar(0, 1, 100.4, 102, 100, 101),
                 bar(0, 2, 101, 106, 100, 105),
                 bar(0, 3, 105, 105, 103, 104),
                 bar(1, 0, 104, 105, 103, 104)])
    return bars, int(opening.timestamp())


class ReclaimTests(TestCase):
    def simulate(self, minutes=5, modify=None, **kwargs):
        bars, start = fixture(minutes)
        if modify:
            modify(bars)
        daily = [dict(date="2026-06-12", close=100)] * 252 + [dict(date="2026-06-15", close=96)]
        with patch.object(engine, "daily_setup", return_value=(100, 4, 108, [])):
            return engine.run_reclaim(bars, daily, [], start, f"{minutes}m", **kwargs)

    def test_fill_ledger(self):
        for minutes in (5, 15):
            result = self.simulate(minutes)
            self.assertEqual([e["kind"] for e in result["events"]],
                             ["Flush", "Reclaim", "BUY", "T1", "T2", "BE next bar", "EMA exit"])
            self.assertEqual([e["quantity"] for e in result["events"] if e["quantity"]], [147,36,36,75])
            self.assertEqual(result["stats"]["final_equity"], 100568.50)
            self.assertEqual(result["stats"]["total_trades"], 1)
            self.assertEqual(result["trades"][0]["initial_stop"], 98.8)
            self.assertLess(result["events"][1]["time"], result["events"][2]["time"])

    def test_stop_first_when_ambiguous(self):
        result = self.simulate(modify=lambda bars: bars[-3].update(low=98))
        self.assertEqual(result["trades"][0]["exit_reason"], "STOP")
        self.assertEqual(result["stats"]["final_equity"], 99750.10)

    def test_known_gap_before_later_stop(self):
        result = self.simulate(modify=lambda bars: bars[-3].update(open=104, low=98))
        self.assertEqual([e["kind"] for e in result["events"]][-2:], ["T1", "STOP"])
        self.assertEqual(result["events"][-2]["price"], 104)
        self.assertEqual(result["events"][-1]["price"], 98.8)

    def test_gap_stop_and_costs(self):
        result = self.simulate(modify=lambda bars: bars[-1].update(open=97, low=96))
        self.assertEqual(result["events"][-1]["price"], 97)
        self.assertLess(self.simulate(commission_pct=.1)["stats"]["final_equity"], 100568.50)

    def test_volume_filter_and_unrealized(self):
        self.assertEqual(self.simulate(min_rvol=3)["trades"], [])
        run = self.simulate(modify=lambda bars: bars.pop())
        self.assertEqual(run["stats"]["open_trades"], 1)
        self.assertEqual(run["stats"]["total_trades"], 0)
        self.assertEqual(run["trades"][0]["left"], 75)
        self.assertEqual(run["stats"]["final_equity"], 100568.50)

    def test_missing_history_is_not_zero_trades(self):
        with self.assertRaisesRegex(ValueError, "20 prior"):
            self.simulate(modify=lambda bars: bars.__delitem__(slice(0,8)))
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.simulate(modify=lambda bars: bars.pop(-4))

    def test_daily_filter(self):
        rows = []
        for i in range(252):
            close = 80 + max(0, i-230)
            rows.append(dict(date=str(i), close=close, high=close+2, low=close-2, volume=1e6))
        rows[-2]["high"] = 108
        rows[-1]["volume"] = 500000
        self.assertEqual(engine.daily_setup(rows, {"251": 400, "231": 400})[3], [])
        self.assertIn("relative_strength",engine.daily_setup(rows, {"251": 600, "231": 400})[3])

    def test_mcp_routes_to_shared_run(self):
        with patch("tradingview_mcp.core.services.reclaim_history.backtest_reclaim",
                   return_value=self.simulate()):
            report = run_backtest("AAPL", engine.NAME, period="5d", interval="5m",
                                  include_trade_log=True, include_equity_curve=True)
        self.assertEqual(report["trade_log"][0]["pnl_usd"], 568.5)
        self.assertEqual(report["equity_curve"][-1]["equity"], 100568.50)

    def test_chart_endpoint_to_ledger_with_actual_daily_screen(self):
        import asyncio
        from types import SimpleNamespace
        from tradingview_mcp.ui.server import api_reclaim

        bars, start = fixture()
        daily = []
        opening = datetime.fromtimestamp(start, engine.NY)
        for i in range(252):
            close = 80 + max(0, i - 230)
            daily.append(dict(date=(opening - timedelta(days=252-i)).date().isoformat(),
                              close=close, high=close+2, low=close-2, volume=1e6))
        daily[-2]["high"] = 108
        daily[-1]["volume"] = 500000
        benchmark = [dict(date=r["date"], close=400) for r in daily]
        ema = engine.calc_ema([r["close"] for r in daily], 9)[-1]
        for bar in bars:
            for key in ("open", "high", "low", "close"):
                bar[key] += ema - 100
        daily.append(dict(date="2026-06-15", close=90, high=104, low=89, volume=1e6))
        benchmark.append(dict(date="2026-06-15", close=400))

        def history(series, begin, end, fetch, require_complete, revision):
            if series.interval == "1d":
                data = benchmark if series.symbol == "QQQ" else daily
            else:
                data = [b for b in bars if begin <= b["time"] < end]
                self.assertEqual(revision, "1:2" if begin <= start < end else None)
            return SimpleNamespace(candles=data, status={"data_revision": "1:2"})

        with patch("tradingview_mcp.core.services.reclaim_history.get_market_store") as store, \
             patch("tradingview_mcp.core.services.reclaim_history.time.time", return_value=start+2*86400):
            store.return_value.history.side_effect = history
            result = asyncio.run(api_reclaim(symbol="AAPL", timeframe="5m", start_date="2026-06-15",
                                              end_date="2026-06-16", data_revision="1:2"))
        self.assertEqual(result["stats"]["total_trades"], 1)
        self.assertEqual(result["trades"][0]["exit_reason"], "EMA exit")
        self.assertEqual(result["events"][2]["time"], start+300)
        self.assertEqual(result["stats"]["final_equity"], result["equity_curve"][-1]["equity"])

    def test_presets_and_explicit_volume_override(self):
        def modest_volume(bars):
            bars[-5]["volume"] = 115

        self.assertEqual(self.simulate(modify=modest_volume)["trades"], [])
        for variant in ("balanced", "relaxed"):
            result = self.simulate(variant=variant, modify=modest_volume)
            self.assertEqual(result["stats"]["variant"], variant)
            self.assertEqual(result["stats"]["total_trades"], 1)
            self.assertFalse(self.simulate(variant=variant, modify=modest_volume, min_rvol=1.3)["trades"])
        with self.assertRaisesRegex(ValueError, "variant"):
            self.simulate(variant="typo")

    def test_preset_daily_momentum_age_and_contraction(self):
        rows = [dict(date=str(i), close=80 + max(0, i-230)*.4, high=90,
                     low=79, volume=1e6) for i in range(252)]
        benchmark = {"251": 400, "231": 400}
        rows[-8]["high"] = 95
        self.assertEqual(set(engine.daily_setup(rows, benchmark)[-1]),
                         {"momentum", "pullback", "contraction"})
        self.assertEqual(engine.daily_setup(rows, benchmark, engine.PRESETS["balanced"])[-1], [])
        rows[-10]["high"] = 96
        self.assertEqual(engine.daily_setup(rows, benchmark, engine.PRESETS["balanced"])[-1], ["pullback"])
        self.assertEqual(engine.daily_setup(rows, benchmark, engine.PRESETS["relaxed"])[-1], [])

    def test_sparse_bars_expire_by_clock(self):
        def missing(bars):
            for bar in bars[:-5]:
                bar["time"] += 20*60
            for bar in bars[-4:-1]:
                bar["time"] += 20*60
            for i in range(20):
                bars.insert(i*5, dict(bars[i*5], time=bars[i*5]["time"]-20*60))
        with self.assertRaisesRegex(ValueError, "Incomplete"):
            self.simulate(modify=missing)
        result = self.simulate(modify=missing, allow_sparse=True)
        self.assertFalse(result["trades"])
        self.assertEqual(result["stats"]["rejections"]["expired_or_invalid"], 1)

    def test_rider_keeps_all_shares_through_both_targets(self):
        for minutes in (5, 15):
            run = self.simulate(minutes, variant="balanced_trend_rider")
            self.assertEqual([e["kind"] for e in run["events"]],
                             ["Flush", "Reclaim", "BUY", "EMA21 exit"])
            self.assertEqual(run["events"][-1]["quantity"], 147)
            self.assertEqual(run["stats"]["final_equity"], 100514.50)
            labels = {line["label"] for line in run["overlays"]}
            self.assertIn("Daily EMA21", labels)
            self.assertFalse(labels.intersection({"T1", "T2", "Breakeven"}))

    def test_rider_holds_between_emas_and_exits_next_open(self):
        bars, start = fixture()
        bars.append(dict(bars[-1], time=bars[-1]["time"]+86400, open=102))
        daily = [dict(date="2026-05-29", close=100)]*242 + [dict(date="2026-06-12", close=110)]*10
        daily += [dict(date="2026-06-15", close=107), dict(date="2026-06-16", close=104)]
        with patch.object(engine, "daily_setup", return_value=(100, 4, 108, [])):
            def run(variant):
                return engine.run_reclaim(bars, daily, [], start, variant=variant)
            balanced = run("balanced")
            rider = run("balanced_trend_rider")
        self.assertEqual(balanced["events"][:3], rider["events"][:3])
        self.assertEqual(balanced["events"][-1]["time"], bars[-2]["time"])
        self.assertEqual(rider["events"][-1]["time"], bars[-1]["time"])
        self.assertEqual(rider["events"][-1]["price"], 102)

    def test_rider_original_stop_and_gap_priority(self):
        run = self.simulate(variant="balanced_trend_rider",
                            modify=lambda bars: bars[-2].update(low=99))
        self.assertEqual(run["trades"][0]["exit_reason"], "EMA21 exit")
        self.assertEqual(run["trades"][0]["stop"], 98.8)
        gap = self.simulate(variant="balanced_trend_rider",
                            modify=lambda bars: bars[-1].update(open=97, low=96))
        self.assertEqual(gap["events"][-1]["kind"], "STOP")
        self.assertEqual(gap["events"][-1]["quantity"], 147)
        self.assertEqual(gap["events"][-1]["price"], 97)
