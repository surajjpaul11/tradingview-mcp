import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tradingview_mcp.core.services.trade_db import _get_db_path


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


if __name__ == "__main__":
    unittest.main()
