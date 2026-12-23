"""Pin the visible chart revision separately from warm-up and benchmark history."""
from datetime import datetime, timezone
import time

from .ema9_pullback_reclaim import run_reclaim
from .market_data_store import Series, get_market_store, interval_seconds, yahoo_request_bounds
from .yahoo_chart_history import _download_market_candles

DAY = 86400


def backtest_reclaim(symbol, interval, period, start_date=None, end_date=None,
                     revision=None, **params):
    symbol = symbol.strip().upper()
    if not symbol.isalpha() or not symbol.isascii():
        raise ValueError("Choose a US stock or ETF ticker")
    if interval not in ("5m", "15m") or (not start_date and period not in ("1d", "5d", "1mo")):
        raise ValueError("EMA9 uses 5m or 15m bars over 1D, 1W or 1M")
    session = "regular market"
    now = int(time.time())
    start, end = yahoo_request_bounds(symbol, period, session, start_date, end_date)
    earliest = max(start - 38 * DAY, (now // DAY - 59) * DAY)
    if earliest >= start:
        raise ValueError("Outside the supported Yahoo intraday warm-up window")
    store = get_market_store()
    revisions = {}

    def history(ticker, tf, begin, until, key, pinned=None):
        def download(a, b):
            first = datetime.fromtimestamp(a, timezone.utc).date().isoformat()
            last = datetime.fromtimestamp(b - 1, timezone.utc).date().isoformat()
            return _download_market_candles(ticker, tf, period, session, first, last)[0]
        series = Series("yahoo", ticker, tf, session, "adjusted")
        result = store.history(series, begin, until, download, require_complete=True, revision=pinned)
        revisions[key] = result.status.get("data_revision")
        return result.candles

    visible = history(symbol, interval, start, end, "execution", revision)
    warmup = history(symbol, interval, earliest, start, "warmup")
    daily = history(symbol, "1d", start - 430 * DAY, end, "daily")
    qqq = daily if symbol == "QQQ" else history("QQQ", "1d", start - 65 * DAY, end, "benchmark")
    bars = [b for b in warmup + visible if b["time"] + interval_seconds(interval) <= now]
    if any(b.get("exchange_timezone") not in (None, "America/New_York", "US/Eastern") for b in bars):
        raise ValueError("EMA9 requires a US Eastern exchange")
    run = run_reclaim(bars, daily, qqq, start, interval, **params)
    run["revisions"] = revisions
    return run
