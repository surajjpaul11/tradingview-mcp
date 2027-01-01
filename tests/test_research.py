import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tradingview_mcp.core.services import research as lab


def snapshot():
    source = (
        Path(__file__).resolve().parents[1]
        / "docs/returns_baseline_completed_2026-09-18.json"
    )
    return json.loads(source.read_text())["data"]["MELI"]["candles"]


class ResearchTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        mock = patch(
            "tradingview_mcp.core.services.research_store._get_db_path",
            return_value=tmp.name + "/trades.db",
        )
        mock.start()
        self.addCleanup(mock.stop)

    def test_gap_costs_drawdown_and_open_mark(self):
        bars = [
            {"date": str(i), "open": o, "close": c}
            for i, (o, c) in enumerate([(100, 100), (110, 120), (120, 90), (99, 150)])
        ]
        signals = [{"entry_date": "0", "exit_date": "2"}]
        summary, closed = lab.replay(bars, signals)
        self.assertAlmostEqual(
            closed[0]["net"], 100 * (99 * 0.9985 / (110 * 1.0015) - 1)
        )
        self.assertEqual(closed[0]["entry"], "1")
        self.assertAlmostEqual(closed[0]["gap"], 10)
        self.assertEqual(summary["drawdown_pct"], 25)
        marked, trades = lab.replay(bars, signals, stop=3)
        self.assertTrue(marked["open"])
        self.assertEqual(trades, [])
        self.assertEqual(
            marked["return_pct"], round(100 * (90 / (110 * 1.0015) - 1), 3)
        )
        self.assertEqual(lab.replay(bars, signals, start=1)[0]["return_pct"], 0)

    def test_simulation_limits_and_reproducibility(self):
        self.assertIsNone(lab.simulate([-1] * 19))
        result = lab.simulate([-1] * 20)
        self.assertEqual(result["loss_pct"], 100)
        self.assertEqual(result["drawdown95"], round(100 * (1 - 0.99**30), 2))
        self.assertEqual(lab.simulate([1, -2] * 10), lab.simulate([1, -2] * 10))

    def test_loss_groups(self):
        trades = [
            {"entry": "a", "exit": "b", "trend": "above", "gap": -1, "net": v}
            for v in [-1, 2, -4]
        ]
        report = lab.investigate(trades)
        self.assertEqual(report["groups"][0]["losses"], 2)
        self.assertEqual(report["worst"][0]["net"], -4)
        self.assertEqual(report["groups"][0]["mean_pct"], -1)

    def test_frontier_ignores_later_prices(self):
        bars = snapshot()
        a = lab.experiment(bars, "macd")
        split = int(len(bars) * 0.7)
        b = lab.experiment(
            bars[:split] + [dict(bar, close=100, open=100) for bar in bars[split:]],
            "macd",
        )
        self.assertTrue(any(v["frontier"] for v in a["variants"]))
        for x, y in zip(a["variants"], b["variants"]):
            self.assertEqual(x["train"], y["train"])
            self.assertEqual(x["frontier"], y["frontier"])
        self.assertNotEqual(a["summary"], b["summary"])
        self.assertFalse(
            any(v["frontier"] for v in lab.experiment(bars, "ema_cross")["variants"])
        )

    def test_bad_inputs(self):
        for args in [
            ("BAD/PAIR",),
            ("AAPL", "10y", "1h"),
            ("AAPL", "1y", "1d", "other"),
        ]:
            with self.assertRaises(ValueError):
                lab.research(*args, fetcher=lambda *_: self.fail())
        with self.assertRaises(ValueError):
            lab.research("MELI", fetcher=lambda *_: snapshot()[::-1])

    def test_api_and_registered_copilot(self):
        from fastapi.testclient import TestClient

        from tradingview_mcp.server import mcp
        from tradingview_mcp.ui.server import app

        client = TestClient(app)
        with patch.object(lab, "_fetch_ohlcv", return_value=snapshot()) as fetch:
            data = client.get("/api/research?symbol=meli&period=10y")
            self.assertEqual(data.status_code, 200)
            fetch.assert_called_once_with("MELI", "10y", "1d")
            self.assertEqual(len(data.json()["rows"]), 6)
            self.assertEqual(
                client.get("/api/research?symbol=MELI&interval=bad").status_code, 400
            )
            result = asyncio.run(
                mcp.call_tool(
                    "research_copilot", {"symbol": "MELI", "strategy": "macd"}
                )
            )
            self.assertIn("drawdown95", str(result))
