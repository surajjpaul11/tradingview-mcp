import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import sqlite3

from tradingview_mcp.core.services.trade_db import _get_db_path, backup_if_due, init_db


class TradeDbPathTests(unittest.TestCase):
    def test_default_is_shared_folder_outside_the_repo(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("TRADES_DB_PATH", None)
            self.assertEqual(Path(_get_db_path()), Path.home() / ".tradingview-mcp" / "trades.db")

    def test_env_override_creates_the_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "nested" / "trades.db"
            with mock.patch.dict(os.environ, {"TRADES_DB_PATH": str(target)}):
                self.assertEqual(_get_db_path(), str(target))
            self.assertTrue(target.parent.is_dir())


    def test_daily_backup_keeps_newest_copies(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "trades.db"
            init_db(str(db))
            first = backup_if_due(str(db), now=1_000_000)
            self.assertIsNotNone(first)
            self.assertIsNone(backup_if_due(str(db), now=1_000_000 + 3600), "no second backup within a day")
            for day in range(1, 10):
                os.utime(sorted((Path(tmp) / "backups").glob("trades-*.sqlite3"))[-1], (1_000_000 + (day - 1) * 86400,) * 2)
                backup_if_due(str(db), keep=3, now=1_000_000 + day * 86400)
            copies = sorted((Path(tmp) / "backups").glob("trades-*.sqlite3"))
            self.assertEqual(len(copies), 3)
            self.assertEqual(sqlite3.connect(copies[-1]).execute("pragma quick_check").fetchone()[0], "ok")


if __name__ == "__main__":
    unittest.main()
