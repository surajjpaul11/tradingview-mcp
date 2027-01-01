import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from tradingview_mcp.core.services import quant_lab as lab
from tradingview_mcp.core.services.portfolio_math import portfolio, risk
from tradingview_mcp.core.services.research_store import history


def fixture():
    return json.loads(
        (
            Path(__file__).resolve().parents[1]
            / "docs/returns_baseline_completed_2026-09-18.json"
        ).read_text()
    )["data"]


class PortfolioTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        mock = patch(
            "tradingview_mcp.core.services.research_store._get_db_path",
            return_value=tmp.name + "/trades.db",
        )
        mock.start()
        self.addCleanup(mock.stop)
        self.bars = fixture()
        self.fetch = lambda s, *_: self.bars[s]["candles"]
        self.names = ["MELI", "AAPL", "NVDA"]

    def test_journal_and_replay(self):
        a = lab.run_lab(self.names, fetcher=self.fetch)
        b = lab.run_lab(
            self.names, snapshot=a["snapshot"], fetcher=lambda *_: self.fail()
        )
        self.assertEqual(history(a["id"])["result"], a)
        self.assertEqual({**a, "id": b["id"]}, b)
        self.assertEqual(len(history()), 2)
        self.assertIsNone(a["stress"]["historical"]["2020"])
        self.assertEqual(len(a["folds"]), 3)
        for fold in a["folds"]:
            self.assertLess(fold["train_end"], fold["validation_start"])
        self.assertTrue(a["folds"][-1]["final"])
        self.assertTrue(all(len(c) == len(a["dates"]) for c in a["curves"].values()))
        self.assertEqual(a["portfolios"]["SPY"]["risk"]["beta"], 1)
        with self.assertRaises(ValueError):
            lab.run_lab([], snapshot="missing")
        self.assertEqual(history()[0]["state"], "failed")

    def test_cash_and_delay(self):
        opens = np.array([[1.0, 1.0], [10.0, 20.0], [20.0, 20.0]])
        weights = {0: np.array([0.5, 0.5]), 1: np.zeros(2)}
        v, w, ledger = portfolio(opens, opens, weights, 0.01)
        np.testing.assert_allclose(v, [1, 1 / 1.01, 1.5 * 0.99 / 1.01])
        np.testing.assert_allclose(w[1], [0.5, 0.5])
        self.assertAlmostEqual(ledger["cash"], v[-1])
        self.assertAlmostEqual(ledger["turnover"] * 0.01, ledger["costs"])
        self.assertAlmostEqual(sum(ledger["shares"]), 0)
        with self.assertRaises(ValueError):
            portfolio(opens, opens, {0: np.ones(2)})

    def test_drawdown_beta_and_tail(self):
        series = np.array([0.1, -0.1, -0.1, 0.25])
        stats = risk(series, series / 2)
        self.assertEqual(stats["beta"], 2)
        self.assertEqual(stats["alpha"], 0)
        self.assertEqual(stats["max_drawdown"], 0.19)
        self.assertEqual(stats["es95"], 0.1)
        self.assertEqual(stats["underwater_days"], 2)
        self.assertFalse(stats["unrecovered"])
        self.assertIsNone(risk(np.zeros(5), np.zeros(5))["beta"])

    def test_available_filing_and_missing_session(self):
        series = self.fetch("MELI")
        facts = [{"available": series[30]["date"], "margin": 0.2, "debt_equity": 0.3}]
        x = lab.features(series, np.ones(len(series)), facts)
        self.assertEqual(x[30, -1], 0)
        self.assertAlmostEqual(x[31, -3], 0.2)
        del series[55]
        with self.assertRaisesRegex(ValueError, "missing"):
            lab.run_lab(self.names, fetcher=self.fetch)
        self.assertEqual(history()[0]["state"], "failed")

    def test_no_future_prices_in_previous_predictions(self):
        a = lab.prepare(self.names, "2y", {}, {}, self.fetch)
        first = lab.analyze(a)
        for b in a["prices"]["AAPL"][-40:]:
            for k in ("open", "high", "low", "close"):
                b[k] *= 2
        other = lab.analyze(a)
        self.assertEqual(first["folds"][:2], other["folds"][:2])
        for k in first["curves"]:
            self.assertEqual(first["curves"][k][:-40], other["curves"][k][:-40])
        self.assertNotEqual(
            first["curves"]["equal_hold"], other["curves"]["equal_hold"]
        )

    def test_api_and_copilot(self):
        from fastapi.testclient import TestClient

        from tradingview_mcp.server import mcp
        from tradingview_mcp.ui.server import app

        client = TestClient(app)
        with patch.object(lab, "_fetch_ohlcv", self.fetch):
            result = client.post(
                "/api/lab/run",
                json={
                    "symbols": self.names,
                    "sectors": {"AAPL": "Tech", "NVDA": "Tech", "MELI": "Retail"},
                },
            )
            self.assertEqual(result.status_code, 200)
            data = result.json()
            self.assertEqual(len(data["correlations"]["sectors"]), 1)
            self.assertEqual(client.get("/api/lab/runs/1").json()["result"], data)
            self.assertEqual(client.get("/api/lab/runs/55").status_code, 404)
            report = asyncio.run(
                mcp.call_tool("research_report", {"run_id": 1, "section": "folds"})
            )
            self.assertIn("rank_ic", str(report))
            self.assertIn(
                "portfolio", str(asyncio.run(mcp.call_tool("research_history", {})))
            )

    @unittest.skipUnless(os.getenv("LAB_OPTIONAL"), "optional validation environments")
    def test_lightgbm_and_gs(self):
        import pandas as pd
        from gs_quant.timeseries.econometrics import beta

        x = pd.Series(
            np.arange(20) * 0.001, index=pd.date_range("2025-01-01", periods=20)
        )
        self.assertAlmostEqual(
            beta(2 * x, x, prices=False).iloc[-1], risk(2 * x, x)["beta"]
        )
        a = lab.run_lab(self.names, trees=True, fetcher=self.fetch)
        b = lab.run_lab(self.names, trees=True, snapshot=a["snapshot"])
        self.assertEqual(a["curves"]["lightgbm"], b["curves"]["lightgbm"])
