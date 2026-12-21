import sqlite3
import tempfile
import unittest
from pathlib import Path

from tradingview_mcp.core.services.seed_backtests import seed_backtest_data
from tradingview_mcp.core.services.trade_db import init_db


def _count(db, where="1=1"):
    return sqlite3.connect(db).execute(f"SELECT COUNT(*) FROM trades WHERE {where}").fetchone()[0]


class SeedBacktestsAdditiveTests(unittest.TestCase):
    def test_second_seed_adds_nothing_and_keeps_other_trades(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = str(Path(tmp) / "trades.db")
            init_db(db)
            conn = sqlite3.connect(db)
            for order_id, mode in (("AUTO_BACKTEST", "backtest"), ("DRY_RUN_SIM", "dry_run")):
                conn.execute(
                    "INSERT INTO trades (trade_id, symbol, side, strategy, broker, quantity, entry_price,"
                    " capital_usd, mode, order_id) VALUES (?, 'AAPL', 'buy', 'x', 'b', 1, 1, 1, ?, ?)",
                    (order_id, mode, order_id))
            conn.commit()
            conn.close()

            first = seed_backtest_data(db)
            if first == 0:
                self.skipTest("no backtest JSON files in this checkout")
            self.assertEqual(seed_backtest_data(db), 0)
            self.assertEqual(_count(db, "order_id = 'BACKTEST_IMPORT'"), first)

            self.assertEqual(seed_backtest_data(db, replace=True), first)
            self.assertEqual(_count(db, "order_id = 'BACKTEST_IMPORT'"), first)
            self.assertEqual(_count(db, "order_id IN ('AUTO_BACKTEST', 'DRY_RUN_SIM')"), 2)


if __name__ == "__main__":
    unittest.main()
